# S139 — Tokenizer real por proveedor

**Estado:** Completado
**Inicio:** 2026-11-28
**Fin:** 2026-11-28

> `Draft` → `Aprobado` → `En progreso` → `Completado`.
> Solo el usuario cambia `Draft` a `Aprobado`.

## Descripción

S139 sustituye la heurística global `chars/3` (S121) por un **conteo de tokens
real por proveedor/modelo**: tokenizer local exacto para las familias OpenAI
(`o200k_base`, `o200k_harmony`, `cl100k_base`, `p50k_base`, `r50k_base`), conteo
observado del proveedor (`prompt_eval_count`/`eval_count` de Ollama, `usage` de
OpenAI-compatible) después de cada respuesta, y un fallback conservador
**consciente del script** para modelos sin tokenizer. El conteo se inyecta como
un **puerto síncrono** en compactación, resumen, lorebook, memoria, manifiesto y
preview, y el uso observado **solo calibra estimaciones futuras** (nunca se suma
al prompt que lo produjo). El cambio de cifras es intencional y documentado:
altera cuándo compacta y cuántas memorias/lorebook caben, sin tocar el
ranking/orden/motivos de S136/S137 ni las políticas de S138. No hay migración,
ni persistencia, ni cambios de export/import, ni setting de usuario.

## RFC

### Problema

Toda la cadena de contexto cuenta tokens con la heurística `chars/3` de S121
(`packages/shared/src/lib/token-estimate.ts:7-14`), que se repite en cada
consumidor sin pasar por un único punto:

1. **El conteo es una conjetura portable, no una medida.** `estimateTextTokens`
   devuelve `ceil(length * 11 / 30)` para cualquier texto y modelo. Un prompt
   en inglés/español se sobrestima; en CJK/emoji/árabe se **subestima**
   gravemente (un ideograma puede ser 1–2 tokens, un emoji 2–4, y `chars/3`
   cuenta 3 ideogramas como ~1 token). No existe relación con el tokenizer
   real del modelo ni del proveedor.
2. **El presupuesto y la compactación dependen de esa conjetura.** La
   compactación decide el disparo con `estimateContextTokens`
   (`context-compaction.service.ts:491-497`) y recorta con
   `estimateTextTokens` (`:505-517`); el resumen trocea con `estimateTextTokens`
   (`generate-summary.use-case.ts:462`); la memoria recorta el presupuesto con
   `renderMemoryTokens` → `estimateTextTokens`
   (`memory-retrieval.service.ts:240-247`); el lorebook lo hace en
   `lorebook-activation.ts:206-227`; el manifiesto en
   `context-compiler.service.ts:105,118,129,160-161`; el preview en
   `get-prompt-context.use-case.ts:85-90`. Todas las cifras de S121–S138 son
   estimaciones heurísticas; la deuda está anotada desde S129 («Tokenizer real
   por proveedor → S130/S133») y S130/S131/S137/S138 la difirieron hasta aquí.
3. **No se captura el uso real que devuelve el proveedor.** Ollama emite
   `prompt_eval_count`/`eval_count` en el chunk final de `/api/chat`, pero
   `ollama.adapter.ts:293-350` lo descarta; OpenAI-compatible tiene
   `usage.prompt_tokens`/`completion_tokens` en el stream final y
   `openai-compatible.adapter.ts:293-377` también lo descarta. `ProviderPort`
   (`domain/ports/provider.port.ts`) no expone conteo alguno.
4. **El borrador del compositor y el envío usan fuentes distintas.** El draft se
   estima en cliente (`use-context-usage.ts:45`), el envío se estima en servidor;
   no hay una fuente de verdad única ni se muestra la procedencia del número.
5. **No hay eval que fije el comportamiento.** Ningún test/eval mide que el
   conteo sea determinista, que no desborde la ventana, que el uso observado no
   se doble ni que el fallback multilingüe sea conservador.

### Restricciones

- **Hexagonal.** El puerto de conteo es **síncrono** y vive en
  `domain/ports/`; la implementación con `gpt-tokenizer` vive en
  `infrastructure/`; los servicios de `application/` consumen el puerto. Nada de
  `gpt-tokenizer`, `drizzle-orm` ni `express` en `domain/`/`application/` (salvo
  la excepción `error-handler` ya documentada).
- **`shared/` puro.** El fallback y los tipos puros (`TokenizerFamily`,
  `TokenizerInfo`, `ObservedUsage`) pueden vivir en shared solo si son
  agnósticos de framework; **`gpt-tokenizer` no entra en shared ni en el bundle
  del frontend** (`pnpm check:arch` lo prohibiría además). El frontend usa
  `estimateScriptAwareTokens` (shared, puro) para el borrador, sin
  `gpt-tokenizer`.
- **El puerto es síncrono donde alimenta selectores puros.** `selectMemoriesForPrompt`
  y `activateLorebookEntries` son funciones puras síncronas; el conteo se inyecta
  como función `countText` (sin red, sin per-keystroke network call). La captura
  del uso real es async y **solo ocurre después** de la respuesta.
- **Sin red en el camino de planificación.** El tokenizer es local y offline; no
  hay llamada HTTP para contar un prompt.
- **Sin regresión de S136/S137.** El ranking, el orden estable y los motivos de
  selección no cambian; solo puede cambiar el punto de corte por presupuesto
  (cuántas memorias entran), porque el conteo exacto difiere de la heurística.
- **Paridad estructural de S138.** La paridad `balanced` = baseline se conserva
  inyectando un contador «legacy» (heurística) en sus tests; el nuevo default
  (tokenizer real) se mide en un eval propio de S139.
- **Sin persistencia.** Sin migración de BD, sin cambios de export/import
  (`EXPORT_SCHEMA_VERSION` sigue en 1), sin setting de usuario, sin tabla de
  analytics. Todo estado (caché de conteo + calibración) es en memoria y se
  reconstruye tras reiniciar.
- **500 líneas / aislamiento de features / i18n en-es.** La UI nueva (etiqueta de
  procedencia del conteo) vive en `components/conversation/`; cadenas en
  `shared/i18n`. Identificadores y comentarios en inglés.
- **Determinismo y offline.** Todo test/eval es sin red y determinista; los
  fixtures de Ollama/OpenAI usan adaptadores falsos.

### Opciones consideradas

#### Tokenizer local

| Opción | Ventajas | Costes | ¿Elegida? |
| ------ | -------- | ------ | --------- |
| A. `gpt-tokenizer` (JS puro, backend-only) | Exacto para familias OpenAI; MIT, 0 dependencias, offline; imports por modelo (solo carga el BPE de la familia usada) | Cambia el lockfile y el artefacto empaquetado (release dry-run) | **Sí** |
| B. `tiktoken` (Node) | Oficial OpenAI | Binario/wasm nativo, empaquetado por plataforma, más pesado | No |
| C. `@dqbd/tiktoken` / `js-tiktoken` (wasm) | Rápido | WASM en runtime, `@dqbd` obsoleto | No |
| D. `sentencepiece` / tokenizers HF por modelo | Exacto para open-weight | Necesita vocabularios por modelo (decenas de MB), integración por familia, fuera de alcance | No |
| E. Mantener `chars/3` | Sin cambios | No resuelve el problema | No |

**Descarte explícito de B/C/D:** embeker tokenizers nativos/wasm o vocabularios
por modelo contradice «sin dependencias nativas / local-first / empaquetado
portable». El alcance acordado es exacto para familias OpenAI + calibración para
el resto; los tokenizers open-weight quedan explícitamente fuera.

