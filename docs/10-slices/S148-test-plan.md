# S148 — Test plan (RAG de mensajes, fase 1)

**Estado:** Aprobado
**Rama:** `feat/S148-message-rag`
**Contrato:** `docs/10-slices/S148-progress.md` (Aprobado)
**Fecha:** 2026-12-20

> Matriz mínima: un test por criterio de aceptación + negativos clave.
> Determinista, sin red ni sleeps reales. `shared/` no tiene runner → los tests
> del módulo puro (`message-rag.ts`) viven en backend (como `context-policy`/`embedding-guardrails`).
> El `slice-test-author` lo implementa en Flash; el `slice-reviewer` lo contrasta en V4 Pro.

## Resumen del contrato

S148 añade recuperación semántica **opt-in y local-first** sobre mensajes que ya
no están verbatim en el prompt (historia resumida/recortada), reutilizando el
pipeline S137/S142/S146. Invariantes **bit-iguales** (deben quedar sin diff):
selector léxico S136/S137, `SEMANTIC_WEIGHT`/`SEMANTIC_THRESHOLD`,
`resolveMemoryBudget`, `resolveContextBudget`/`resolveEffectiveCompaction`
(S138/S144), tokenizer S139, **scheduler de memoria** y sus tests S142/S143, y
el manifiesto del send cuando RAG off / sin vectores / proveedor falla / query
corta. Decisiones confirmadas: toggle propio `embeddings_message_rag_enabled`
(default off), efectivo = `embeddings.enabled && flag`; chunking determinista
(sin overlap, split ~256 tokens, mín 16 tokens / 32 chars, cap 8); `text_hash`
versionado (`MESSAGE_RAG_VERSION=1`); `replaceForMessage` transaccional;
deadline ~1s; umbral 0.55; top-K 500 por score desc; 1 chunk/mensaje; tope
remoto **en mensajes** (default 200); presupuesto propio `{0.10, 256, 2048}`;
sección `recalled` tras `summary` antes de `proposals`; scheduler paralelo
`MessageRagReindexService` (estado `message_rag_reindex_state`).

## Matriz por área

`R`=runtime-red, `G`=ya verde (pin/regresión), `T`=type-red.

