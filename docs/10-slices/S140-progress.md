# S140 — Hardening de tokenizer, resumen y calibración de contexto

**Estado:** En progreso
**Inicio:** 2026-12-06
**Fin:** —

> `Draft` → `Aprobado` → `En progreso` → `Completado`.
> Solo el usuario cambia `Draft` a `Aprobado`.

## Descripción

S140 cierra los puntos no bloqueantes que dejó el review de S139 (M2–M6, N1–N9)
y valida con evidencia real la calibración de las políticas `fast`/`balanced`/
`deep` de S138. Es un slice de **hardening**: no añade funcionalidad, no cambia
las cifras de producción ni los ratios, y no toca el RAG epic. Entrega contratos
de tipos más honestos (`CleanStreamOutput`, `toolTokens`, puerto de calibración,
constructor de `GenerateSummaryUseCase`), un chunking de resumen lineal-logarítmico
equivalente al actual, un golden de `o200k_harmony`, el fix del 404 de
OpenAI-compatible, la retirada del artefacto interno `rawEstimatedInputTokens` de
la API pública y un eval de políticas respaldado por el tokenizer real.

## RFC

### Problema

El review de S139 quedó `PASS WITH NOTES`: los puntos M2–M6 y N1–N9 son nits de
calidad y riesgos latentes que no bloqueaban el merge pero conviene cerrar. Con
evidencia de archivo/línea:

1. **M2 — `CleanStreamOutput` miente sobre su forma.** El tipo exige `content:
   string` (`packages/backend/src/lib/memory-proposal-extractor.ts:203-209`), pero
   en runtime se emite un chunk solo-`usage` sin `content` con un cast
   (`:242`, `yield { usage: chunk.usage } as unknown as CleanStreamOutput`). El
   consumidor ya comprueba `chunk.content !== undefined`
   (`packages/backend/src/application/services/chat-engine.service.ts:329-334`);
   el cast oculta el contrato y hace que un lector del tipo crea que `content`
   siempre está.
2. **M3 — `sr-only` de `context-usage-badge.tsx:116-118` es un hook de test.**
   El `<span class="sr-only">` con `chat.contextUsageEstimated` solo existe para
   que `context-usage-badge.test.tsx:87-103` encuentre el texto
   `/exact value depends on the model tokenizer/i` en jsdom, porque el
   `TooltipContent` no se monta si el tooltip no está abierto. El texto
   accesible real ya vive en el `aria-label` de la badge (`:30-38,57`).
3. **M5 — nombre de test inexacto.** `gpt-tokenizer-counter.test.ts:85` llama al
   test «cl100k falls back to encodeChat plus tools», pero `gpt-3.5-turbo` **sí**
   exporta `countChatCompletionTokens`; el fallback a `encodeChat` no ocurre para
   esa familia. Las aserciones pasan, pero el nombre/comentario engaña.
4. **M6 — `o200k_harmony` sin golden de conteo.** `gpt-oss-20b` se prueba solo en
   `resolveFamily` (`model-encoding.ts:15`); no hay aserción de que
   `countText`/`countPrompt` del import `gpt-tokenizer/model/gpt-oss-20b`
   (`gpt-tokenizer-counter.ts:8`) produzca cifras correctas.
5. **N1 — `TokenCalibrationPort` con métodos opcionales que se pierden en
   silencio.** `getLastUsage?`/`recordUsage?`
   (`packages/backend/src/domain/ports/token-calibration.port.ts:13-14`) son
   opcionales; una implementación parcial los omite y el compilador usa
   `this.calibration?.getLastUsage` (`context-compiler.service.ts:215-217`), de
   modo que el fallo es silencioso.
6. **N2 — constructor de fallback de send/continue/regenerate sin contador.**
   `send-message.use-case.ts:107-135` (idéntico en
   `continue-conversation.use-case.ts:94-123` y
   `regenerate-reply.use-case.ts:96-125`) construye un `ChatEngine` con un
   `ContextCompiler(promptContextBuilder)` **sin** `tokenCounter` cuando no recibe
   un `ChatEngine`; es el mismo *wiring* duplicado diferido en S129
   (`S129-review.md:52-57`, `S129-progress.md:229`). En producción el container
   siempre inyecta el `ChatEngine` completo; el camino latente, si llegara a
   ejecutarse, contaría con el estimador legacy y divergiría de forma silenciosa.
7. **N3 — `splitIntoChunks` es O(n²).** El bucle de
   `generate-summary.use-case.ts:460-501` recalcula `countPrompt` sobre un array
   `next = [...current, message]` creciente por cada mensaje (`:480-489`); en
   transcripciones grandes esto es cuadrático. El gate de perf de S139 solo cubre
   `countText`, no el chunking.
8. **N4 — un 404 de OpenAI-compatible marca `includeUsageSupported = false`.**
   `openai-compatible.adapter.ts:416-427` incluye `404` en la lista de rechazos de
   `stream_options`, así que una base URL incorrecta hace que el adapter cachee
   `false` y reintente sin el parámetro (`:323-340`); el reintento devuelve el
   error correcto, pero la capacidad queda cacheada en falso para el resto del
   proceso. Un 404 es casi siempre una base URL mal configurada, no un rechazo del
   parámetro.