#### Conteo exacto de Ollama

| Opción | Ventajas | Costes | ¿Elegida? |
| ------ | -------- | ------ | --------- |
| A. `POST /api/tokenize` | Teóricamente exacto pre-send | Endpoint **ausente** de la API oficial de Ollama; aparece en PR/issue con estado contradictorio; roto/ausente según versión | No |
| B. `prompt_eval_count`/`eval_count` del chunk NDJSON final + calibración local | Exacto post-send sin llamada extra; calibra el estimado pre-send | El estimado pre-send sigue siendo heurística (calibrada), no exacto | **Sí** |
| C. Tokenizer open-weight embebido | Exacto pre-send | Vocabularios por modelo; fuera de alcance | No |

#### Persistencia del estado

| Opción | Ventajas | Costes | ¿Elegida? |
| ------ | -------- | ------ | --------- |
| A. En memoria: caché de conteo LRU acotada + caché de calibración por proceso | Sin migración, sin export/import, sin setting; se reconstruye al reiniciar | Se pierde al reiniciar (recalibra en el primer uso) | **Sí** |
| B. Tabla/`settings`/columna persistente | Sobrevive al reinicio | Migración + export/import + superficie de settings; fuera del alcance acordado | No |

#### Dónde vive el puerto (hexagonal)

| Opción | Ventajas | Costes | ¿Elegida? |
| ------ | -------- | ------ | --------- |
| A. `TokenCounterPort` síncrono en `domain/ports/` + impl `gpt-tokenizer` en `infrastructure/` + fallback en shared | Pureza de dominio/aplicación; el fallback queda reutilizable por el frontend | Hay que inyectar `countText` en los selectores puros | **Sí** |
| B. Tokenizer en `shared` | Un solo lugar | Rompe la pureza de shared y mete ~700 KB de BPE en el bundle del frontend | No |

### Decisión

Se eligen **A (gpt-tokenizer backend-only)**, **B (calibración con uso
observado)**, **A (en memoria)** y **A (puerto síncrono)**. Resumen y detalle:

1. **Qué es exacto y qué no.** Exacto local (offline, determinista) para
   familias OpenAI: `o200k_base`, `o200k_harmony` (para `gpt-oss`),
   `cl100k_base`, `p50k_base`, `r50k_base`, resueltas desde el nombre del
   modelo con un **mapping explícito y pequeño** en `model-encoding.ts` (no el
   catálogo completo de `gpt-tokenizer`; ver §4 y §12). Exacto **observado**
   (post-send) para Ollama y OpenAI-compatible vía `prompt_eval_count`/
   `eval_count` y `usage.prompt_tokens`/`completion_tokens`. **Calibrado**
   (pre-send) para modelos sin familia conocida cuando hay observaciones
   previas: heurística × ratio. **Heurística conservadora consciente del
   script** cuando no hay ni familia ni calibración. Todo lo demás (open-weight
   vocabularios, embeddings, multimodal) queda fuera.

2. **Fuente de verdad: conteo de planificación vs conteo observado.** El
   **conteo de planificación** (local) es el que manda en compactación, resumen,
   lorebook, memoria, manifiesto y preview, y es síncrono. El **conteo
   observado** (uso del proveedor) llega solo al terminar una respuesta, se
   muestra por separado y **calibra el ratio** para estimaciones futuras. Se
   evita el doble conteo por construcción: el uso observado **nunca** se suma ni
   sustituye al estimado del mismo prompt; solo actualiza el ratio del caché de
   calibración y se expone en `usage`/`lastUsage` aparte de
   `estimatedInputTokens`/`estimatedTotalTokens`. La clave de calibración se
   construye con un helper dedicado `buildTokenCalibrationKey(conversationId,
   provider, instanceId, model)`; **solo las respuestas de `send`/`continue`/
   `regenerate` registran calibración de chat** (el resumen y la generación de
   título son prompts distintos y no escriben ese ratio).

3. **Puerto síncrono (domain).** `domain/ports/token-counter.port.ts`:

   ```ts
   type TokenizerFamily =
     | "o200k_base"
     | "o200k_harmony"
     | "cl100k_base"
     | "p50k_base"
     | "r50k_base"
   type TokenizerSource = "exact" | "calibrated" | "heuristic"
   interface TokenizerInfo {
     family: TokenizerFamily | null
     source: TokenizerSource
     model: string | null
     /** Multiplier applied to the heuristic estimate; null when source !== "calibrated". */
     calibrationFactor: number | null
   }
   interface TokenCounterPort {
     /** Resolves family + calibration for a conversation and returns a bound counter. */
     resolve(ctx: {
       conversationId: string
       provider: string
       model: string | null
       instanceId?: string | null
     }): BoundTokenCounter
   }
   interface BoundTokenCounter {
     info: TokenizerInfo
     countText(text: string): number
     /** Text + chat overhead, additive per message (4 tokens in the fallback). */
     countMessage(message: { role: string; content: string }): number
     countMessages(messages: readonly { role: string; content: string }[]): number
     /** system + messages + tools (chat overhead included). */
     countPrompt(systemPrompt: string, messages: readonly { role: string; content: string }[], tools?: ToolDefinition[]): number
   }
   interface TokenCalibrationPort {
     getRatio(key: string): number | null
     record(key: string, observedPromptTokens: number, estimatedPromptTokens: number): void
   }
   ```

   - **`resolve` recibe `conversationId`** porque la clave de calibración es
     `conversation:provider:instance:model`; sin ella no se puede distinguir
     `calibrated` de `heuristic`. Devuelve un **`BoundTokenCounter`** ligado a
     esa conversación: `info` (familia + source + `calibrationFactor`) y los
     conteos. Los selectores puros (`selectMemoriesForPrompt`,
     `activateLorebookEntries`) reciben **solo `countText`** del contador
     ligado; el contador completo se usa en servicios que ya tienen la
     conversación (compactación, compilador, resumen, preview).
   - **`recordUsage` no vive en el puerto de conteo.** Vive en el puerto
     `TokenCalibrationPort` (`domain/ports/`), implementado por
     `TokenUsageCalibrationCache` (infraestructura), que recibe la **misma
     clave** (`buildTokenCalibrationKey`) y guarda también el último
     `ObservedUsage` por conversación para `lastUsage`. El resolver del contador
     recibe ese puerto; la aplicación no importa la implementación.
   - `countText`/`countMessages` cuentan **solo texto** (sin tools).
     `countMessage` es aditivo (texto + overhead fijo por mensaje) y se usa en el
     bucle de selección de mensajes de la compactación; `countMessages` puede
     usar `encodeChat` en el contador exacto. `countPrompt` cuenta
     `system + messages + tools`: usa
     `countChatCompletionTokens(request)` (incluye overhead de chat + tools)
     cuando el subpath del modelo lo expone; si no, `encodeChat(messages, model)`
     + `encode(JSON.stringify(tools))` + overhead de tool-schema. El prompt de
     resumen y el de título pasan `tools: undefined`; el de chat pasa la tool real
     de memory proposals.
   - **Mapping de familias.** Si `family != null` usa los imports por modelo de
     `gpt-tokenizer` (`gpt-tokenizer/model/gpt-4o` para `o200k_base`,
     `…/model/gpt-oss` para `o200k_harmony` o `…/encoding/o200k_harmony` si el
     subpath de modelo no existe, `…/model/gpt-4` y
     `…/model/gpt-3.5-turbo` para `cl100k_base`, `…/model/text-davinci-003`
     para `p50k_base`, `…/model/text-ada-001`/`text-babbage-001`/`text-curie-001`
     para `r50k_base`). Si `family == null` usa el fallback consciente del
     script × `calibrationFactor` (clamp `[0.5, 2.0]`, default 1.0).
   - **`source`:** familia OpenAI → `"exact"`; sin familia pero con ratio de
     calibración para esa clave → `"calibrated"` (y `calibrationFactor` =
     ratio); en otro caso `"heuristic"` (y `calibrationFactor = null`).
   - El ratio se calcula como
     `clamp(observedPromptTokens / estimatedPromptTokens, 0.5, 2.0)` y se suaviza
     con EWMA (α = 0.3, semilla 1.0) sobre la clave.