| # | Área | Caso | Rojo | Aserción clave | Archivo |
| - | ---- | ---- | ---- | -------------- | ------- |
| SH1 | Shared puro | Constantes exactas: `MESSAGE_RAG_BUDGET {ratio:.10,min:256,max:2048,fallback:512}`, `MESSAGE_RAG_THRESHOLD=0.55`, `MESSAGE_RAG_REMOTE_LIMIT {1,10000,200}`, `MESSAGE_RAG_VERSION=1`, `MESSAGE_RAG_CANDIDATE_CAP=500`; `clampMessageRagRemoteLimit` (0→1, 999999→10000, -5→1, en-rango idéntico) | T/R | valores literales; clamp devuelve límite | nuevo: `src/application/services/embedding/message-rag.test.ts` (importa `@workspace/shared/lib/message-rag`) |
| SH2 | Shared chunker | ≤256 tokens + ≥32 chars limpios → 1 chunk `{start:0,end:length}`; `<32` chars → 0 chunks; OOC `//x//` quitado, offsets sobre limpio; split >256 en párrafo/salto; residuo <16 tokens descartado; cap 8 (9º+ descartado); sin overlap (`end==start` contiguo); determinismo (2 runs `toEqual`); **sin** `node:crypto` (assert estático: el texto fuente no contiene `node:crypto`) | T/R | shape de chunks; contigüidad; `estimateTextTokens`+`parseOoc` compartidos | `message-rag.test.ts` |
| MIG1 | Migración 0025 | journal `idx 25` + `0025_message_embeddings.sql` + `meta/0025_snapshot.json`; `PRAGMA table_info` = 12 columnas (vector BLOB, text_hash, offsets); PK `(message_id, chunk_index)`; FK cascade a `messages` y `conversations`; índice `message_embeddings_conversation_target_idx (conversation_id, provider, model, dimension)` | R | schema real en SQLite temporal + `runMigrations`; `sqlite_master` índice | nuevo: `src/infrastructure/database/migrations/migration-0025.test.ts` (espejo `migration-0024.test.ts`) |
| MIG2 | Migración aditiva | `memory_embeddings` intacta (columnas/índices idénticos a 0022); `EXPORT_SCHEMA_VERSION` sigue 1 (sin columna nueva de export); sin rebuild | R/G | `table_info(memory_embeddings)` sin cambios; no se toca `0022_memory_embeddings.sql` | `migration-0025.test.ts` |
| REP1 | Repo Drizzle | `replaceForMessage` = delete+insert transaccional; mensaje que encoge 3→1 chunk deja **exactamente 1** fila | R | nº filas tras shrink = 1; sin filas huérfanas | nuevo: `src/infrastructure/adapters/secondary/drizzle/repositories/drizzle-message-embedding.repository.test.ts` |
| REP2 | Repo Drizzle | `findByMessageIds`, `findChunksForConversation` (scoped provider/model/dimension), `listMissingMessagesForConversation` (in-scope `length(content)≥32` menos indexed) | R | sets exactos; scope por target; sin N+1 | `drizzle-message-embedding.repository.test.ts` |
| REP3 | Repo contadores | `countStatus`/`countStatusGlobal` en **una** consulta; fila stale con target válido cuenta `indexed` (hash no entra); `missingMessages = in-scope − indexed`; `dimension:null` = todas missing; 0 mensajes → `{0,0}` | R | `{indexed,missing}` exactos; paridad §9 | `drizzle-message-embedding.repository.test.ts` |
| REP4 | Repo + FK | `deleteByMessageIds`; borrar mensaje/conversación → cascade elimina filas | R | filas ausentes tras delete | `drizzle-message-embedding.repository.test.ts` |
| REP5 | Query perf | agregado en una consulta, sin N+1, índice `(conversation_id, provider, model, dimension)` usado | R | `EXPLAIN QUERY PLAN` menciona el índice; 1 `prepare`/llamada | nuevo: `drizzle-message-embedding.query-performance.test.ts` (espejo `query-performance.test.ts`) |
| REP6 | MessageRepository | `findByIds(ids)` bulk: devuelve solo existentes (omite borradas), orden conservado, **una** llamada (no N+1) | R | `toHaveBeenCalledTimes(1)`; ids devueltos | extender: `drizzle-message.repository.test.ts` (o mock tipado en use cases) |
| SVC1 | Servicio RAG | indexa `displayContent` + `parseOoc`; `<32` chars limpios → 0 chunks y **resuelto** (no failed); hash `sha256(MESSAGE_RAG_VERSION+'\n'+chunkText)`; proveedor falla → sin vector, **no lanza** | R | `embed` llamado con texto limpio; hash versionado; fallo → `null`/resuelto | nuevo: `src/application/services/embedding/message-rag.service.test.ts` |
| SVC2 | Race escritura | relectura condicional `findByIds` bulk: `text_hash` cambió o mensaje borrado → descartar (sin `replaceForMessage`) | R | `replaceForMessage` no llamado; espejo S142 `memory-embedding.service` | `message-rag.service.test.ts` |
| SVC3 | Reemplazo | `replaceForMessage` reemplaza el set completo al encoger (dentro del flujo condicional) | R | delete+insert en transacción; set resultante = chunks nuevos | `message-rag.service.test.ts` |
| SVC4 | Config | dimensión del target propagada a las filas; `provider`/`model` grabados | R | fila con `dimension` del config | `message-rag.service.test.ts` |
| EAG1 | Eager | send/continue/regenerate/edit/cycle-alternative: fire-and-forget, **nunca** bloquea save/send (el send resuelve antes que el embed) | R | `schedule`/embed no `await`-eado en el camino; save/send primero | extender: `send-message`/`continue-conversation`/`regenerate-reply`/`edit-message`/`cycle-alternative` `.use-case.test.ts` |
| EAG2 | Cascade | delete/rewind (`deleteAfterPosition`) borran chunks por cascade; sin eager embed | R | `deleteByMessageIds`/FK; embed no llamado | extender: `delete-message`/`rewind-conversation` `.use-case.test.ts` |
| EAG3 | Branch/import | IDs nuevos → **sin** chunks eager; lazy/backfill los cubre después | R | embed no llamado en branch/import | extender: `branch-conversation`/`import-character` `.use-case.test.ts` |
| EAG4 | Lazy backfill | cero chunks válidos → backfill fire-and-forget (bounded) y send sigue sin sección ese turno; sin eager si solo hay pendientes | R | backfill programado, no esperado; send resuelve | `send-message.use-case.test.ts` + `message-rag.service.test.ts` |
| SCH1 | Scheduler | single-flight (2 `schedule()` = 1 run + rerun); `setImmediate` defer (PUT `pending` visible antes de `running`); `finally` limpia `activeRun`; coalesce/cancel entre lotes; resume `pending`/`running` | R | `execute` no concurrente; estado por fase; `whenIdle()` resuelve | nuevo: `src/application/services/embedding/message-rag-reindex.service.test.ts` (espejo S143) |
| SCH2 | Estado | `message_rag_reindex_state` serializa `limitReached` **solo si true**; parser tolerante (ausente→false, corrupto→idle, no-booleano→idle); resume escribe `interrupted` y lo limpia | R | `JSON.parse(serialize)` shape exacto; round-trip | nuevo: `src/application/services/embedding/message-rag-reindex-state.test.ts` |
| SCH3 | Tope exacto | remoto: `processed = indexed+failed`; truncado `processed ≥ limit` con último lote a `limit−processed`; frontera exacta → `limitReached:false`; local **sin** tope; unidades = **mensajes** | R | `indexed+failed ≤ limit`; `limitReached` true/false exacto | `message-rag-reindex.service.test.ts` |
| SCH4 | Pin memoria | `MemoryEmbeddingReindexService` y sus tests bit-iguales | G | sin diff (no tocar) | `memory-embedding-reindex.service.test.ts` + eval S142 |
| CFG1 | Configure | lee/escribe claves `embeddings_message_rag_enabled`/`embeddings_message_rag_remote_limit`; efectivo = `embeddings.enabled && flag`; PUT solo `messageRag.*` **no** toca target/dimension/estado ni `countStatusGlobal`; sin cambio → sin reindex/409 | R | `setMany` recibe solo claves nuevas; callback `not.toHaveBeenCalled()` | extender: `configure-embedding.use-case.test.ts` |
| CFG2 | Get + Zod | GET default off `{enabled:false,status:{0,0},reindex idle,remoteMessageLimit persistido/default}`; embeddings off → `enabled:false`; Zod bounds (`remoteMessageLimit 0/10001/float` → 400 `VALIDATION_ERROR`); lectura tolerante clamp | T/R | DTO shape; 400 exacto; clamps | extender: `get-embedding-config.use-case.test.ts` + `settings-embedding.routes.test.ts` |
| CFG3 | Matriz 409 | §5 casos 1–10: memoria 409 primero (S146 intacto); `REMOTE_MESSAGE_RAG_CONFIRMATION_REQUIRED` con `details.pendingMessages` (agregado `dimension:null`, cota superior); activar RAG con target remoto pendiente → 409 mensajes; activar sin target → flag persistido, sin backfill/409; limpiar target → ambos `idle`+cancel; desactivar → cancela job, conserva chunks | R | orden memoria→mensajes; `pendingMessages`; estados `idle` | extender: `configure-embedding.use-case.test.ts` |
| CFG4 | Ruta + errores | `POST /api/settings/embeddings/message-rag/reindex` → `runNow()` → `ReindexMessageRagResultDTO`; error-handler `{error:{code,message,details:{pendingMessages}}}`; DTO aditivo sin secretos | R | body exacto; `details.pendingMessages` | extender: `settings-embedding.routes.test.ts` + `middlewares/error-handler.test.ts` |
| RET1 | Señal/query | señal = pendiente de usuario o último usuario (paridad S136 regenerate/continue); query `<8` chars → skip embed, sin sección | R | embed no llamado en query corta; señal correcta | extender: `conversation-context-loader.service.test.ts` (nuevo describe) |
| RET2 | Deadline | `Promise.race` ~1000ms; resultado tardío ignorado, sin sección (fake deferred/timeout inyectado, **sin** espera real) | R | sección ausente; `embedQuery` no se toca | `conversation-context-loader.service.test.ts` |
| RET3 | Candidatos/scoring | candidatos = persistidos fuera de `messagesAfterSummary+pending+excludeMessageId` (pre-compactación); summary-dup léxico → `duplicate`; umbral 0.55; top-K 500 por score desc; 1 chunk/mensaje; orden score desc / `message_id` asc; stale (hash/target) → `stale` | R | sets de exclusión; razones; orden estable | `conversation-context-loader.service.test.ts` + nuevo `message-rag-retrieval.test.ts` (si se extrae) |
| RET4 | Presupuesto | sección recortada a `MESSAGE_RAG_BUDGET`, medido `max(countText en, countText es)`; `tokens ≤ budget`; `included`/`reason` DTO exactos (`semantic|budget|duplicate|below-threshold|stale`) | R | `tokens ≤ budget`; `included` flags | `conversation-context-loader.service.test.ts` |
| PCT1 | Prompt/compaction | sección `recalled` tras `summary` antes de `proposals`; `PromptContextBuildParams.recalledExcerpts` aditivo; `ContextCompactionService`/`ContextCompiler`/`GetPromptContextUseCase` la incluyen; send y preview comparten selección | T/R | orden de `draft`s; `baseTokens`/manifiesto la cuentan; mismo `recalledExcerpts` en ambos caminos | extender: `context-compaction.service.test.ts` + `context-compiler.service.test.ts` + `get-prompt-context.use-case.test.ts` + `chat-engine.service.test.ts` |
| PCT2 | No-overflow | recorte de fragmentos por score **ascendente**; re-ejecución de compactación **sin** fragmentos antes de `CONTEXT_TOO_LARGE`; compactación devuelve fragmentos **efectivos**; overflow = 0 | R | fragmentos eliminados primero (nunca mensajes); fallback alcanzable | `context-compaction.service.test.ts` |
| PCT3 | Fallback paridad | generate-summary sin fragmentos; RAG off / sin vectores / proveedor falla / query corta → prompt, selección de memoria y manifiesto **bit-iguales**; `messageRag` y `recalled` omitidos | R/G | `toEqual(baseline)` (baseline en constantes, no llamando a la función bajo test) | `get-prompt-context.parity.test.ts` + `generate-summary.use-case.test.ts` |
| FE1 | UI provider | toggle "RAG de mensajes", input tope, estado reindex + `limitReached`, botón Reindexar, aviso `targetLocality==="remote"`; `embedding-settings.tsx` **<500 líneas** | T/R | labels accesibles; aviso; extracción en subcomponentes | nuevos: `components/provider/message-rag-settings.test.tsx`, `message-rag-reindex-status.test.tsx`, `message-rag-confirm-dialog.test.tsx`, `use-message-rag-polling.test.ts`; extender `embedding-settings.test.tsx` |
| FE2 | UI manifest | `context-manifest-view` renderiza `messageRag` (selección/razón/score/presupuesto/staleness) | R | fragmentos con razón `duplicate`/`stale`/`budget` visibles | extender: `components/conversation/context-manifest-view.test.tsx` |
| FE3 | UI Historia | tarjeta de solo lectura en Historia (efectivo, target, contadores, `limitReached`, hint); **sin** mutación; `settings-panel.tsx` **<500 líneas** | R | `getByText` estado; sin controles de edición | extender: `components/conversation/settings-panel.test.tsx` |
| FE4 | i18n + API | en/es tuteo (smoke render ambos); `aria-live="polite"`, diálogo `role="dialog"`/`aria-labelledby`, `tabular-nums`; `lib/api/embeddings` propaga `details.pendingMessages` | R | `queryByText("providers.…")` ausente; `getByRole("dialog")`; `err.details.pendingMessages` | extender: `lib/api/embeddings.test.ts` + i18n smoke |
| PRV1 | Privacidad sentinel | logs/estado/DTO/selección **nunca** contienen texto de mensaje/chunk, vector ni API key; logs solo `provider`/`model`/counts/`errorClass`/`code`/`kind`/`httpStatus`/`attempt`; `PromptContextDTO.systemPrompt` sigue siendo el único lugar con texto | R | `not.toContain(sentinel)` sobre `JSON.stringify(dto)` y args de logger | `message-rag.service.test.ts` + `message-rag-reindex.service.test.ts` + `get-embedding-config.use-case.test.ts` |
| EVL1–11 | Eval | fixtures deterministas largos con detalle distintivo fuera de ventana **y ausente del resumen** + ruido/paráfrasis/sinónimos; escenarios RFC 1–11 (recall, irrelevantes, presupuesto, dedup/exclusión, fallback 0-diffs, target change/backfill, ciclo de vida, privacidad, matriz toggle/proveedor, no-regresión, cap candidatos + overflow) | R | recall ≥0.8 / irrelevantes ≤0.2 / `tokens≤budget` / overflow 0 / fallback 0 diffs / determinismo 2 runs / orden score desc | nuevo: `evals/message-rag.eval.test.ts` + `evals/fixtures/message-rag.ts` |