9. **N7 — `ContextTokenEstimate.toolTokens` opcional por paridad.**
   `packages/shared/src/lib/token-estimate.ts:71-81` declara `toolTokens?: number`
   para que el estimador legacy no lo emita; los consumidores recurren a
   fallbacks (`context-compiler.service.ts:229` con `?? 0` y
   `get-prompt-context.use-case.ts:114` con `?? manifest?.toolTokens`).
   El contrato queda laxo a cambio de una paridad que ya se puede expresar
   emitiendo `0`.
10. **N8 — `GenerateSummaryUseCase` recibe `tokenCounter` como 13.º argumento.**
    `generate-summary.use-case.ts:78-92`: el contador viene **después** de dos
    opcionales (`playerCharacterRepository?`, `retrieval?`). Solo hay 3 sitios de
    construcción (container, eval `context-policy.eval.test.ts:407-425`, tests),
    pero la posición es frágil y obliga a pasar `null` intermedios.
11. **N9 — `rawEstimatedInputTokens` es un artefacto interno en la API pública.**
    `packages/shared/src/types/context.ts:84-88` lo expone en
    `ContextManifestDTO` (viaja en `GET /context` y en el manifiesto del preview/
    SSE). Se escribe en `context-compiler.service.ts:199-235` y lo leen los tres
    use cases (`send-message.use-case.ts:214-215`,
    `regenerate-reply.use-case.ts:185-186`,
    `continue-conversation.use-case.ts:200-201`) como denominador de la
    calibración. No se persiste ni exporta, y el frontend no lo usa, pero ensucia
    el contrato público.
12. **Calibración de S138: validar los ratios con el eval.** Con el tokenizer real
    `o200k` y `countText` inyectado en `selectMemoriesForPrompt` sobre los
    fixtures 8k de S138, los presupuestos 480/960/1440 incluyen 10/21/32 memorias
    (tokens 459/932/1405): la dirección prometida (`fast` < `balanced` < `deep`)
    se mantiene y los caps se respetan. Falta fijar esa evidencia en un eval
    reproducible respaldado por el tokenizer, para que una regresión no pase
    desapercibida.

N6 (`afterEach(cleanup)` global en `test-setup.ts`) queda **confirmado como
intencional** (ver S139 Decisiones) y no requiere acción en este slice.

### Restricciones

- **Hexagonal.** Todos los cambios son de contrato interno en
  `domain/`/`application/`/`infrastructure/` o de tipo en `shared/`; nada de
  `gpt-tokenizer`, `drizzle-orm` ni `express` fuera de su capa. El puerto
  `TokenCounterPort` sigue **síncrono**.
- **`shared/` puro.** Los tipos tocados (`ContextTokenEstimate`,
  `ContextManifestDTO`) no importan runtime de React/UI/DB. Ningún cambio mete el
  tokenizer en `shared` ni en el bundle del frontend.
- **Sin cambios de comportamiento de producción.** M3–M6, N1–N8 no alteran cifras
  ni selección. N3 **debe** producir exactamente los mismos límites de chunk y el
  mismo presupuesto; solo cambia la complejidad. N4 solo corrige el cacheado de
  la capacidad, no el resultado de un stream válido.
- **Compatibilidad honesta.** N9 es el único cambio de **contrato público**
  (retira un campo opcional de `ContextManifestDTO`); los demás son internos o de
  tipo. Ver §Decisión y §Riesgos.
- **Sin version bump, tag, publish ni release.** Root sigue en 1.59.0; los cambios
  van bajo `[Unreleased]` en el CHANGELOG (etapa de docs).
- **Sin tocar el RAG epic** (mensajes/lorebooks, reranking, memoria
  cross-conversation, tokenizers open-weight, persistencia de calibración,
  settings UI del tokenizer, conteo exacto del compositor, coste/multimodal,
  FTS5/ANN/sqlite-vec).
- **Sin dependencias nuevas.** No cambia `pnpm-lock.yaml` ni el empaquetado; no
  hace falta release dry-run.
- **Determinismo y offline.** Tests/evals sin red; los fixtures usan contadores
  falsos o el tokenizer local.
- **500 líneas / i18n / nombres en inglés.** La única UI tocada es la de M3
  (borrar un nodo); identificadores y comentarios en inglés; la prosa del doc en
  español.

### Opciones consideradas

#### M2 — forma de `CleanStreamOutput`

| Opción | Ventajas | Costes | ¿Elegida? |
| ------ | -------- | ------ | --------- |
| A. `content?: string` (y `usage?` ya opcional) | Elimina el cast de `:242`; refleja la realidad (chunk solo-`usage`, chunk solo-texto o ambos); cambio mínimo en consumidores | El consumidor ya comprueba `content !== undefined`, así que no hay cambio semántico | **Sí** |
| B. Unión discriminada `{ kind: "content"; content } \| { kind: "usage"; usage }` | Contrato exhaustivo | `createCleanStream` ya separa texto y `usage` en yields distintos (`memory-proposal-extractor.ts:223-243`), así que `CleanStreamOutput` nunca lleva ambos hoy; aun así obliga a reescribir cada `yield`/consumidor por una ganancia que `content?` ya da; más churn | No |
| C. Dejar el cast | Sin cambios | Sigue mintiendo el tipo | No |

#### M3 — `sr-only` de `context-usage-badge`

