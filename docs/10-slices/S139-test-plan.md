# S139 — Test plan (tokenizer real por proveedor)

**Estado:** Aprobado
**Rama:** `feat/S139-tokenizer` · **Base:** `master`
**Contrato de referencia:** `S139-progress.md` (RFC aprobado + «Decisiones confirmadas por el usuario (2026-11-28)») · formato de `S138-test-plan.md`

> Contratos cerrados (no reabrir): pin `gpt-tokenizer@4.1.2` backend-only; mapping explícito
> `provider+model → familia|null`; puerto síncrono `TokenCounterPort` + `TokenCalibrationPort`;
> clamp `[0.5,2.0]`, EWMA α=0.3, semilla 1.0, convergencia ≤±5 % tras 10 observaciones; pesos
> fallback CJK/Hangul=1, emoji=3, resto complejo=1; `toolTokens = max(0, input−system−messages)`;
> el uso observado **nunca** se suma al estimado del mismo prompt; `estimateContextTokens` legacy se
> conserva (paridad). Se materializan como aserciones abajo; no hay ambigüedad abierta.

## Contrato bajo test

- **Exacto OpenAI (local, offline, determinista):** `countText`/`countMessages`/`countPrompt` de las
  familias `o200k_base`/`o200k_harmony`/`cl100k_base`/`p50k_base`/`r50k_base` igualan conteos golden
  hardcodeados (verificados contra tiktoken oficial, no contra el código). `countPrompt` incluye
  overhead de chat + tools (vía `countChatCompletionTokens` donde exista).
- **Observado + calibración:** Ollama lee `prompt_eval_count`/`eval_count` (sin sumar
  `prompt_eval_cached_count`); OpenAI-compatible pide `stream_options.include_usage` best-effort con
  reintento sin el parámetro y caché de capacidad; el uso solo calibra (nunca se suma al prompt que lo
  produjo) y solo `send`/`continue`/`regenerate` escriben el ratio de chat.
- **Fallback consciente del script:** latino puro + puntuación tipográfica (`Common`) es bit-igual a
  `estimateTextTokens`; emoji se detecta **antes** que `Common`; CJK/emoji/árabe queda `>=` el exacto.
- **Paridad estructural S136/S137/S138:** contador legacy inyectado (`countPrompt` ignora tools →
  `toolTokens=0`) reproduce ranking/orden/motivos y `balanced` bit-igual (0 diffs); el default exacto
  cambia cifras y se mide solo en el eval S139.
- **Sin doble conteo / sin secretos / sin persistencia:** `usage`/`lastUsage` van separados del
  `estimatedInputTokens`; el preview no lleva `usage`; nada se persiste ni exporta.

## Matriz de tests (un test por criterio + negativos que protegen el contrato)