## Fixtures y builders (reutilizar, no reinventar)

- **Fake determinista:** reutilizar `src/test-utils/deterministic-embedding.ts`; añadir un fake **deferred/timed** (`deferredEmbed` que resuelve bajo control manual) para el deadline RET2 sin `setTimeout` real. Mantener `fail`/`missingEmbed`/`failWith`.
- **Settings con write-tracking:** `buildSettings` Map-backed (ya en `configure-embedding.use-case.test.ts` y `memory-embedding-reindex.service.test.ts`); ampliar con `embeddings_message_rag_enabled`, `embeddings_message_rag_remote_limit`, `message_rag_reindex_state`.
- **Repos fake:** `MessageEmbeddingRepository` fake (Map con `replaceForMessage`/`findByMessageIds`/`findChunksForConversation`/`countStatus`/`countStatusGlobal`/`deleteByMessageIds`/`listMissingMessagesForConversation`) y `MessageRepository.findByIds` fake mutable (para race SVC2).
- **SQLite temp (integración/migración/repo):** `mkdtempSync(join(tmpdir(),"rm-…"))` + `buildDatabase` + `runMigrations` + seed por `sqlite.prepare(...).run(...)` (patrón `drizzle-embedding-guardrails.integration.test.ts`); `afterAll` cierra `sqlite.close()` + `rmSync`. Un `describe` por archivo.
- **Frontend:** `vi.hoisted` mocks (ya en `embedding-settings.test.tsx`); ampliar fixtures `EmbeddingConfigDTO` con `messageRag` y `ContextManifestDTO` con `messageRag`/`selection`; `hasTranslation`/`translate` de `@workspace/shared/i18n`.
- **Tests existentes con updates aditivos (obligatorios por shape):** `get-embedding-config.use-case.test.ts` y `embedding-settings.test.tsx` (fixtures `EmbeddingConfigDTO.messageRag`); mocks de `MessageRepository` que ganan `findByIds`; mocks de `ConversationContextLoader`/`ChatEngine`/`GetPromptContextUseCase` que ganan `recalledExcerpts`; `context-compiler`/`context-compaction` (campo aditivo en params); `settings-embedding.routes.test.ts` (ruta nueva + Zod).
- **Recordatorio de rol:** el `slice-test-author` **solo** edita tests, `test-utils`, configs de test y `**/evals/**`; nunca código de producción ni docs.