4. **Implementación (infrastructure).** `infrastructure/adapters/secondary/tokenizer/`:
   - `gpt-tokenizer-counter.ts` — implementa `TokenCounterPort` (devuelve
     `BoundTokenCounter`) con imports por modelo (evita cargar todos los BPE).
   - `model-encoding.ts` — **mapping explícito y pequeño** `provider + model →
     familia | null` (sin importar el catálogo completo de `gpt-tokenizer`):
     lista ordenada de prefijos/alias de familias OpenAI (`gpt-4o*`, `gpt-4.1*`,
     `gpt-5*`, `chatgpt-4o*`, `o1*`, `o3*`, `o4*` → `o200k_base`; `gpt-oss*` →
     `o200k_harmony`; `gpt-4*`/`gpt-3.5*` → `cl100k_base`, comprobando primero
     los prefijos más específicos; `text-davinci-002`/`text-davinci-003`/
     `code-davinci-*` → `p50k_base`; `text-davinci-001`/`text-ada-*`/
     `text-babbage-*`/`text-curie-*` → `r50k_base`); Ollama y modelos abiertos
     servidos por OpenAI-compatible → `null`.
   - `token-usage-calibration-cache.ts` — implementa `TokenCalibrationPort` con
     una LRU acotada (p. ej. 256 claves), `buildTokenCalibrationKey(conversationId,
     provider, instanceId, model)`, `getRatio(key)` y
     `record(key, observedPromptTokens, estimatedPromptTokens)` (escribe el ratio
     EWMA y el último `ObservedUsage` por conversación), y reloj inyectable para
     tests. Es quien implementa el registro de uso (no el puerto de conteo).
   - `count-cache.ts` — LRU opcional de `text → tokens` por familia para evitar
     re-contar el mismo systemPrompt/mensajes entre preview, compactación y
     manifiesto (perf, ver §Dependencia/rendimiento).

5. **Captura de uso en los adaptadores.** `StreamChunk` gana un campo
   `usage?: { promptTokens: number; completionTokens: number }` (o el adaptador
   lo devuelve al cerrar el stream). El `ChatEngine` lo propaga al use case para
   `TokenCalibrationPort.record(...)` (implementado por
   `TokenUsageCalibrationCache`) y al evento SSE `done`.
   - **Ollama:** lee `prompt_eval_count`/`eval_count` del chunk `done: true`.
     **No** suma `prompt_eval_cached_count` (es un subconjunto cacheado de
     `prompt_eval_count`, no un uso adicional). No necesita parámetro extra.
   - **OpenAI-compatible:** el `usage` **no llega si no se pide**. El adaptador
     debe enviar `stream_options: { include_usage: true }` en
     `client.chat.completions.create` de forma **best-effort**: si el servidor
     rechaza el parámetro (400/unsupported), **reintenta una vez sin él** y
     cachea la capacidad por instancia/base URL (para no reintentar en cada
     llamada). Sin `usage`, el estimado local sigue y no se graba ratio.
   - **Chunk final solo-usage.** El chunk final de usage puede venir **sin**
     `choices`/`delta`. El parser del adaptador no debe descartarlo; y
     `createCleanStream`/`propagateToolCalls` (que hoy solo emiten contenido
     visible) deben **propagar un chunk que solo trae `usage`**. Se añade un test
     unitario del adaptador (chunk final sin choices) y otro del wrapper
     (propagación del chunk solo-usage).

6. **Dónde aplica (superficies).** Todos los consumidores dejan de importar
   `estimateTextTokens/estimateMessagesTokens/estimateContextTokens` y reciben el
   conteo inyectado:

   | Superficie | Hoy | Cambio |
   | ---------- | --- | ------ |
   | Compactación | `context-compaction.service.ts:170,491,516` | `countMessage` para el bucle de selección y `estimateContextWithCounter`/`countPrompt` (con la tool real) para disparo, recorte y validación; umbral/target intactos, cambia la cifra |
   | Resumen/chunking | `generate-summary.use-case.ts:462` | puerto en `splitIntoChunks`; `countPrompt`/`countText` con `tools: undefined` |
   | Lorebook | `lorebook-activation.ts:208,217` (shared) | parámetro opcional `countText` (default heurística); `LorebookActivationService` lo pasa |
   | Memoria | `memory-retrieval.service.ts:240-247` | `selectMemoriesForPrompt` acepta `countText` opcional (default heurística); loader/híbrido lo inyectan |
   | Manifiesto/secciones | `context-compiler.service.ts:105,118,129,160-161` | puerto vía constructor; `estimatedInputTokens` usa `countPrompt` con la tool real (`ContextCompileInput.tools?`) |
   | Preview/metadata | `get-prompt-context.use-case.ts:85-90` | `estimateContextWithCounter` (ver abajo) con la misma tool que el chat, vía constructor |
   | Borrador compositor | `use-context-usage.ts:45` (frontend) | `estimateScriptAwareTokens` (shared) × `metadata.tokenizer.calibrationFactor` si `source === "calibrated"`; sigue etiquetado como estimación, no importa `gpt-tokenizer` |
   | Captura de uso | adaptadores (descartado hoy) | leer `prompt_eval_count`/`eval_count`/`usage` (ver §5) |

   **Estimación de contexto con contador.** El `ContextTokenEstimate`
   (`systemTokens`/`messageTokens`/`toolTokens`/`inputTokens`/`outputReserve`/
   `totalTokens`/`contextWindow`/`contextPercent`) se calcula con una función
   pura/inyectada que sustituye a `estimateContextTokens` en producción:

   ```
   estimateContextWithCounter({ counter, systemPrompt, messages, tools, outputReserve, contextWindow })
     inputTokens   = counter.countPrompt(systemPrompt, messages, tools)
     systemTokens  = counter.countText(systemPrompt)
     messageTokens = counter.countMessages(messages)
     toolTokens    = max(0, inputTokens - systemTokens - messageTokens)
     totalTokens   = inputTokens + max(0, outputReserve)
     contextPercent = contextWindow ? round(totalTokens / contextWindow * 100) : null
   ```

   `estimateContextWithCounter` vive en `application/services/` (backend), no en
   shared, porque recibe el `BoundTokenCounter`; el tipo `ContextTokenEstimate`
   sigue en shared. La aritmética de reserva/porcentaje se conserva idéntica a
   hoy; solo cambia `inputTokens` (que pasa a `countPrompt` con tools).
   `toolTokens` incluye el schema de tools **y** el overhead de plantilla de chat
   que no aparece en `systemTokens`/`messageTokens`, de modo que las filas del
   desglose suman el total. Con el contador legacy, `countPrompt` ignora tools y
   `toolTokens = 0`, así que la paridad es exacta. `estimateContextTokens`
   legacy se **conserva** para tests/paridad (contador legacy) y para el fallback
   del frontend.

   **Wiring de tools.** La tool de memory proposals
   (`buildProposeMemoryChangesTool`) es una constante de aplicación; el chat, el
   compilador, la compactación y el preview deben pasar **la misma lista** a
   `countPrompt` (`ContextCompileInput.tools?` y el input equivalente de la
   compactación). El resumen y el título pasan `tools: undefined`. Si se omite,
   el conteo del prompt real queda corto por el schema de la tool. La selección
   de mensajes de la compactación usa `countMessage` (aditivo); la validación
   final y el manifiesto usan `countPrompt`.