| ID | Comportamiento | Archivo (exacto) | Fixture / arreglo | Aserción | Red esperado (hoy) |
|----|----------------|-------------------|-------------------|----------|--------------------|
| S139-SH-1 | Fallback latino bit-igual | extender `packages/frontend/src/lib/token-estimate.test.ts` | `"Hola mundo"`, `"a".repeat(300)`, `"«¡¿—…»"` (puntuación tipográfica/`Common`) | `estimateScriptAwareTokens(x) === estimateTextTokens(x)` | `estimateScriptAwareTokens` no existe → import red |
| S139-SH-2 | Emoji antes que `Common` | extender `packages/frontend/src/lib/token-estimate.test.ts` | `"hola 🙂"` (emoji `Script=Common`), `"😀😀"` | emoji cuenta 3 por code point (surrogate=1), no cae en `simple`; latino contiguo usa `ceil(len*11/30)` | idem (función ausente) |
| S139-SH-3 | `estimateContextTokens` legacy intacto | `packages/frontend/src/lib/token-estimate.test.ts` (ya existe) | casos actuales 300 chars/4000 ventana | aserciones literales existentes no cambian | verde hoy (no-regresión) |
| S139-SH-4 | CJK conservador frente a cl100k | `packages/frontend/src/lib/token-estimate.test.ts` (o el nuevo test shared) | `"龙在森林里飞翔。"` (8 code points: 7 Han + `。`, que es `Common`): golden cl100k = 14; con 1/char el fallback daría 8 (7 Han + 1 Common) | `estimateScriptAwareTokens(text) >= exacto cl100k`; con 1/char falla (8 < 14); con 1,5 daría 12 y con 2 da 15, así que el peso CJK/Hangul sube a 2 antes de cerrar; emoji/g4o ya cumple | función ausente → import red; con 1/char el caso queda rojo a propósito |
| S139-MAP-1 | Mapping familia↔modelo | crear `packages/backend/src/infrastructure/adapters/secondary/tokenizer/model-encoding.test.ts` | `gpt-4o`/`gpt-4.1-mini`/`gpt-5`/`chatgpt-4o-latest`/`o1`/`o3`/`o4` → `o200k_base`; `gpt-oss-20b` → `o200k_harmony`; `gpt-4`/`gpt-3.5-turbo` → `cl100k_base`; `text-davinci-003` → `p50k_base`; `text-ada-001`/`text-davinci-001` → `r50k_base`; `llama3`/`qwen2.5`/`mistral` → `null` | `resolveFamily(provider, model)` exacto; prefijos más específicos ganan (`gpt-4o` antes que `gpt-4`) | módulo `model-encoding.ts` no existe → import red |
| S139-EXACT-1 | Golden `countText`/`countMessages`/`countPrompt` | crear `packages/backend/src/infrastructure/adapters/secondary/tokenizer/gpt-tokenizer-counter.test.ts` | corpus golden de `evals/fixtures/tokenizer.ts`; `gpt-4o` y `gpt-3.5-turbo` | `gpt-4o`: `countText` literales y `countPrompt` con la tool real = 292 vs 31 sin tools (golden); `gpt-3.5-turbo` no expone `countChatCompletionTokens` → fallback `encodeChat` + tools > sin tools y determinista; `countMessage` aditivo con fake; 2 llamadas deep-equal | módulo counter no existe → import red |
| S139-CAL-1 | EWMA + clamp + clave | crear `packages/backend/src/infrastructure/adapters/secondary/tokenizer/token-usage-calibration-cache.test.ts` | reloj falso inyectado; 10 obs de ratio 1.6; 1 obs de ratio 10 | `getRatio` converge a 1.6 ±5 % tras 10; clamp `[0.5,2.0]` (ratio 10 → 2.0); 1 obs no salta (seed 1.0, α=0.3); `buildTokenCalibrationKey` = `conv:provider:instance:model`; clave distinta → ratio `null` | módulo cache no existe → import red |
| S139-CAL-2 | Solo send/continue/regenerate graban | extender `send-message.use-case.test.ts`, `continue-conversation.use-case.test.ts`, `regenerate-reply.use-case.test.ts` | adapter fake emite `usage` | `TokenCalibrationPort.record` llamado en los tres flujos de chat; el resumen y el título no lo llaman | `usage`/`record` aún no existen en los use cases |
| S139-PROV-1 | Ollama lee uso del chunk final | extender `packages/backend/src/infrastructure/adapters/secondary/providers/ollama.adapter.test.ts` | NDJSON final `{done:true, prompt_eval_count:120, eval_count:80, prompt_eval_cached_count:30}` | último chunk emite `usage:{promptTokens:120, completionTokens:80}` y **no** incluye `cached`; `prompt_eval_count`/`eval_count` ausentes → no `usage`, no crash | `StreamChunk.usage` no existe; adaptador descarta el campo |
| S139-PROV-2 | OpenAI pide include_usage + reintento | extender `packages/backend/src/infrastructure/adapters/secondary/providers/openai-compatible.adapter.test.ts` | `createMock` captura args; 1er intento rechaza 400, 2º sin `stream_options` | `stream_options:{include_usage:true}` presente; rechazo → reintento sin él y caché de capacidad (2ª llamada sin `stream_options`); chunk final solo `usage` (sin `choices`) no se descarta y emite `usage` | adaptador no envía `stream_options` ni parsea `usage` |
| S139-WRAP-1 | Wrapper propaga chunk solo-usage | extender `packages/backend/src/lib/memory-proposal-extractor.test.ts` y `packages/backend/src/lib/propagate-tool-calls.test.ts` | chunk `{usage:{...}}` sin `content` | `createCleanStream`/`propagateToolCalls` reemiten el chunk `usage` sin contenido visible | wrappers solo emiten `{content}` |
| S139-CTX-1 | `estimateContextWithCounter` | crear `packages/backend/src/application/services/estimate-context-with-counter.test.ts` | `BoundTokenCounter` falso (`countPrompt`/`countText`/`countMessages` conocidos) + tool | `inputTokens=countPrompt(...,tools)`; `toolTokens=max(0,input−system−messages)`; `totalTokens=input+max(0,outputReserve)`; `contextPercent=round(total/window*100)`; contador legacy (ignora tools) → `toolTokens=0` y `inputTokens===estimateContextTokens(...).inputTokens` | función no existe → import red |
| S139-COMP-1 | Disparo con cifra exacta + overflow=0 | extender `packages/backend/src/application/services/context-compaction.service.test.ts` | fixture donde exacto `countPrompt` ≥ umbral pero heurística < umbral | `needsCompaction` usa el contador ligado (dispara donde la heurística no); tras `compact`, suma secciones ≤ ventana (overflow=0); bucle de selección usa `countMessage` | servicio no recibe contador → test falla al inyectar |
| S139-COMP-2 | Paridad legacy de compactación | extender `context-compaction.service.test.ts` | contador legacy inyectado | mismos `maxTokens`/`upToMessageId`/ids que hoy (casos 39/40, 573 floor) | se mantiene si el legacy se inyecta correctamente |
| S139-SUM-1 | Chunking con contador, `tools:undefined` | extender `packages/backend/src/application/use-cases/summary/generate-summary.use-case.test.ts` | 6 msgs de 2000 chars; capturar `countPrompt` fake | `splitIntoChunks` usa `countText`/`countPrompt` inyectado con `tools:undefined`; número de chunks coherente con conteo exacto; legacy → mismo chunking que hoy | use case no inyecta contador |
| S139-MEM-1 | `selectMemoriesForPrompt` acepta `countText` | extender `packages/backend/src/application/services/memory-retrieval.service.test.ts` | fixtures S136 (`memoryRetrievalFixtures`) | sin `countText` → bit-igual a hoy (legacy); con `countText` inyectado → presupuesto respetado con el conteo nuevo, **orden/motivos S136 intactos** (recall ≥0.8, irrelevantes ≤0.2) | firma `countText` ausente → red |
| S139-LB-1 | Lorebook respeta `countText` inyectado | extender `packages/backend/src/application/services/lorebook-activation.service.test.ts` | `activateLorebookEntries` con/sin `countText` | sin `countText` → default heurística (igual a hoy); con `countText` → recorte por el conteo nuevo; orden de inyección S136 intacto | `countText` no existe en la firma |
| S139-META-1 | Manifiesto/preview exponen tokenizer+toolTokens | extender `packages/backend/src/application/services/context-compiler.service.test.ts` | `ContextCompileInput` con tool real | `manifest.tokenizer` (family/source/calibrationFactor), `manifest.toolTokens>0` con tools; preview (`get-prompt-context`) **no** lleva `usage`; sin tool → `toolTokens=0`; `lastUsage` solo presente si hay respuesta previa; DTO sin secretos | campos `tokenizer`/`toolTokens` ausentes en tipos |
| S139-META-2 | SSE done gana `usage` | extender `packages/backend/src/application/services/chat-engine.service.test.ts` | adapter fake con `usage` en último chunk | `StreamDoneEvent.done` lleva `usage:{promptTokens,completionTokens,source,at}`; `estimatedInputTokens` del mismo prompt **no** lo incluye (sin doble conteo) | `StreamDoneEvent.usage` no existe |
| S139-UI-1 | Breakdown «Herramientas y formato» + procedencia | crear `packages/frontend/src/components/conversation/context-token-breakdown.test.tsx` | metadata con `toolTokens`/`tokenizer` | fila «Herramientas y formato» = `toolTokens`; filas suman `inputTokens`; etiqueta de procedencia (exact/calibrated/estimated) i18n en/es; `tabular-nums` | componente no renderiza los campos nuevos |
| S139-UI-2 | Borrador calibrado + badge | extender `context-usage-badge.test.tsx` y `use-context-usage` | `metadata.tokenizer={source:"calibrated", calibrationFactor:1.6}` | draft usa `estimateScriptAwareTokens(draft)+4` × factor; badge usa `metadata.tokenizer` y mantiene tooltip «estimado» | `use-context-usage` no aplica factor |
| S139-EVAL-1 | Eval tokenizer | crear `packages/backend/evals/tokenizer.eval.test.ts` + `packages/backend/evals/fixtures/tokenizer.ts` | corpus golden (en/es/CJK/emoji/árabe/código) + mapping + calibración N=10 + ventana 4000 con muchas memorias | golden 100 %; fallback latino bit-igual; multilingüe `>=` exacto; overflow=0; determinismo (2 ejecuciones igual); paridad legacy 0 diffs; perf informativo (<50 ms, sin aserción de CI) | archivo de eval no existe |