| Opción | Ventajas | Costes | ¿Elegida? |
| ------ | -------- | ------ | --------- |
| A. Quitar el `sr-only` y asertar el `aria-label` (ya existente) en el test | Elimina un hook de test; el texto accesible sigue vivo en `aria-label`; el test comprueba el contrato real | El test pasa de buscar el texto del tooltip a buscar el `aria-label` | **Sí** |
| B. Abrir el tooltip en el test (fire `pointerEnter`/`focus`) y asertar su contenido | Prueba el tooltip real | Más frágil en jsdom (el `Tooltip` de shadcn monta el contenido en un portal; hay que esperar al estado abierto); no elimina el `sr-only` muerto | No |
| C. Conservar `sr-only` como ayuda de screen reader | Sin tocar el test | El nodo es redundante con el `aria-label` de la badge y solo vive para jsdom | No |

#### M5 — nombre/comentario del test de cl100k

| Opción | Ventajas | Costes | ¿Elegida? |
| ------ | -------- | ------ | --------- |
| A. Renombrar a «uses `countChatCompletionTokens` and stays deterministic» y corregir el comentario | El nombre describe lo que hace el código (`gpt-tokenizer-counter.ts:148-154` usa `countChatCompletionTokens` cuando existe) | Edición de un string de test | **Sí** |
| B. Dejar el nombre | Sin cambios | Sigue engañando | No |

#### M6 — golden de `o200k_harmony`

| Opción | Ventajas | Costes | ¿Elegida? |
| ------ | -------- | ------ | --------- |
| A. Añadir un test golden `S140-HARMONY-1` para `gpt-oss-20b` con los conteos medidos con `gpt-tokenizer` 4.1.2 (corpus y chat de referencia de S139) | Cubre el import real de harmony; detecta si el subpath cambia de comportamiento | 11 aserciones más | **Sí** |
| B. Solo mantener `resolveFamily` | Sin cambios | El único modelo con tokenizer harmony queda sin cifra verificada | No |

Los valores medidos (idénticos a `o200k_base` para este corpus):
`countText` Hola mundo=2, «¡¿—…»=6, El dragón escupe fuego.=7, 龙在森林里飞翔。=7,
ドラゴンが森を飛ぶ。=9, 용이 숲을 난다.=8, التنين يطير في الغابة.=9, hola 🙂=2,
😀😀=2, `const x = 42`=5; `countPrompt` del chat de referencia =31 y con la tool de
memory =292.

#### N1 — métodos de calibración opcionales vs requeridos

| Opción | Ventajas | Costes | ¿Elegida? |
| ------ | -------- | ------ | --------- |
| A. Hacer `getLastUsage`/`recordUsage` **requeridos** en `TokenCalibrationPort` | Elimina la pérdida silenciosa; el compilador llama `getLastUsage(...)` sin el `?.` del método; los fakes de test quedan explícitos | Los fakes parciales (p. ej. `gpt-tokenizer-counter.test.ts:10-13` y otros) deben añadir dos stubs | **Sí** |
| B. Mantener opcionales | Sin churn | El fallo sigue siendo silencioso; el `?.` enmascara implementaciones incompletas | No |

#### N2 — constructor de fallback de send/continue/regenerate

| Opción | Ventajas | Costes | ¿Elegida? |
| ------ | -------- | ------ | --------- |
| A. **Require** `chatEngine` (parámetro no opcional) y borrar el fallback | Elimina el *wiring* duplicado (cierra el deferido de S129) y el camino latente sin contador; el container es el único punto de ensamblado | Los tests que construyen los use cases **sin** `ChatEngine` (solo rutas de early-return; el conteo exacto se confirma en la etapa de tests) deben inyectar un `ChatEngine` stub; hay que actualizar los 3 constructores | **Sí** |
| B. Mantener el fallback pero inyectarle el `tokenCounter` (hardening) | Conserva la ergonomía de tests | Sigue duplicando el *wiring* y mantiene dos fuentes de verdad; más superficie que mantener | No |
| C. Status quo documentado | Sin cambios | Riesgo latente: si el fallback se ejecutara, contaría con el estimador legacy | No |

#### N3 — optimización de `splitIntoChunks`

| Opción | Ventajas | Costes | ¿Elegida? |
| ------ | -------- | ------ | --------- |
| A. Búsqueda exponencial + binaria del mayor prefijo que cabe, conservando el chequeo aditivo `currentTokens + cost` (con `estimateTextTokens` sin contador) y el `countPrompt` exacto | O(n log n); los límites y el presupuesto **no cambian** (equivalencia) | Algoritmo más sutil; hay que conservar la regla de mensaje único (`current.length === 0` incluye aunque exceda `budget`) y un test de equivalencia determinista | **Sí** |
| B. Recálculo incremental del `countPrompt` (mantener un contador de chat acumulado) | Simple de razonar | El puerto no expone un coste incremental exacto por mensaje; replicar el formato de chat en `application/` duplicaría la lógica del tokenizer y acoplaría la capa a la implementación; descartado | No |
| C. Dejar O(n²) + test de perf | Sin cambios de algoritmo | No resuelve el problema; el gate de perf seguiría sin cubrir el chunking | No |

#### N4 — 404 en `isStreamOptionsRejection`