7. **Manifiesto / metadata / SSE.** Añadir (aditivo, efímero, sin persistir):
   - `PromptContextMetadataDTO` y `ContextManifestDTO` ganan
     `tokenizer: TokenizerInfo` (con `calibrationFactor`), `toolTokens: number`
     y, opcional, `lastUsage?: ObservedUsage`.
   - `ObservedUsage = { promptTokens: number; completionTokens: number; source: "ollama" | "openai-compatible"; at: string }`.
   - `StreamDoneEvent` (SSE `done`) gana `usage?: ObservedUsage` opcional.
   - **Timing.** El manifiesto del **preview** (antes de enviar) **no** lleva
     `usage` (aún no hay respuesta); sí lleva `tokenizer` y `toolTokens`. El
     `usage` va en el SSE `done`. Si después de una respuesta se vuelve a pedir
     el contexto (`GET /context` o `/context/stats`), el servidor puede exponer
     el último uso desde la caché en memoria como `lastUsage` (con `at` y
     `source`); nunca se promete `usage` en el preview. El `ContextCompiler`
     resuelve `tokenizer` vía `counter.resolve({ conversationId, provider, model,
     instanceId })` y lo copia al manifiesto.

8. **Fallback consciente del script (shared, puro).** Se añade en
   `token-estimate.ts` una variante `estimateScriptAwareTokens(text)` que
   clasifica **por script Unicode** (rangos o `\p{Script=...}`, lo que sea
   determinista en Node) y conserva **bit a bit** el baseline latino:

   ```
   simple  = caracteres de script Latin / Common / Inherited que no sean
             pictogramas (letras, dígitos, espacios, puntuación incluidas las
             comillas tipográficas, guion largo, puntos suspensivos, etc.)
   complex = el resto, por script, con pesos:
             emoji/pictogramas → 3 tokens por code point (surrogates = 1)
             CJK / Hangul      → 1 token por carácter
             otros complejos (Arabic, Hebrew, Devanagari, …) → 1 token por carácter
   tokens  = ceil(simple * 11 / 30) + Σ pesos(complex)
   ```

   - Los emoji/pictogramas se detectan **antes** que `Common`
     (`\p{Extended_Pictographic}` o rangos equivalentes): muchos emoji tienen
     `Script=Common` y, si se comprobaran después, caerían en `simple` y se
     subestimarían.
   - Para texto latino puro (incluida la puntuación tipográfica, que es `Common`),
     `complex = 0` → resultado **idéntico** a `estimateTextTokens` (S121/S122
     intactos). La clasificación por script evita contar como «complejo» el guion
     largo o las comillas.
   - El fallback es conservador frente a `chars/3` para CJK/emoji/árabe. Los
     pesos (1/3/1) son **punto de partida** y se calibran en la eval (multilingüe:
     el fallback nunca debe quedar **por debajo** del tokenizer real; latino
     siempre bit-igual).
   - Este es el default del `BoundTokenCounter` cuando `family == null` y no hay
     calibración, el default de los selectores puros que no reciben contador, y
     la función que usa el frontend para el borrador.

9. **Sync/async split.** El puerto es **síncrono** (gpt-tokenizer es JS puro;
   el ratio es una lectura en memoria) y se usa dentro de selectores puros y en
   el camino de planificación sin red. La **captura de uso** es async y ocurre
   una sola vez al cerrar el stream; nunca hay llamada por keystroke.

10. **Compatibilidad / determinismo / cache.** Modelos sin familia y sin
    observaciones → `source: "heuristic"` (fallback, nunca error). Modelos sin
    familia con observaciones → `source: "calibrated"`. **Provider usage ausente**
    (servidor sin `usage`/`prompt_eval_count`, stream truncado o cancelado) → no
    se graba ratio, no se rompe el flujo y el estimado local sigue (nunca crash).
    Texto multilingüe → fallback conservador (ver §8). Tests offline: fixtures
    con `fetch`/SDK mockeados y un `BoundTokenCounter` falso determinista. El
    conteo es determinista (misma entrada → misma salida). El caché de conteo
    (LRU) y el de calibración (LRU) acotan memoria y evitan re-contar.

11. **Settings / migración / export / import.** **Nada.** No hay setting de
    usuario, no hay migración, `EXPORT_SCHEMA_VERSION` sigue en 1, no hay cambios
    en DTOs que se persistan/exporten (el `usage` y el `tokenizer` son
    metadatos efímeros de API/manifiesto). No se rompe S136/S137 (ranking/orden/
    motivos intactos) ni S138 (paridad por contador legacy inyectado).

12. **Dependencia / empaquetado.** `gpt-tokenizer` **4.1.2** (pin exacto), MIT,
    JS puro, 0 dependencias, offline; **solo en `packages/backend`**
    (`dependencies`). Cambia `pnpm-lock.yaml` y el artefacto empaquetado → el
    **release dry-run** de los cinco targets es obligatorio **tras** la
    aprobación de push (no en esta etapa). El import es **síncrono y eager**
    (el puerto es síncrono; **no** se usa `import()` dinámico) y solo de las
    familias necesarias (`gpt-tokenizer/model/*`). No se importa el catálogo
    completo `modelToEncodingMap`: el mapping explícito de `model-encoding.ts`
    basta y no arrastra peso. El arranque/memoria se **mide en verificación**;
    si el coste fuese alto, se aborda en otro slice **sin cambiar el contrato**
    (nunca convirtiendo el puerto en async). El frontend no lo importa jamás.

13. **UI.** Solo superficial, en `components/conversation/`:
    - `context-token-breakdown.tsx`: añade la fila «Herramientas y formato»
      (`toolTokens`, que incluye tools + overhead de plantilla) y una línea de
      procedencia (`tokenizer.source`: exacto/calibrado/estimado) con
      `tabular-nums` y `aria` en los cambios de umbral (reutiliza el patrón
      actual de `aria-live`).
    - `context-manifest-view.tsx`: muestra `tokenizer.source` junto al input;
      si `source === "calibrated"` muestra el factor (p. ej. «×1.6»); si
      `lastUsage` existe, lo muestra como «último uso» separado del estimado.
    - `context-usage-badge.tsx`: usa `estimatedInputTokens` + borrador
      calibrado; mantiene el tooltip «estimado».
    - `use-context-usage.ts`: el borrador usa `estimateScriptAwareTokens(draft)`
      (+4 de overhead de mensaje, como hoy) y, si
      `metadata.tokenizer?.source === "calibrated"`, multiplica por
      `metadata.tokenizer.calibrationFactor` (sin importar `gpt-tokenizer`);
      sigue etiquetado como estimación.
    - i18n en/es para las etiquetas nuevas; identificadores/comentarios en inglés.