## Comandos exactos

```sh
# Backend — módulo puro + migración + repo + servicio + scheduler + use cases + rutas (rojo esperado)
pnpm --filter @workspace/backend exec vitest run \
  src/application/services/embedding/message-rag.test.ts \
  src/infrastructure/database/migrations/migration-0025.test.ts \
  src/infrastructure/adapters/secondary/drizzle/repositories/drizzle-message-embedding.repository.test.ts \
  src/infrastructure/adapters/secondary/drizzle/repositories/drizzle-message-embedding.query-performance.test.ts \
  src/application/services/embedding/message-rag.service.test.ts \
  src/application/services/embedding/message-rag-reindex.service.test.ts \
  src/application/services/embedding/message-rag-reindex-state.test.ts \
  src/application/use-cases/memory/configure-embedding.use-case.test.ts \
  src/application/use-cases/memory/get-embedding-config.use-case.test.ts \
  src/infrastructure/adapters/primary/routes/settings-embedding.routes.test.ts \
  src/infrastructure/adapters/primary/middlewares/error-handler.test.ts \
  src/application/services/conversation-context-loader.service.test.ts \
  src/application/services/context-compaction.service.test.ts \
  src/application/services/context-compiler.service.test.ts \
  src/application/use-cases/conversation/get-prompt-context.use-case.test.ts \
  src/application/use-cases/conversation/get-prompt-context.parity.test.ts \
  src/application/services/chat-engine.service.test.ts
pnpm --filter @workspace/backend test      # suite completa backend
pnpm --filter @workspace/backend eval      # eval nuevo + regresión S136/S137/S138/S144/S142

# Frontend
pnpm --filter @workspace/frontend exec vitest run \
  src/lib/api/embeddings.test.ts \
  src/components/provider/message-rag-settings.test.tsx \
  src/components/provider/message-rag-reindex-status.test.tsx \
  src/components/provider/message-rag-confirm-dialog.test.tsx \
  src/components/provider/use-message-rag-polling.test.ts \
  src/components/provider/embedding-settings.test.tsx \
  src/components/conversation/context-manifest-view.test.tsx \
  src/components/conversation/settings-panel.test.tsx
pnpm --filter @workspace/frontend exec vitest run   # suite completa frontend

pnpm check && pnpm build && pnpm audit --prod
```