| Opción | Ventajas | Costes | ¿Elegida? |
| ------ | -------- | ------ | --------- |
| A. Quitar `404` de la lista (`400`/`422`/`501` + match de mensaje se mantienen) | Un 404 propaga como `PROVIDER_CONNECTION_FAILED` (`:390-408`) sin contaminar la capacidad | Rompe servidores que **rechazan el parámetro con 404**: ya no reintentarían sin `stream_options`; corrige el caso concreto a costa de perder el fallback | No |
| B. Mantener `404` en la lista y marcar `includeUsageSupported = false` **solo después** de que el reintento sin `stream_options` resuelva | Maneja a la vez «el servidor rechaza el parámetro con 404» y «base URL incorrecta»: si el reintento también falla (404), el flag nunca se invierte | Reordena la asignación del flag (del `catch` al post-reintento); test con un `client` falso que 404 en ambos intentos y otro que 404 solo en el primero | **Sí** |
| C. Status quo | Sin cambios | La capacidad queda en falso tras una base URL incorrecta | No |

#### N7 — `ContextTokenEstimate.toolTokens` opcional vs requerido

| Opción | Ventajas | Costes | ¿Elegida? |
| ------ | -------- | ------ | --------- |
| A. Hacerlo requerido (`toolTokens: number`); `estimateContextTokens` legacy emite `0` | El tipo de `ContextTokenEstimate` deja de mentir; la paridad legacy se expresa con `0` explícito en vez de ausencia | Cambio de tipo en `shared` + emitir `0` en el legacy + editar `get-prompt-context.use-case.ts:114` para preservar el fallback al manifiesto | **Sí** |
| B. Mantener opcional | Sin churn | El `toolTokens?` sigue laxo y los consumidores siguen con fallbacks | No |

#### N8 — constructor de `GenerateSummaryUseCase`

| Opción | Ventajas | Costes | ¿Elegida? |
| ------ | -------- | ------ | --------- |
| A. Agrupar la cola opcional en `GenerateSummaryDeps` (`playerCharacterRepository?`, `retrieval?`, `tokenCounter?`) | Autodocumentado; sin posiciones frágiles ni `null` intermedios; los 3 sitios de construcción se actualizan | Refactor mecánico de constructor + `this.*` internos + 3 sitios | **Sí** |
| B. Documentar y dejar posicional | Sin churn | La posición 13.ª tras dos opcionales sigue siendo frágil | No |

#### N9 — `rawEstimatedInputTokens` en el DTO público

| Opción | Ventajas | Costes | ¿Elegida? |
| ------ | -------- | ------ | --------- |
| A. Mantenerlo en `ContextManifestDTO` con comentario interno | Sin cambios | El artefacto de calibración sigue viajando en `GET /context`/SSE | No |
| B. Moverlo al tipo interno `CompiledContext` (`rawEstimatedInputTokens?`), reenviarlo en `PreparedChatContext` y quitarlo de `ContextManifestDTO`; los use cases leen `prepared.rawEstimatedInputTokens ?? prepared.manifest.estimatedInputTokens` | API pública limpia; la calibración conserva el denominador raw sin ensuciar el contrato | Cambio de **contrato público** (se retira un campo opcional); hay que tocar `context-compiler.service.ts`, `chat-engine.service.ts` (`prepareContext`), los 3 use cases y el tipo compartido | **Sí** |
| C. `CompiledContext` con el raw **y** mantenerlo en el DTO (transición) | Sin romper clientes | Duplica el campo y deja la deuda en el DTO; no es necesario porque el campo se añadió en S139 sin documentarse en el CHANGELOG | No |

#### Calibración de S138 — ratios `fast`/`deep`

| Opción | Ventajas | Costes | ¿Elegida? |
| ------ | -------- | ------ | --------- |
| A. **Mantener** los ratios (480/960/1440) y añadir un eval de políticas respaldado por el tokenizer que fija los conteos exactos | La evidencia ya confirma la dirección y los caps; no se recalibra especulativamente; el eval hace reproducible el hallazgo | Un eval nuevo (sin tocar `context-policy.ts`) | **Sí** |
| B. Recalibrar los ratios ahora | Ajustaría los números a un objetivo no especificado | Sin señal del eval que lo pida; riesgo de cambiar comportamiento sin necesidad | No |

### Decisión

Se eligen, por decisión point: **M2 → A**, **M3 → A**, **M5 → A**, **M6 → A**,
**N1 → A**, **N2 → A**, **N3 → A**, **N4 → B**, **N7 → A**, **N8 → A**, **N9 → B**
y **calibración → A**. Detalle:

1. **M2.** `CleanStreamOutput.content` pasa a `content?: string`; se elimina el
   `as unknown as CleanStreamOutput` de `memory-proposal-extractor.ts:242`. El
   consumidor (`chat-engine.service.ts:329-334`) mantiene su guard
   `chunk.content !== undefined` (o `if (chunk.content)`), sin cambio semántico.
   Es un contrato **interno** (servicio de aplicación), no API pública.
2. **M3.** Se borra el `<span class="sr-only">` de `context-usage-badge.tsx:116-118`
   y `context-usage-badge.test.tsx:87-103` aserta el `aria-label` de la badge
   (`getByLabelText`, que empieza por «Estimated context») en lugar del texto del
   tooltip; la frase concreta «exact value depends on the model tokenizer» deja
   de asertarse en jsdom. El contenido accesible real ya está en `aria-label`;
   no se pierde accesibilidad.