14. **API/DTO.** Campos exactos y sin secretos:
    - `PromptContextMetadataDTO` + `ContextManifestDTO`: `tokenizer` (con
      `calibrationFactor`), `toolTokens`, `lastUsage?`.
    - `StreamDoneEvent.done`: `usage?: ObservedUsage` (aditivo, opcional).
    - `GET /context` y `/context/stats`: devuelven `tokenizer` y `toolTokens`
      siempre; `lastUsage` solo si hay una respuesta reciente en la caché.
    - Sin cambios en DTOs persistidos/exportados ni en
      `EXPORT_SCHEMA_VERSION`. El contrato SSE v1 se documenta en
      `docs/13-api-contract.md` en la etapa de docs.

### Fuera de alcance

- **Persistencia/analytics** del uso o de los conteos (BD, archivo, tabla).
- **Export/import** de conteos o calibración (nada viaja; se recalibra al usar).
- **Settings UI** para elegir tokenizer o ver/editar el ratio.
- **`POST /api/tokenize` de Ollama** (endpoint no documentado/inestable).
- **Tokenizers open-weight por modelo** (vocabularios Llama/Mistral/Qwen/…).
- **Tokens de embeddings** (los vectores de S137 se cuentan aparte, si acaso).
- **Coste/precio** por token, **tokens multimodales** (imagen/audio) y **RAG**
  sobre mensajes/lorebooks.
- **Selección de modelo** y **cambio de ratios de las políticas** de S138.
- **Bundle del frontend**: el tokenizer nunca sale del backend; el borrador del
  compositor sigue en heurística (consciente del script, calibrada por el factor
  si existe) y nunca es exacto.

### Decisiones confirmadas por el usuario (2026-11-28)

Confirmadas por el usuario; priman sobre cualquier redacción genérica de arriba:

1. **`gpt-tokenizer` backend-only.** Dependencia runtime del backend, JS puro,
   MIT, 0 dependencias, offline, para el conteo exacto de familias OpenAI
   (`o200k_base`, `o200k_harmony`, `cl100k_base`, `p50k_base`, `r50k_base`
   según aplique). **Pin de versión.** Usar imports por modelo y
   `countChatCompletionTokens` cuando exista (incluye overhead de chat + tools);
   si no, `encodeChat`/`encode` + overhead de tool-schema. El tokenizer **se
   queda en el backend**: no entra en `packages/shared` ni en el bundle del
   frontend.
2. **Ollama sin `/api/tokenize`.** No hay endpoint estable documentado; no se
   depende de él. Fuente exacta post-send: `prompt_eval_count` (entrada) y
   `eval_count` (salida) del chunk NDJSON final. Con ello se calibra el estimado
   local pre-send. **Sin llamada de red extra.**
3. **El tokenizer exacto es el default.** Esto cambia las cifras y, por tanto,
   cuándo compacta y cuántas memorias/lorebook caben. Se conserva la **paridad
   estructural de S138** inyectando un contador «legacy» (heurística) en sus
   tests de paridad; se conservan el ranking/orden/motivos de S136/S137; un eval
   nuevo de S139 mide el default. El cambio de comportamiento se documenta.
4. **Persistencia solo en memoria.** Sin migración, sin export/import, sin
   setting. Caché de conteo LRU acotada + caché de calibración por proceso
   claveada por conversación + proveedor + instancia + modelo. La calibración se
   reconstruye tras reiniciar. Sin conteos ni calibración en DTOs
   persistidos/exportados; solo metadatos efímeros en respuestas API/manifiesto.
5. **Pesos del fallback multilingüe:** se aprueban `CJK/Hangul = 1`, `emoji = 3`,
   `otros complejos = 1` como punto de partida. La eval exige que el fallback
   nunca quede por debajo del tokenizer real y puede subir los pesos (p. ej.
   CJK a 1,5) antes de cerrar el slice; el latino/puntuación tipográfica sigue
   bit-igual.
6. **Constantes de calibración:** se aprueban clamp `[0.5, 2.0]`, EWMA α = 0.3,
   semilla 1.0 y convergencia ≤ ±5 % tras 10 observaciones. Si la eval muestra
   inestabilidad, se ajustan antes de cerrar sin cambiar el contrato.
7. **Compositor aproximado calibrado:** el borrador usa
   `estimateScriptAwareTokens` × `calibrationFactor`; no se añade endpoint de
   conteo por borrador ni se importa `gpt-tokenizer` en el frontend. El servidor
   es autoritativo en preview y envío. El conteo exacto del draft queda
   diferido.
8. **`toolTokens` agregado:** incluye schema de tools + overhead de plantilla de
   chat; la UI lo etiqueta «Herramientas y formato» y las filas del desglose
   suman el total. No se separa el overhead en otro campo.
9. **Subpath de gpt-oss:** el contrato asume `gpt-tokenizer/model/gpt-oss` y deja
   `encoding/o200k_harmony` como alternativa; el implementador verifica cuál
   existe en la versión pinneada. Es un detalle de import, no de arquitectura.
10. **Dry-run de packaging:** con `gpt-tokenizer` cambia `pnpm-lock.yaml`; el
    dry-run de los cinco targets (`win-x64`, `linux-x64`, `linux-arm64`,
    `mac-arm64`, `mac-x64`) es obligatorio antes del merge, después de aprobar el
    push. No publica release ni crea tag.

## Plan de eval

Obligatorio: cambia las cifras de tokens y, por tanto, el disparo de
compactación, el presupuesto de memoria/lorebook y el porcentaje del preview.

- **Ubicación:** `packages/backend/evals/` con runner
  `pnpm --filter @workspace/backend eval` (Vitest, `vitest.eval.config.ts`). Todo
  sin red y determinista.
- **Fixtures:**
  - `packages/backend/evals/fixtures/tokenizer.ts`: corpus determinista de textos
    (inglés, español, CJK, emoji, árabe, código/fichas) con **conteos golden**
    hardcodeados para un puñado de cadenas canónicas (verificados con el
    tokenizer oficial de OpenAI/tiktoken) más el mapping familia↔modelo.
  - Adaptadores falsos: `FakeOllamaAdapter` que emite `prompt_eval_count`/
    `eval_count` en el chunk final; `FakeOpenAIAdapter` que emite `usage`.
  - `TokenCounterPort` falso determinista para aislar selectores.