## Rojo esperado

- **T (type-red):** módulos/símbolos nuevos (`shared/lib/message-rag`,
  `MessageEmbeddingRepository`, `MessageRagReindexService`,
  `message_rag_reindex_state`, `EmbeddingConfigDTO.messageRag`,
  `PromptContextBuildParams.recalledExcerpts`, `MessageRepository.findByIds`,
  `ReindexMessageRagResultDTO`, `RemoteMessageRagConfirmationRequiredError`,
  `ContextManifestDTO.messageRag`) no existen → `Cannot find module` / `Property
  does not exist`. Los tests deben importar símbolos con nombre exacto para que
  el fallo sea de módulo/símbolo, no de sintaxis.
- **R (runtime-red) sobre código existente:** RET1/RET2/PCT1 fallan porque el
  loader/compiler/compactación hoy no tienen sección `recalled`; CFG3 falla
  porque el PUT remoto actual devuelve 200 sin 409 de mensajes; SCH1/SCH2
  fallan por clase inexistente; REP1–REP5 fallan con `replaceForMessage is not
  a function`; MIG1 falla por `idx 25` ausente en el journal.
- **G (pin/regresión):** evals `memory-vector-retrieval`/`memory-retrieval`/
  `context-policy`/`context-overrides`/`context-assembly`, y
  `memory-embedding-reindex.service.test.ts`/`memory-embedding.service.test.ts`
  **verdes sin cambios**. `embedding-settings.test.tsx` y `get-embedding-config`
  se ajustan solo por campos DTO nuevos (fixtures).