3. **M5.** Se renombra el test `S139-EXACT-1: cl100k …` a un nombre que refleje
   que `gpt-3.5-turbo` usa `countChatCompletionTokens`, y se corrige el comentario.
   Solo tests.
4. **M6.** Nuevo `S140-HARMONY-1` en `gpt-tokenizer-counter.test.ts` con los
   golden de `o200k_harmony` listados arriba (corpus + chat de referencia + tool).
5. **N1.** `TokenCalibrationPort.getLastUsage`/`recordUsage` pasan a **requeridos**
   (los métodos, no la dependencia del puerto en los use cases).
   `TokenUsageCalibrationCache` (producción) ya los implementa; los fakes de test
   añaden dos stubs. El compilador llama `getLastUsage(...)` sin el `?.` del
   método (el puerto sigue siendo opcional).
6. **N2.** `chatEngine` pasa a **requerido** en los tres use cases; se borra el
   fallback que construía loader/compilador/counter. Cierra el deferido de S129.
   Los tests que construían **sin** `ChatEngine` (solo rutas de early-return;
   «~18» es el número de sitios de construcción y no todos omiten `chatEngine`;
   el conteo se confirma en la etapa de tests) inyectan un `ChatEngine` stub (o
   un helper `makeStubChatEngine()`); ninguna ruta de early-return toca
   `chatEngine`, así que el stub es trivial.
7. **N3.** `splitIntoChunks` usa búsqueda exponencial + binaria del mayor prefijo
   que cumple **a la vez** el chequeo aditivo y el chequeo exacto
   (`countPrompt("", prefix) <= budget`), conservando dos reglas del código actual
   (`generate-summary.use-case.ts:473-497`): (a) el coste aditivo es
   `counter ? counter.countText(text) : estimateTextTokens(text)` **+ 2**, es
   decir `estimateTextTokens` cuando no hay contador; y (b) la regla de mensaje
   único — si `current.length === 0` el mensaje se incluye siempre aunque él solo
   exceda `budget` (`:490-495`), así que un mensaje sobredimensionado nunca se
   descarta solo. Ambas condiciones son monótonas en el tamaño del prefijo, así
   que la búsqueda es válida. **Invariante:** los chunks resultantes son
   idénticos a los de hoy. El test de equivalencia usa una **copia local** del
   greedy actual como referencia (no llama al helper de producción) y cubre el
   mensaje único que excede el presupuesto; la afirmación de perf mide el
   **número de llamadas a `countPrompt`** con un contador falso instrumentado, no
   el wall-clock.
8. **N4.** Se mantiene `404` en `isStreamOptionsRejection` y se mueve la
   asignación `this.includeUsageSupported = false` del `catch`
   (`openai-compatible.adapter.ts:331-337`) al **después** del reintento sin
   `stream_options`, de modo que solo se cachea `false` cuando el reintento
   resuelve. Si el reintento también falla (base URL incorrecta), el error
   propaga como `PROVIDER_CONNECTION_FAILED` (`:390-408`) y el flag no se
   invierte. Tests: un `client` falso que lanza 404 en ambos intentos (el flag
   queda `true`) y otro que 404 solo en el primero y resuelve en el reintento (el
   flag pasa a `false`).
9. **N7.** `ContextTokenEstimate.toolTokens` pasa a `number` requerido;
   `estimateContextTokens` (legacy) emite `toolTokens: 0`. El `?? 0` de
   `context-compiler.service.ts:229` **se conserva** (guarda un `tokenEstimate`
   null, no el `toolTokens`); `get-prompt-context.use-case.ts:114` pasa a
   `counter ? tokenEstimate.toolTokens : manifest?.toolTokens` para no devolver
   `0` cuando no hay contador y sí hay `manifest.toolTokens`. El campo
   `toolTokens?` de los DTOs (`PromptContextMetadataDTO`/`ContextManifestDTO`) y
   el `?? 0` del frontend (`context-token-breakdown.tsx:21`) **no cambian** (es
   otro tipo). Cambio de tipo en `shared`, sin cambio de JSON en runtime.
10. **N8.** La cola opcional de `GenerateSummaryUseCase` pasa a un objeto
    `GenerateSummaryDeps` (nombre definitivo; no choca con el
    `GenerateSummaryOptions` del método `execute`) con `playerCharacterRepository?`,
    `retrieval?` y `tokenCounter?`. Se actualizan los 3 sitios de construcción.
11. **N9.** `rawEstimatedInputTokens` sale de `ContextManifestDTO` y se expone en
    **dos** tipos internos: `CompiledContext.rawEstimatedInputTokens?` (retorno de
    `ContextCompiler.compile`) y `PreparedChatContext.rawEstimatedInputTokens?`
    (`chat-engine.service.ts:98-108`). `ChatEngine.prepareContext` lo reenvía en
    su return (`:257-265`); los use cases leen
    `prepared.rawEstimatedInputTokens ?? prepared.manifest.estimatedInputTokens`.
    **Esto es un cambio de contrato público:** se retira un campo opcional del
    manifiesto que viaja en `GET /context` y en el preview/SSE. Se documenta como
    cambio en `docs/13-api-contract.md` (etapa de docs) y en el CHANGELOG. El
    riesgo es bajo porque el campo se añadió en S139 sin promesa en el CHANGELOG
    y ningún cliente razonable lo lee; ver §Riesgos.