- **Escenarios:**
  1. **Golden OpenAI.** `countText`/`countMessages`/`countPrompt` sobre el corpus
     coinciden con los conteos golden; `countPrompt` incluye overhead de chat
     (y tools cuando se pasan) para `gpt-4o`/`gpt-3.5-turbo`/`text-davinci-003`/
     `gpt-oss`.
  2. **Mapping.** `resolve` mapea `gpt-4o`/`gpt-4.1`/`gpt-5`/`chatgpt-4o`/
     `o1`/`o3`/`o4`→`o200k_base`, `gpt-oss`→`o200k_harmony`,
     `gpt-4`/`gpt-3.5-turbo`→`cl100k_base`, `text-davinci-003`→`p50k_base`,
     `text-ada-001`→`r50k_base`; `llama3`/`qwen2.5`/modelo Ollama →
     `family: null`.
  3. **Calibración.** Secuencia de observaciones de un falso Ollama con ratio
     real conocido (p. ej. 1.6): el ratio del caché converge dentro de ±5 % del
     ratio real **tras 10 observaciones** (EWMA α = 0.3, semilla 1.0); el
     estimado pre-send siguiente usa el ratio (clamp `[0.5, 2.0]`); el estimado
     no salta con una sola observación. Solo `send`/`continue`/`regenerate`
     registran; el resumen y el título no escriben el ratio de chat.
  4. **Sin doble conteo.** Con un `usage` observado, el `estimatedInputTokens`/
     `totalTokens` del mismo prompt **no** lo incluye; `usage` aparece por
     separado en el SSE `done` y, después de la respuesta, como `lastUsage` en
     metadata/manifiesto.
  5. **Multilingüe conservador.** Para CJK/emoji/árabe, el fallback consciente
     del script (pesos 1/3/1) es `>=` el conteo exacto del tokenizer; para texto
     latino puro (incluida puntuación tipográfica) es **bit-igual** a
     `estimateTextTokens` (baseline S121 intacto).
  6. **Compactación / overflow = 0.** Ventana pequeña (p. ej. 4 000) + muchas
     memorias/lorebook/resumen con el default (tokenizer exacto, con `toolTokens`
     del chat): la suma `system + summary + memories + messages + tools + reserve`
     nunca supera la ventana; el disparo se produce en el umbral correcto con las
     cifras nuevas.
  7. **Determinismo.** Dos ejecuciones sobre los mismos fixtures devuelven los
     mismos conteos, manifiesto y selección.
  8. **Paridad legacy.** Los fixtures de S136/S137 mantienen recall ≥ 0,8 e
     irrelevantes ≤ 0,2 y el mismo orden/motivos al inyectar un contador legacy;
     la paridad `balanced` = baseline de S138 se re-ejecuta con el contador
     legacy inyectado (0 diffs).
  9. **Perf.** Conteo de un prompt grande (p. ej. ~200k chars) bajo presupuesto
     (informativo, p. ej. < 50 ms) y hit de la caché de conteo sin re-contar.

- **Métricas:** tokens por sección vs cap; `estimatedInputTokens` vs ventana;
  overflow (siempre 0); ratio de calibración; recall/irrelevantes de S136/S137;
  paridad `balanced` de S138; determinismo; latencia de conteo.
- **Baseline:** comportamiento actual con la heurística `chars/3` (S121–S138):
  cifras de tokens, punto de disparo de compactación y presupuestos de memoria/
  resumen/lorebook registrados antes del cambio; la **selección** de memoria y el
  **orden** se registran como referencia para exigir igualdad de orden (no de
  punto de corte) tras el cambio.
- **Umbral:** golden OpenAI 100 % exacto; fallback latino bit-igual al baseline;
  fallback multilingüe nunca por debajo del tokenizer; overflow = 0 en todos los
  fixtures; convergencia de calibración ≤ ±5 % del ratio real tras 10
  observaciones (EWMA α=0.3); paridad legacy (contador inyectado) 0 diffs;
  recall S136/S137 ≥ 0,8 e irrelevantes ≤ 0,2 intactos; determinismo. Si el
  fallback multilingüe quedara por debajo del tokenizer, se recalibran los pesos
  de `complex` (1/3/1) antes de cerrar.

## Criterios de aceptación

- [x] `gpt-tokenizer` 4.1.2 (pin exacto) en `packages/backend`
      `dependencies`; no aparece en shared ni en frontend; `pnpm-lock.yaml`
      actualizado.
- [x] `TokenCounterPort` síncrono en `domain/ports/` con
      `resolve(ctx con conversationId) → BoundTokenCounter`
      (`info`/`countText`/`countMessage`/`countMessages`/`countPrompt(tools?)`);
      `TokenCalibrationPort` (`getRatio`/`record`) implementado por
      `TokenUsageCalibrationCache` con `buildTokenCalibrationKey` y el último
      `ObservedUsage` para `lastUsage`; implementación del contador en
      `infrastructure/adapters/secondary/tokenizer/` con imports por modelo
      (síncronos, eager, solo familias usadas).
- [x] `resolve` mapea familias OpenAI (o200k/o200k_harmony/cl100k/p50k/r50k,
      incluidos `gpt-4.1*`/`gpt-5*`/`chatgpt-4o*` → o200k y `gpt-oss` →
      o200k_harmony) con el mapping explícito y ordenado de `model-encoding.ts`;
      `family: null` para Ollama/modelos abiertos; `countPrompt` usa
      `countChatCompletionTokens` (overhead chat+tools) donde exista y
      `encodeChat` + tools si no.
- [x] `countMessage` es aditivo (texto + overhead fijo) y lo usa el bucle de
      selección de la compactación; `countMessages`/`countPrompt` incluyen el
      overhead de chat; el chat, compilador, compactación y preview pasan la
      misma tool de memory proposals a `countPrompt` (resumen/título pasan
      `tools: undefined`).
- [x] Fallback consciente del script en `token-estimate.ts` por script Unicode
      (Latin/Common/Inherited simples; CJK/Hangul **2**, emoji 3, resto complejo
      1): latino (incluida puntuación tipográfica) bit-igual a hoy, multilingüe
      conservador; es el default del contador sin familia y del frontend.
- [x] Captura de uso: Ollama lee `prompt_eval_count`/`eval_count` del chunk
      final (sin sumar `prompt_eval_cached_count`); OpenAI-compatible pide
      `stream_options: { include_usage: true }` best-effort con reintento sin el
      parámetro y caché de capacidad; el chunk final solo-usage no se descarta y
      `createCleanStream`/`propagateToolCalls` lo propagan (tests unitarios).
- [x] `estimateContextWithCounter` sustituye a `estimateContextTokens` en
      producción: `inputTokens = countPrompt(..., tools)` y
      `toolTokens = max(0, inputTokens - systemTokens - messageTokens)` (tools +
      overhead de plantilla); con el contador legacy `toolTokens = 0` y la
      paridad es exacta; la aritmética de reserva/porcentaje no cambia;
      `estimateContextTokens` legacy se conserva para tests/paridad y fallback
      del frontend.
- [x] Compactación, resumen, lorebook, memoria, manifiesto y preview consumen el
      contador ligado (no importan `estimate*Tokens` para el conteo de
      producción); los selectores puros aceptan `countText` opcional.
- [x] `PromptContextMetadataDTO`/`ContextManifestDTO` exponen `tokenizer` (con
      `calibrationFactor`), `toolTokens` y `lastUsage?`; el SSE `done` gana
      `usage?`; el preview **no** lleva `usage`; sin secretos ni persistencia.
- [x] El borrador del compositor usa `estimateScriptAwareTokens` ×
      `calibrationFactor` si `source === "calibrated"`; sigue etiquetado como
      estimación y no importa `gpt-tokenizer`.
- [x] El uso observado nunca se suma al estimado del mismo prompt (sin doble
      conteo); `usage`/`lastUsage` se muestra separado del `estimatedInputTokens`;
      provider usage ausente → no crash y estimado local sigue.
- [x] Con el contador legacy inyectado (tools no contadas), la paridad
      `balanced` de S138 y el ranking/orden/motivos de S136/S137 son bit-iguales
      (tests de no-regresión); el default nuevo cambia las cifras y se mide en el
      eval S139.
- [x] Eval de tokenizer en verde con los umbrales del plan de eval (golden,
      mapping, calibración en 10 observaciones, multilingüe, overflow=0,
      determinismo, paridad, perf).
- [x] `pnpm check`, tests backend/frontend, `pnpm build`, `pnpm audit --prod` y
      `pnpm --filter @workspace/backend eval` pasan.