- **Fallo legítimo:** el mensaje debe referirse a comportamiento
  (`toHaveBeenCalledTimes`, `toEqual`, `rejects`, `toThrow`) o a símbolo/módulo
  inexistente, nunca a un mock no definido. Correr un archivo aislado para
  confirmar la clase de error antes de seguir.

## Riesgos de test (no adivinar)

- **`setImmediate` vs fake timers:** el scheduler usa `setImmediate` (no timer);
  los tests del scheduler drenan `setImmediate` **sin** fake timers; RET2 usa un
  deferred inyectado, no `vi.useFakeTimers` con `advanceTimersByTime`. Separar.
- **Scheduler sin sleeps:** `schedule()` es fire-and-forget; los tests esperan
  con `runNow()`/`whenIdle()`; nunca depender de `microtask`/`setTimeout` real.
- **Migración/journal estables:** asertar columnas vía `PRAGMA table_info` por
  nombre, **no** por orden; no asumir snapshot hash (se regenera con
  `db:generate`).
- **Paridad prompt bit-igual:** baseline en constantes (`baselinePrompt`/
  `baselineManifest`), nunca llamando a la función bajo test; omitir
  `messageRag`/`recalled` cuando RAG off (no emitir campos vacíos).
- **Chunker dual-locale:** el presupuesto se mide en `en` **y** `es` (`Math.max`)
  con `countText` inyectado; fixture con sección renderizada en ambos idiomas.