12. **Calibración S138.** No se tocan los ratios ni `context-policy.ts`. Se añade
    un eval `context-policy-tokenizer.eval.test.ts` que, con el tokenizer real
    `o200k` (o un `BoundTokenCounter` exacto inyectado en `selectMemoriesForPrompt`),
    fija sobre los fixtures 8k de S138 que `fast`/`balanced`/`deep` incluyen 10/21/32
    memorias (tokens 459/932/1405) dentro de los presupuestos 480/960/1440 y en
    orden estable.

**N6 no requiere acción**: se registra en Deferred como confirmado intencional.

#### Decisiones confirmadas por el usuario (2026-12-06)

Confirmadas al aprobar el RFC; priman sobre cualquier redacción genérica de
arriba:

1. **M2 → A (`content?: string`).**
2. **N7 → A (solo `ContextTokenEstimate.toolTokens`).** Los DTOs
   `PromptContextMetadataDTO`/`ContextManifestDTO` siguen con `toolTokens?`.
3. **N9 → A (interno).** El campo vive en `CompiledContext` y
   `PreparedChatContext`; sale de `ContextManifestDTO`.
4. **N8 → A (`GenerateSummaryDeps`).**
5. **N1 → A (métodos requeridos).** `tokenCalibration` sigue siendo una
   dependencia opcional en los use cases.
6. **S138 → A (mantener ratios + eval nuevo).** `fast`/`balanced`/`deep` no
   cambian; el eval con tokenizer real va en
   `context-policy-tokenizer.eval.test.ts` y reutiliza los fixtures 8k.
7. **N2 → A (requerir `chatEngine`).** Se elimina el fallback y el wiring
   duplicado.
8. **N4 → A (cachear `false` solo tras reintento exitoso).** Se mantiene `404`
   en la lista de rechazos.
9. **N3 → A (exponencial + binaria).** Equivalencia 0 diffs con el greedy actual,
   incluida la regla del mensaje único.
10. **M3 → A (quitar `sr-only`).** El test aserta el `aria-label` existente.
11. **Red tests de tipos.** N1/N2/N7/N8 se demuestran con `pnpm typecheck` en
    rojo (tests que usan la nueva API/fakes) y regresión de comportamiento; no se
    añaden guardas runtime extra. M3/M6/N3/N4/N9 llevan tests runtime rojos.
12. **N2 mantiene la firma del constructor.** Solo `chatEngine` pasa a requerido
    y se borra el fallback; las dependencias que ya no se leen (las que solo
    usaba el fallback) **no** se eliminan en este slice y quedan en Deferred para
    una limpieza posterior. La aridad 17/16 se conserva.

### Fuera de alcance

- **RAG sobre mensajes/lorebooks**, **reranking** y **memoria cross-conversation**.
- **Tokenizers open-weight por modelo** (vocabularios Llama/Mistral/Qwen/…).
- **Persistencia de calibración** (tabla/archivo) y **settings UI del tokenizer**.
- **Conteo exacto del compositor** (el frontend sigue en heurística calibrada).
- **Coste/precio por token** y **tokens multimodales**.
- **FTS5 / ANN / sqlite-vec**.
- **PM backlog** (no se toca `docs/10-slices/PM-backlog.md` en este slice salvo la
  nota final si aplica).
- **Version bump / tag / publish / release.** Root sigue en 1.59.0.

## Plan de eval

Obligatorio: el slice toca conteo, chunking y presupuesto, aunque no debe
**cambiar** el comportamiento. El plan fija equivalencia y no-regresión, no
mejora:

- **Ubicación:** `packages/backend/evals/` (`pnpm --filter @workspace/backend eval`);
  tests unitarios en `gpt-tokenizer-counter.test.ts` y
  `generate-summary.use-case.test.ts`. Todo offline y determinista.
- **Fixtures:**
  - Corpus golden existente de S139 + los valores harmony de M6.
  - Chat de referencia de S139 (system + 2 mensajes) y la tool de memory.
  - Corpus de chunking: mensajes de longitud variable (cortos, ~2k chars, CJK,
    emoji, código) con `BoundTokenCounter` exacto y legacy.
  - Fixtures 8k de S138 (`context-policy`) reutilizados con el tokenizer real.
- **Escenarios:**
  1. **Golden harmony.** `countText`/`countPrompt` de `gpt-oss-20b` coinciden con
     los golden M6 (corpus + chat + tool); determinismo entre dos ejecuciones.
  2. **Chunking equivalente.** Sobre el corpus, los límites de chunk de la
     implementación optimizada son **idénticos** a los de una **copia local** del
     greedy de referencia (contador exacto y legacy), para varios presupuestos;
     cada chunk de más de un mensaje respeta `budget` por el chequeo aditivo y por
     `countPrompt`, y se cubre el mensaje único que excede `budget` (que se
     incluye igual, como hoy).
  3. **Perf de chunking.** Para una transcripción grande (p. ej. 200 mensajes),
     el número de llamadas a `countPrompt` (con un contador falso **instrumentado**,
     no wall-clock) es O(n log n), acotado frente al n(n+1)/2 del greedy, sin
     cambiar los chunks.
  4. **Políticas con tokenizer real.** Con `o200k` inyectado, `fast`/`balanced`/
     `deep` en los fixtures 8k incluyen 10/21/32 memorias (tokens 459/932/1405)
     dentro de 480/960/1440 y con el orden estable de S136; `balanced` sigue
     paridad de presupuesto.
  5. **No-regresión S138/S139.** `pnpm --filter @workspace/backend eval` sigue en
     verde (122/122 hoy) tras los cambios de tipo/constructor.