- [x] Release dry-run de los cinco targets en verde antes del merge: ejecución
      `47690607681` en verde (`win-x64`, `linux-x64`, `linux-arm64`,
      `mac-arm64`, `mac-x64`) con `publish=false`, sin publicar release ni
      crear tag. El slice se mergeó en `c597f4a` (PR #164).
- [x] `CHANGELOG` bajo `[Unreleased]`, en inglés, documentando el cambio de
      comportamiento; sin bump de versión.

## Red tests

- **Comando:**
  - `pnpm --filter @workspace/backend test -- --reporter=dot`
  - `pnpm --filter @workspace/frontend exec vitest run --reporter=dot`
  - `pnpm --filter @workspace/backend eval`
- **Fallo esperado:** imports/tipos ausentes en los módulos nuevos y aserciones
  conductuales que fallan porque producción todavía usa la heurística y descarta
  el `usage`. Los tests de no-regresión (`S139-SH-3`, `S139-COMP-2`,
  `propagateToolCalls`) quedan verdes desde el primer día.
- **Salida relevante:**
  - Backend completo: **16 archivos fallidos / 14 tests fallidos / 1287 tests
    pasados**. Cuatro suites nuevas no se recolectan porque los módulos no
    existen (`model-encoding`, `gpt-tokenizer-counter`,
    `token-usage-calibration-cache`, `estimate-context-with-counter`); el resto
    son fallos conductuales intencionados:
    - `S139-COMP-1`: `expected false to be true` al inyectar un contador exacto
      que cruza el umbral (la heurística no lo cruza).
    - `S139-SUM-1`: `expected 2 to have a length of 4`; el chunking ignora el
      contador inyectado.
    - `S139-MEM-1`: `expected 10 to be less than 10`; `countText` se ignora.
    - `S139-LB-1`: conserva `entry-low` cuando el contador inyectado solo deja
      `entry-high`.
    - `S139-META-1`: `tokenizer`/`toolTokens`/`lastUsage` son `undefined`.
    - `S139-META-2`: el chunk final solo-usage se descarta; `reply.usage` es
      `undefined`.
    - `S139-CAL-2` (send/continue/regenerate): `calibration.records` vacío.
    - `S139-PROV-1`: Ollama descarta `prompt_eval_count`/`eval_count`.
    - `S139-PROV-2`: OpenAI-compatible no envía `stream_options` y no reintenta
      sin él; el chunk solo-usage se pierde.
    - `S139-WRAP-1`: `createCleanStream` descarta el chunk solo-usage.
  - Frontend completo: **4 archivos fallidos / 9 tests fallidos / 525 tests
    pasados**:
    - `S139-SH-1/2/4`: `estimateScriptAwareTokens is not exported yet`; el caso
      CJK cl100k (14 golden) queda rojo a propósito con el peso 1/char y obliga a
      subirlo (1,5/2) antes de cerrar.
    - `S139-UI-1`: no existen la fila «Herramientas y formato» ni la etiqueta de
      procedencia.
    - `S139-UI-2`: el borrador devuelve 6 en vez de 9,6 (no aplica el factor
      1,6) y el tooltip no refleja el tokenizer calibrado.
  - Eval: `tokenizer.eval.test.ts` no se recolecta porque
    `estimate-context-with-counter` aún no existe; los **113 tests de eval
    existentes pasan**.
  - Los tests de no-regresión verdes: `S139-SH-3` (estimador legacy),
    `S139-COMP-2` (paridad legacy), `propagateToolCalls` (ya propaga el chunk) y
    el resto de tests existentes de los archivos extendidos.
  - Nota: el subagente `slice-test-author` no pudo ejecutar shell por permisos;
    los comandos y la salida anteriores los ejecutó el orquestador.

## Decisiones

- **Dependencia y puerto.** `gpt-tokenizer@4.1.2` queda como dependencia runtime
  del backend, con pin exacto y JS puro. El puerto `TokenCounterPort` es
  síncrono; la implementación `GptTokenizerCounter` vive en
  `infrastructure/adapters/secondary/tokenizer/` y resuelve las familias exactas
  `o200k_base`, `o200k_harmony`, `cl100k_base`, `p50k_base` y `r50k_base`. El
  mapping explícito y ordenado de `model-encoding.ts` solo aplica al proveedor
  `openai-compatible`; Ollama usa siempre el fallback (calibrado o heurístico),
  nunca un tokenizer OpenAI.
- **Uso observado.** Ollama toma `prompt_eval_count`/`eval_count` del chunk
  final (sin sumar `prompt_eval_cached_count`) y no usa `/api/tokenize`.
  OpenAI-compatible pide `stream_options.include_usage` de forma best-effort,
  reintenta una vez sin el parámetro y cachea la capacidad por instancia. Sin
  `usage`, el estimado local sigue y no se graba ratio.
- **Calibración.** `TokenUsageCalibrationCache` usa EWMA con semilla 1.0,
  α = 0.3 y clamp `[0.5, 2.0]`, clave
  `conversation:provider:instance:model`. Solo `send`, `continue` y
  `regenerate` graban el ratio de chat; resumen y título no. El fix M1 de
  `9c8de89` añade `countPromptRaw` y
  `ContextManifestDTO.rawEstimatedInputTokens`: el registro usa el conteo **sin
  factor**, nunca el estimado calibrado, así el ratio converge a `R` y no a
  `√R`.
- **Peso final del fallback.** CJK/Hangul cuenta **2** por code point, emoji 3 y
  el resto de scripts complejos 1. La muestra golden
  `"龙在森林里飞翔。"` tiene 8 code points (`。` es `Common`); con 1.5 daba 12
  frente a los 14 de cl100k, y con 2 da 15. Latino/Common/Inherited sigue
  bit-idéntico al baseline de S121.
- **Tools y formato.** `toolTokens` agrupa el schema de tools y el overhead de
  plantilla de chat. `ContextTokenEstimate.toolTokens` es opcional para
  conservar la paridad estricta del contador legacy, pero
  `estimateContextWithCounter` lo devuelve siempre; la UI lo pinta como
  «Herramientas y formato».
- **Compositor.** El borrador sigue en el frontend con
  `estimateScriptAwareTokens` × factor de calibración (sin `ceil` adicional) y
  sin importar `gpt-tokenizer`; el servidor es autoritativo en preview y envío.
- **Sin persistencia.** No hay migración, export/import, setting ni bump de
  versión; `EXPORT_SCHEMA_VERSION` sigue en 1. Las cachés de conteo y
  calibración son LRU en memoria y se reconstruyen al reiniciar.
- **Campo raw interno.** `rawEstimatedInputTokens` es un campo interno del
  manifiesto para calibrar; no se persiste ni se exporta y el frontend no lo
  usa.
- **Test-infra del frontend.** `test-setup.ts` gana un `afterEach(cleanup)`
  global, necesario con `globals: false` para no acumular DOM entre pruebas; la
  suite completa de frontend pasa.

## Verificación

- **Tests backend:** `pnpm --filter @workspace/backend test`: 188 archivos /
  1321 tests, todos en verde.
- **Tests frontend:** `pnpm --filter @workspace/frontend exec vitest run`: 99
  archivos / 534 tests, todos en verde.
- **Evals:** `pnpm --filter @workspace/backend eval`: 5 archivos / 122 tests, en
  verde.
- **`pnpm check`:** 7/7 `check:arch`, typecheck 5/5, lint 5/5.
- **`pnpm build`:** 4/4 tareas correctas.
- **`pnpm audit --prod`:** sin vulnerabilidades conocidas.
- **`git diff --check`:** limpio.
- **Sin migración ni cambios de export/import:** `EXPORT_SCHEMA_VERSION` sigue
  en 1; sin bump de versión ni release.
- **Release dry-run:** **PASS** en la ejecución
  [`47690607681`](https://github.com/TheFallen0000/roleplay-manager/actions/runs/47690607681)
  sobre `feat/S139-tokenizer` (`publish=false`): `win-x64`, `linux-x64`,
  `linux-arm64`, `mac-arm64` y `mac-x64` en verde; el job de publicación quedó
  omitido. No se publicó release ni se creó tag.
- **Prueba manual:** no se registró una sesión manual en el cierre; los cambios
  de UI quedan cubiertos por los tests de componente.

## Review

- **Estado:** PASS WITH NOTES
- **Informe:** `docs/10-slices/S139-review.md`
- **Bloqueantes resueltos:** M1 (la calibración se alimentaba del estimado ya
  calibrado y convergía a `√R`), resuelto en `9c8de89` con `countPromptRaw`,
  `rawEstimatedInputTokens` y tests de regresión de ciclo completo.
- **Diferidos:** M2–M6 y N1–N9 quedan anotados abajo y en el informe; no
  bloquean el slice.

## Riesgos

| Riesgo | Prob. | Impacto | Mitigación |
| ------ | ----- | ------- | ---------- |
| El conteo exacto cambia cuándo compacta y cuántas memorias/lorebook caben de forma perceptible | Alta | Medio | Cambio intencional y documentado; eval S139 fija overflow=0 y paridad de orden; el ratio/fallback se calibra |
| Fallback multilingüe subestima CJK/emoji (overrun silencioso) | Media | Alto | Eval multilingüe exige `fallback >= exacto`; peso de `complex` recalibrable |
| `gpt-tokenizer` engorda el bundle del backend / arranque | Media | Bajo | Imports síncronos solo de las familias usadas (no el catálogo completo); medir arranque/memoria en verificación; si el coste es alto, se aborda en otro slice sin cambiar el contrato síncrono |
| Cambio de lockfile/artefacto rompe empaquetado de una plataforma | Media | Alto | Release dry-run de los cinco targets obligatorio tras aprobar el push |
| Doble conteo del uso observado en el mismo prompt | Media | Medio | Invariante por construcción (el uso solo calibra y se muestra aparte como `usage`/`lastUsage`); test dedicado |
| Ratio de calibración inestable con pocas observaciones | Media | Bajo | EWMA α=0.3 + clamp `[0.5, 2.0]`; convergencia exigida tras 10 observaciones; el estimado nunca salta por una sola observación |
| Divergencia borrador (cliente heurística calibrada) vs envío (servidor exacto) | Alta | Bajo | Aceptado y documentado; el servidor es autoritativo, el preview muestra la procedencia y el borrador aplica el factor de calibración |
| `stream_options.include_usage` rechazado por un servidor OpenAI-compatible | Media | Bajo | Reintento best-effort sin el parámetro + caché de capacidad por instancia; sin usage el estimado local sigue |
| Regresión de S138/S136/S137 por la nueva cifra | Media | Alto | Contador legacy inyectado (tools no contadas) en los tests de paridad; ranking/orden/motivos intactos |
| `StreamChunk`/`done` gana campos y rompe consumidores SSE | Baja | Medio | Campos opcionales/aditivos; el contrato SSE v1 de `docs/13-api-contract.md` documenta `usage` y la procedencia del tokenizer |

## Deferred

**Notas de review no bloqueantes** (detalle en `S139-review.md`):

- **M2** — `CleanStreamOutput` exige `content` y el consumidor usa un cast
  (`memory-proposal-extractor.ts`). Pasar a `content?: string` o a una unión
  discriminada y quitar el cast.
- **M3** — el `sr-only` de `context-usage-badge.tsx` es un hook de test porque el
  tooltip no se monta en jsdom; abrir el tooltip o asertar el `aria-label`.
- **M5** — el nombre «falls back to encodeChat» del test de cl100k es inexacto:
  `gpt-3.5-turbo` sí expone `countChatCompletionTokens`; las aserciones pasan.
- **M6** — falta un golden de `countText`/`countPrompt` para
  `o200k_harmony`; hoy `gpt-oss-20b` solo se prueba en `resolveFamily`.
- **N1** — `getLastUsage?`/`recordUsage?` son opcionales en
  `TokenCalibrationPort`; una implementación parcial los pierde en silencio.
- **N2** — el constructor de fallback de send/continue/regenerate puede quedarse
  sin contador; latente, producción siempre lo inyecta.
- **N3** — `splitIntoChunks` recalcula `countPrompt` sobre un array creciente,
  O(n²) en transcripciones grandes; el gate de perf es informativo.
- **N4** — un 404 de OpenAI marca `includeUsageSupported = false` aunque la base
  URL sea incorrecta; el reintento devuelve el error correcto.
- **N6** — `afterEach(cleanup)` global en `test-setup.ts`; confirmado como
  cambio intencional de test-infra (ver Decisiones), no requiere acción.
- **N7** — `ContextTokenEstimate.toolTokens` sigue opcional para la paridad
  legacy; los consumidores usan `?? 0`.
- **N8** — `GenerateSummaryUseCase` recibe `tokenCounter` como 13.º argumento,
  después de dos opcionales; posición frágil aunque verificada.
- **N9** — `rawEstimatedInputTokens` viaja en `GET /context`/SSE como artefacto
  interno; aclarar el comentario o sacarlo del DTO si se quiere una superficie
  más limpia.

**Fuera de alcance:**

- **Tokenizer open-weight por modelo** (vocabularios Llama/Mistral/Qwen/…) — solo
  si un usuario real lo pide y se justifica el peso.
- **Persistencia del uso/calibración** (tabla o archivo) — solo si se quiere
  analytics o no recalibrar tras cada reinicio.
- **Settings UI del tokenizer** (elegir familia, ver ratio) — el manifiesto ya
  muestra la procedencia.
- **`/api/tokenize` de Ollama** — descartado; re-evaluar solo si Ollama lo
  documenta de forma estable.
- **Coste/precio por token y tokens multimodales** — fuera de alcance.
- **Borrador del compositor exacto** — el frontend sigue en heurística
  consciente del script (calibrada por el factor si existe) para no embeber el
  tokenizer; re-evaluar solo si el desajuste draft/envío no se resuelve con el
  factor de calibración.

## Commits

1. `d2d0b4b` `docs(slice): add S139 RFC`
2. `fb6b8c1` `docs(slice): record S139 review decisions`
3. `f0c3df7` `docs(slice): approve S139 RFC`
4. `de0ba7f` `docs(slice): add S139 test plan`
5. `2cfe691` `test(tokenizer): add S139 red tests and eval fixtures`
6. `22f1405` `feat(tokenizer): add token counter contracts and local tokenizer`
7. `1d8543c` `feat(context): apply tokenizer to context budgets`
8. `c1273c1` `feat(chat): capture provider usage and calibrate token counts`
9. `f0ac4e1` `feat(frontend): show tokenizer source and tools in context UI`
10. `283ccd3` `fix(context): include tools in preview manifest`
11. `9c8de89` `fix(tokenizer): calibrate against the raw prompt estimate`
12. `e4abf5a` `docs(slice): add S139 review report`
13. `3cec4c0` `docs(slice): complete S139 slice documentation`

El slice se mergeó con squash en `c597f4a`
(`feat(tokenizer): add real per-provider token counting (#164)`) el 2026-12-06.
Las entradas de `CHANGELOG` se publican en `chore(release): v1.59.0`.