## Fixtures a crear/reutilizar (no duplicar)

- **Reutilizar:** factories `Conversation.create`/`Message.create`/`Summary.reconstruct`/`Memory.reconstruct`/
  `CharacterVersion.create` (`packages/backend/src/domain/entities/*.entity.ts`); `silentLogger` +
  `makeFetchMock` de `ollama.adapter.test.ts`; `createMock`/`vi.mock("openai")` de
  `openai-compatible.adapter.test.ts`; `memoryRetrievalFixtures` (`evals/fixtures/memory-retrieval.ts`)
  y `memoryVectorRetrievalFixtures` (`evals/fixtures/memory-vector-retrieval.ts`) para S136/S137;
  patrón de parity de `get-prompt-context.parity.test.ts`/`context-assembly.eval.test.ts`.
- **Crear `packages/backend/evals/fixtures/tokenizer.ts`:** `GOLDEN_CORPUS` — array de
  `{ text, family, countText, countMessages }` con conteos **literales hardcodeados** (verificados una
  vez contra tiktoken oficial, no calculados por el counter); `MULTILINGUAL_SAMPLES` (CJK/emoji/árabe);
  `MODEL_MAPPING_CASES`; `buildProposeMemoryChangesTool()` real importado de aplicación.
  Conteos ya verificados con `gpt-tokenizer@4.1.2` (no volver a calcularlos en el test):

  | Texto | gpt-4o (o200k) | gpt-3.5-turbo (cl100k) |
  | --- | ---: | ---: |
  | `"Hola mundo"` | 2 | 2 |
  | `"a".repeat(300)` | 38 | 38 |
  | `"«¡¿—…»"` | 6 | 6 |
  | `"El dragón escupe fuego."` | 7 | 8 |
  | `"龙在森林里飞翔。"` | 7 | **14** |
  | `"ドラゴンが森を飛ぶ。"` | 9 | **14** |
  | `"용이 숲을 난다."` | 8 | 9 |
  | `"التنين يطير في الغابة."` | 9 | 14 |
  | `"hola 🙂"` | 2 | 3 |
  | `"😀😀"` | 2 | 4 |
  | `"const x = 42"` | 5 | 5 |

  Chat de referencia (`system` “You are a helpful assistant.”, `user` “Hola, ¿cómo estás?”,
  `assistant` “Bien, gracias.”): `encodeChat` gpt-4o = **31**, gpt-3.5-turbo = **36**.
  Con `buildProposeMemoryChangesTool()` real: `countChatCompletionTokens` gpt-4o = **292** con tools,
  **31** sin tools (gpt-3.5 no expone el helper: usar `encodeChat` + tools). La fila CJK de cl100k
  (14 vs 9 con 1/char) es el caso que obliga a subir el peso del fallback.