- **Métricas:** golden exacto (100 %), igualdad de límites de chunk (0 diffs),
  tokens por política vs cap, orden estable, nº de llamadas a `countPrompt`.
- **Baseline:** comportamiento actual (greedy O(n²) + ratios S138). El umbral es
  **equivalencia exacta**: 0 diffs en chunking y en políticas; golden harmony
  100 %; evals existentes intactas.

## Criterios de aceptación

- [ ] M2: `CleanStreamOutput.content` es `content?: string`; el cast de
      `memory-proposal-extractor.ts:242` desaparece; `chat-engine.service.ts`
      sigue consumiendo sin crash los chunks solo-`usage`.
- [ ] M3: sin `sr-only` en `context-usage-badge.tsx`; el test aserta el
      `aria-label` existente (que empieza por «Estimated context»); la frase del
      tooltip «exact value depends on the model tokenizer» ya no se aserta en
      jsdom.
- [ ] M5: nombre/comentario del test de cl100k corregidos (usa
      `countChatCompletionTokens`).
- [ ] M6: `S140-HARMONY-1` con golden `countText`/`countPrompt` para
      `gpt-oss-20b` (o200k_harmony) en verde.
- [ ] N1: `TokenCalibrationPort.getLastUsage`/`recordUsage` requeridos; todos los
      fakes/tests los implementan; el compilador ya no usa `getLastUsage?.`
      (el puerto en sí sigue siendo opcional).
- [ ] N2: `chatEngine` requerido en send/continue/regenerate; borrado el fallback;
      los tests de early-return inyectan un stub y pasan; el container sigue
      siendo el único punto de ensamblado.
- [ ] N3: `splitIntoChunks` optimizado (exp+binaria) conserva la regla de mensaje
      único (`current.length === 0` incluye aunque exceda `budget`) y el coste
      aditivo (`estimateTextTokens` sin contador); un test compara contra una
      **copia local** del greedy de referencia (contador exacto y legacy, incluido
      el mensaje sobredimensionado) y otro mide el nº de llamadas a `countPrompt`
      (contador instrumentado, no wall-clock).
- [ ] N4: `includeUsageSupported` solo se marca `false` **tras un reintento sin
      `stream_options` exitoso**; un 404 en ambos intentos propaga
      `PROVIDER_CONNECTION_FAILED` y no invierte el flag; tests unitarios de los
      dos casos.
- [ ] N7: `ContextTokenEstimate.toolTokens` es `number` requerido;
      `estimateContextTokens` legacy emite `toolTokens: 0`;
      `context-compiler.service.ts:229` conserva `?? 0` (guarda `tokenEstimate`
      null); `get-prompt-context.use-case.ts:114` usa
      `counter ? tokenEstimate.toolTokens : manifest?.toolTokens`; el DTO
      `toolTokens?` y el `?? 0` del frontend no cambian.
- [ ] N8: `GenerateSummaryUseCase` recibe la cola opcional como objeto
      `GenerateSummaryDeps`; los 3 sitios de construcción actualizados y tests en
      verde.
- [ ] N9: `rawEstimatedInputTokens` fuera de `ContextManifestDTO` y presente en
      `CompiledContext` **y** en `PreparedChatContext`, con `prepareContext`
      reenviándolo; los 3 use cases leen
      `prepared.rawEstimatedInputTokens ?? prepared.manifest.estimatedInputTokens`;
      la calibración sigue convergiendo a `R` (no `√R`).
- [ ] Calibración S138: eval nuevo de políticas con tokenizer real fija
      fast/balanced/deep = 10/21/32 memorias (459/932/1405 tokens) dentro de
      480/960/1440; los ratios **no** cambian.
- [ ] `pnpm check`, tests backend/frontend, `pnpm build`, `pnpm audit --prod` y
      `pnpm --filter @workspace/backend eval` pasan.
- [ ] CHANGELOG bajo `[Unreleased]`, en inglés; sin bump de versión.

## Red tests

- **Comandos:**
  - `pnpm --filter @workspace/backend typecheck`
  - `pnpm --filter @workspace/backend test -- --reporter=dot`
  - `pnpm --filter @workspace/frontend exec vitest run --reporter=dot`
  - `pnpm --filter @workspace/backend eval`
  - Pins dirigidos: `pnpm --filter @workspace/backend exec vitest run gpt-tokenizer-counter token-usage-calibration-cache`
    y `pnpm --filter @workspace/backend exec vitest run --config vitest.eval.config.ts context-policy-tokenizer`.
- **Fallo esperado:** typecheck rojo en los cambios de tipo/constructor
  (M2, N1, N2, N7, N8, N9, N3); runtime rojo en M3, N3-EQ/PERF, N4-A, N7, N8 y
  N9. M5, M6, N1-runtime y S140-CAL son pins verdes desde el primer día.