- **Fixtures límite:** mensajes `<32` chars y OOC-only largos (producen cero
  chunks pero cuentan `missing` en el agregado SQL) para fijar la cota superior.
- **Unidades del contador = mensajes** (no chunks): asserts de `indexed`/
  `failed`/`missing`/`limitReached` en mensajes; los chunks son internos.
- **Hexagonal:** los tests de `application/` no importan `infrastructure/`; la
  integración Drizzle vive bajo `infrastructure/…/drizzle/repositories/`.
- **Límite 500 líneas:** ningún test bajo `packages/frontend/src/**` puede
  superar 500 líneas; dividir si hace falta.

## Intencionalmente NO testado

- **Lorebooks RAG, reranking LLM, memoria entre conversaciones, `sqlite-vec`/
  ANN/FTS5** (fuera de alcance).
- **Tokenizer real (S139), políticas S138, overrides S144, umbrales/pesos
  S136/S137** (regresión pura vía eval existente, sin fixtures nuevos de recall).
- **Cambios en `resolveContextBudget`/`CONTEXT_POLICIES`** (presupuesto RAG es
  constante aparte).
- **Dedup semántico contra el resumen** (solo el substring léxico barato).
- **Rate-limit por ventana temporal** (diferido S146); **GC de chunks huérfanos**
  / purga proactiva (diferido; cascade cubre borrado).
- **Vista de mutación/gestión del RAG en Historia** (solo tarjeta de solo lectura).
- **Nuevas dependencias, `memory_embeddings` rebuild, `EXPORT_SCHEMA_VERSION`,
  bump/tag/release.**

## Resoluciones del orquestador (2026-12-20)

1. **Servicio de retrieval extraído:** `MessageRagRetrievalService` en
   `src/application/services/message-rag-retrieval.service.ts`, inyectado como
   dependencia opcional `messageRagRetrieval` de `ConversationContextLoader`
   (espejo de `memoryHybridRetrieval`). El loader lo invoca en `load()` tras
   resolver la config de embeddings y devuelve `recalledExcerpts`, selección,
   presupuesto y tokens en su resultado; `ChatEngine.prepareContext` y
   `GetPromptContextUseCase` los propagan. El servicio es dueño de la query
   (señal, skip de query corta, deadline ~1s, scoring, dedup, top-K, presupuesto)
   y se testea en `message-rag-retrieval.service.test.ts` además de la
   integración en `conversation-context-loader.service.test.ts`. El chunker/hash/
   persistencia viven en `application/services/embedding/message-rag.service.ts`;
   scheduler y estado en `application/services/embedding/message-rag-reindex.service.ts`
   y `message-rag-reindex-state.ts`.
2. **`deferredEmbed` aprobado:** extender `src/test-utils/deterministic-embedding.ts`
   con un fake deferred/controlable manualmente (resolver/rechazar `embed` a
   voluntad + contador de llamadas). El test de deadline RET2 puede usar
   `vi.useFakeTimers()` + `advanceTimersByTimeAsync(1000)` en un `describe`
   aislado (nunca combinado con tests de scheduler/`setImmediate`) o un timer
   inyectado; prohibido esperar 1000 ms reales. El resultado tardío del deferred
   debe ignorarse tras el fallback.
3. **`TokenCounterPort` fake:** reutilizar `createFakeBoundTokenCounter` /
   `createFakeTokenCounter` / `createLegacyBoundTokenCounter` de
   `src/test-utils/tokenizer.ts` (como `context-compiler`/`get-prompt-context`
   tests); para el presupuesto dual-locale usar `countText` determinista
   (`(text) => text.length` o el contador fake) y medir la sección renderizada en
   `en` y `es`.