- **Crear `FakeBoundTokenCounter`** (`{ info, countText, countMessages, countMessage, countPrompt }`)
  determinista para aislar compactación/resumen/lorebook/memoria de `gpt-tokenizer` (evita BPE en
  asserts de consumo).
- **Crear `FakeTokenCalibrationPort`** (espía `record`/`getRatio`) + **reloj falso** inyectable en
  `TokenUsageCalibrationCache` (determinismo de `at`/EWMA).
- **Fake Ollama/OpenAI:** reutilizar `makeFetchMock` y `createMock` existentes; añadir chunk final con
  `prompt_eval_count`/`usage` (sin `choices`).

## Comandos

```sh
pnpm --filter @workspace/backend test            # unit: counter, mapping, calibration, estimate-context, compaction, summary, lorebook, memory, adapters, use cases
pnpm --filter @workspace/frontend exec vitest run   # UI: token-estimate, context-token-breakdown, context-usage-badge, context-manifest-view
pnpm --filter @workspace/backend eval            # evals: tokenizer (golden, mapping, calibración, multilingüe, overflow=0, determinismo, paridad, perf)
pnpm --filter @workspace/backend typecheck
pnpm --filter @workspace/frontend typecheck
pnpm --filter @workspace/shared typecheck
pnpm check:arch                                  # shared/lib puro (sin gpt-tokenizer), 500 líneas, aislamiento features
pnpm check                                       # gate CI
pnpm build
```