- **Salida relevante (2026-12-06):**
  - **Typecheck:** 11 errores, todos previstos: M2 `TS2741`
    (`memory-proposal-extractor.test.ts:401`); N1 `TS2578`
    (`token-usage-calibration-cache.test.ts:97`); N2 `TS2578` en send/continue/
    regenerate; N7 `TS2578` (`context-compiler.service.test.ts:576`); N8
    `TS2459`/`TS2724`/`TS2578` en `generate-summary.use-case.test.ts` y `TS2345`
    en `context-policy.eval.test.ts:424`; N9 `TS2578`
    (`chat-engine.service.test.ts:541`); N3 `TS2459`
    (`splitIntoChunks` no exportado).
  - **Backend:** 7 archivos / **13 tests fallidos** / 1322 pasados. Fallos:
    N9 (chat-engine + send/continue/regenerate `S139-CAL-2`), N7 (legacy
    `toolTokens`), N3 (4: dos de equivalencia, mensaje único y perf; los cuatro
    fallan con `splitIntoChunks is not a function` porque aún no está exportado),
    N4-A (`secondCall.stream_options` es `undefined`) y N8 (3 tests existentes de
    generate-summary tratan el objeto de deps como `playerCharacterRepository`).
  - **Frontend:** 1 archivo / **1 test fallido** / 533 pasados: M3
    (`queryByText` encuentra el `sr-only`).
  - **Eval:** 122 pasados / **1 fallido**: N8 (`playerCharacterRepository.findById
    is not a function`); `context-policy-tokenizer` (S140-CAL) pasa con
    10/21/32 y 459/932/1405 dentro de 480/960/1440.
  - **Pins verdes:** `gpt-tokenizer-counter` + `token-usage-calibration-cache`
    15/15 (M5/M6/N1 runtime) y S140-CAL 1/1.
  - **Nota N3:** la exportación de `splitIntoChunks` es parte de la
    implementación; tras exportarlo, el test de perf debe seguir rojo contra el
    greedy actual (`sum ≈ 20.100 > 6.400`) antes de aplicar la búsqueda
    exponencial + binaria. No se considera rojo definitivo hasta comprobar ese
    paso.

## Decisiones

Pendiente: decisiones tomadas durante la implementación y sus justificaciones.
Si el RFC cambia, se explica aquí.

## Verificación

- Tests: pendiente.
- `pnpm check`: pendiente.
- `pnpm build`: pendiente.
- `pnpm audit --prod`: pendiente.
- Release dry-run: no aplica (sin cambios de lockfile/empaquetado).
- Prueba manual: pendiente (no esperada; cambios de UI son una eliminación).

## Review

- **Estado:** pendiente | PASS | PASS WITH NOTES | BLOCKED
- **Informe:** `docs/10-slices/S140-review.md`
- **Bloqueantes resueltos:** ...

## Deferred

- **N6** — `afterEach(cleanup)` global en `test-setup.ts`: confirmado como
  intencional en S139; sin acción.
- **M4** — peso CJK/Hangul = 2: ya documentado en S139 Decisiones; sin acción.
- **N2 — dependencias muertas del constructor.** Al borrar el fallback, varias
  dependencias de send/continue/regenerate (p. ej. `promptContextBuilder`,
  `providerRegistry`, `contextCompaction`) dejan de leerse pero se conservan para
  no cambiar la aridad 17/16 ni el test plan de tipos. Limpieza diferida a un
  slice posterior.
- **`tokenCalibration` sigue siendo una dependencia opcional** en
  send/continue/regenerate; N1 solo hace **requeridos sus métodos**, no obliga a
  inyectar el puerto. Un `TokenCalibrationPort` ausente sigue siendo legal (el
  compilador sin calibración no expone `lastUsage`).
- Cualquier nit nuevo que surja en el review y no bloquee se anotará aquí.

## Riesgos

| Riesgo | Prob. | Impacto | Mitigación |
| ------ | ----- | ------- | ---------- |
| N9 retira un campo opcional de la API pública (`rawEstimatedInputTokens`) | Media | Bajo | Añadido en S139 sin promesa en el CHANGELOG y documentado como interno; los clientes no lo usan; se documenta en `docs/13-api-contract.md` y CHANGELOG; el raw se reenvía vía `CompiledContext` → `PreparedChatContext` y los use cases siguen leyendo el denominador raw |
| N3 cambia los límites de chunk de forma sutil | Media | Alto | Test de equivalencia contra una copia local del greedy de referencia (0 diffs) para contador exacto y legacy, cubriendo el mensaje único sobredimensionado; invariante de presupuesto |
| N2 obliga a los tests que construían sin `ChatEngine` a inyectar un stub | Alta | Bajo | Stub trivial `ChatEngine` en las rutas de early-return; cambio mecánico (el conteo exacto de sitios se confirma en tests) |
| N1 obliga a actualizar fakes de `TokenCalibrationPort` | Alta | Bajo | Cambio mecánico; el fake de `gpt-tokenizer-counter.test.ts` y demás añaden dos stubs |
| La calibración converge a `√R` si se rompe el denominador raw al mover N9 | Media | Alto | El test `S139-CAL-3` (ciclo real) sigue en verde; los use cases pasan `prepared.rawEstimatedInputTokens ?? prepared.manifest.estimatedInputTokens` |
| El eval de políticas no reproduce los conteos exactos en otro entorno | Baja | Bajo | Se inyecta el `BoundTokenCounter` exacto en `selectMemoriesForPrompt`, no se depende del entorno |

## Commits

1. `tipo(scope): ...` (pendiente)