Filtrado rápido por grupo (Vitest path): `pnpm --filter @workspace/backend exec vitest run tokenizer` y
`pnpm --filter @workspace/backend exec vitest run context-compaction`; en frontend,
`pnpm --filter @workspace/frontend exec vitest run token-estimate`.

## No se prueba (intencionalmente)

- **Red real / Ollama real:** todo offline, fixtures con `fetch`/SDK mockeados.
- **Migración / export / import:** no hay (estado en memoria; `EXPORT_SCHEMA_VERSION` sigue en 1).
- **Coste/precio por token, tokens multimodales/embeddings, RAG:** fuera de alcance del RFC.
- **Tokenizers open-weight** (Llama/Mistral/Qwen) y `POST /api/tokenize` de Ollama: descartados.
- **Borrador del compositor exacto:** el frontend sigue en heurística; solo se aserta el factor.
- **UI via Playwright/screenshot:** solo tests de componente (jsdom) para las etiquetas nuevas.
- **Catálogo completo de `model-encoding`:** solo los prefijos/alias citados en el RFC, no toda la tabla
  de `gpt-tokenizer`.

## Riesgos del test (el autor NO debe caer en ellos)

1. **Tautología de golden:** no calcular los conteos golden llamando a `countText` (sería verificar el
   código consigo mismo). Hardcodear literales verificados contra tiktoken oficial. **Pin `gpt-tokenizer@4.1.2`:** un bump silencioso invalida los golden; regenerarlos solo deliberadamente.
2. **Doble conteo:** asertar que `usage`/`lastUsage` van en campos separados de `estimatedInputTokens`/
   `estimatedTotalTokens` y que el `estimatedInputTokens` del mismo prompt no cambia tras un `record`.
3. **Paridad S136/S137/S138:** reutilizar los fixtures existentes **sin tocar umbrales ni motivos**;
   inyectar el contador legacy y exigir orden/ids iguales (no reimplementar el selector en el assert).
4. **`toolTokens`:** asertar `inputTokens − systemTokens − messageTokens` con un contador fake cuyos tres
   conteos son conocidos; no derivar `toolTokens` de `gpt-tokenizer` en tests de consumo (se prueba su
   exactitud en el golden aparte).
5. **Perf en CI:** la latencia de conteo es **informativa** (log/console), nunca `expect(...).toBeLessThan(50)`
   como gate; usar umbral generoso o `console.info` para no crear flakiness.
6. **Relojes/sleeps:** sin `setTimeout`/`await sleep`; EWMA y `at` se determinan con reloj inyectado.
7. **Chunk final solo-usage:** el parser no debe asumir `choices[0]`; el chunk de usage puede venir sin
   `delta`/`content`. Asertarlo explícitamente en adaptadores y wrappers.
8. **`stream_options` best-effort:** verificar el reintento **y** la caché de capacidad (2ª llamada no
   reintenta), no solo el envío del parámetro.

## Red tests handoff

- **Comando único (orquestador):** `pnpm --filter @workspace/backend test && pnpm --filter @workspace/frontend exec vitest run && pnpm --filter @workspace/backend eval`
- **Fallo esperado hoy:** errores de compilación/import en los archivos nuevos
  (`model-encoding`, `gpt-tokenizer-counter`, `token-usage-calibration-cache`,
  `estimate-context-with-counter`, `evals/tokenizer.eval.test.ts`) y errores de tipo en los extendidos
  (`StreamChunk.usage`, `PromptContextMetadataDTO/ContextManifestDTO.tokenizer|toolTokens|lastUsage`,
  `StreamDoneEvent.usage`, `estimateScriptAwareTokens`, `selectMemoriesForPrompt(countText)`,
  `activateLorebookEntries(countText)`). Los tests S139-SH-3 y S139-COMP-2 (no-regresión) deben quedar
  verdes desde el primer día; el resto rojo hasta que `slice-implementer` cierre el contrato.
