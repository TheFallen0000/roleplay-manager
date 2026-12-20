# S148 — Review

**Estado:** PASS
**Revisor:** slice-reviewer
**Fecha:** 2026-12-20

> Primera pasada (`59df7d3`): **PASS WITH NOTES** (M1–M4, N1–N4).
> Segunda pasada (`59df7d3..0b2f33c`): **PASS**, M1/M2/M4 y N1–N4 resueltos;
> M3 aceptado como Deferred y micro-race teórica aceptada.

## Primera pasada (`59df7d3`)

### Bloqueantes

Ninguno.

### Mayores

- **M1 — El reindex de mensajes reanuda sin comprobar
  `embeddings_message_rag_enabled` (privacidad/coste en un caso límite).**
  `configure-embedding.use-case.ts:280-287` escribe
  `message_rag_reindex_state = pending` en todo cambio de target
  **independientemente** de que el RAG esté activo (solo se evita si la petición
  desactiva el flag en ese mismo PUT). `onTargetChanged` sí programa el job
  condicionalmente (`app-container.ts:541-550`, `enabled && config`), pero
  `MessageRagReindexService.resumeOnStartup`
  (`message-rag-reindex.service.ts:95-123`) y `executeRun` no reciben ni
  consultan el flag: solo comprueban `resolveConfig()` (que resuelve
  provider/model/dimension, sin el flag). `ReindexMessageRagUseCase.execute`
  tampoco consulta el flag.
  **Secuencia:** embeddings configurados con target remoto → RAG de mensajes
  **off** (default) → el usuario cambia el modelo de embedding (target change) y
  confirma el reindex de memoria → `message_rag_reindex_state` queda `pending` →
  reinicio de la app → `resumeOnStartup` reanuda el reindex de mensajes y envía
  el **contenido de los mensajes al target remoto sin que el usuario haya
  activado nunca el RAG de mensajes** (tope remoto 200/run, pero sigue siendo
  una fuga de consentimiento).
  Esto contradice la invariante del RFC §5 ("`messageRagReindex.schedule()` …
  solo si el RAG está efectivamente activo") y el riesgo HIGH de la tabla de
  riesgos ("reenvía texto a target remoto sin consentimiento claro").
  **Fix:** inyectar un `resolveEnabled` en `MessageRagReindexService` y gatear
  `schedule()`/`resumeOnStartup()`/`executeRun`; o no escribir
  `message_rag_reindex_state` como `pending` cuando el RAG no está activo. No
  hay test que cubra "resume con RAG off pero estado pending" (el test
  `resumeOnStartup goes idle when RAG has no active config` solo cubre config
  `null`).

### Menores

- **M2 — `messageRag` se omite del manifiesto cuando no hay ningún fragmento
  incluido, aunque la selección tenga entradas
  `below-threshold`/`duplicate`/`stale`.**
  `context-compiler.service.ts:95-98` reduce `recalledExcerpts` a `undefined`
  cuando está vacío y `:306-308` omite `messageRag` si no hay fragmentos. El
  retrieval (`message-rag-retrieval.service.ts:150`) devuelve un resultado
  no-nulo con `excerpts: []` y `selection: [...]` cuando hay candidatos pero
  todos quedan bajo umbral/duplicados/stale. Efecto: las razones
  `below-threshold`/`duplicate`/`stale` (definidas en el DTO §8) **nunca llegan
  a la UI** salvo que haya al menos un fragmento incluido. Es defendible (el
  fallback es bit-igual y sin sección), pero diverge del diseño del DTO. Juicio
  de diseño; no bloquea.
- **M3 — `MessageEmbeddingRepository.deleteByMessageIds` está implementado pero
  nunca se usa en producción.**
  `domain/ports/message-embedding.repository.ts:58` y
  `drizzle-message-embedding.repository.ts:219-224`; solo lo ejercitan los tests.
  Delete/rewind usan cascade FK (correcto), pero el método del puerto queda como
  código muerto de producción. Considerar eliminarlo o usarlo explícitamente en
  delete/rewind.
- **M4 — El re-embed de un mensaje que encoge a cero chunks no llama a
  `replaceForMessage`, dejando filas residuales.**
  `message-rag.service.ts:67` devuelve `[]` antes del flujo de escritura
  condicional, así que un mensaje editado a OOC-only (o que pierde todo su texto
  limpio) conserva las filas viejas. La recuperación las marca correctamente
  `stale` (`message-rag-retrieval.service.ts:331-339`), y el RFC difiere el GC,
  pero esto contradice parcialmente "replaceForMessage reemplaza el set completo
  para no dejar chunks viejos residuales" para el caso 3→0 (el test SVC1
  `drizzle`/`message-rag.service.test.ts:219-236` fija explícitamente que
  `replaceForMessage` **no** se llama). No es un fallo de corrección, solo
  residuo.

### Nits

- **N1 — Intervalo de polling 3000ms vs 2000ms del sibling.**
  `use-message-rag-polling.ts:5` usa `MESSAGE_RAG_POLL_INTERVAL_MS = 3000`,
  mientras `use-embedding-reindex-polling.ts:6` usa 2000. El comentario
  `"matches the embedding reindex cadence and cap"` es inexacto (solo coincide
  el cap de 4 min). Sin contrato que fije el valor; inofensivo.
- **N2 — Clave i18n duplicada sin uso `prompt.messageRag`.** `en.ts:669` y
  `es.ts:674` duplican `prompt.recalled` (`en.ts:668`/`es.ts:673`). El código usa
  `prompt.recalled`, `prompt.messageRagHint`, `prompt.messageRagLine`;
  `prompt.messageRag` está muerto.
- **N3 — Export de tipo muerto `MessageRagManifest`** en
  `message-rag-retrieval.service.ts:462`, no referenciado en ninguna parte.
- **N4 — `meta/_journal.json` perdió el salto de línea final** (el diff marca
  `\ No newline at end of file`). No afecta a drizzle ni a `git diff --check`,
  pero es un cambio ruidoso.

### Criterios de aceptación (primera pasada)

- **Chunker puro (`shared/lib/message-rag.ts`)** — ✅ constantes exactas,
  offsets sobre `cleanedContent`, split ~256, mín 16, cap 8, sin overlap,
  determinista, sin `node:crypto`; SH1/SH2 verdes.
- **Migración 0025 aditiva** — ✅ tabla/PK/FKs cascade/índice
  `(conversation_id, provider, model, dimension)`/vector BLOB/`text_hash`;
  snapshot+journal correctos; `memory_embeddings`/`EXPORT_SCHEMA_VERSION`
  intactos; guard de `migration-0020.test.ts` desplazado a 0026.
- **Puerto + repositorio Drizzle** — ✅ `countStatus`/`countStatusGlobal` en una
  consulta agregada; `missingMessages = in-scope − indexed`; hash-stale no cuenta
  (paridad memoria); `dimension:null` = todo missing; `listMissing`/
  `findChunksForConversation` scoped; `findByIds` bulk una query; query
  performance usa el índice.
- **Contadores §9** — ✅ scope SQL `length(content)≥32`; `reindex.missing =
  max(0, status.missing − resolvedIds)` alcanza 0; `pendingMessages` (409) es
  cota superior con `dimension:null`.
- **Servicio de mensajes** — ✅ `displayContent` + OOC, hash versionado,
  escritura condicional `findByIds` + descarte, `replaceForMessage`
  transaccional, proveedor falla → `null` sin lanzar, propagación de dimensión.
  (Véase M4 para el caso 3→0.)
- **Eager fire-and-forget** — ✅ send/continue/regenerate/edit/cycle con
  `notifyMessageChanged` no-await y swallow; delete/rewind por cascade;
  branch/import sin eager; lazy backfill bounded (32) solo en cero-chunks.
- **Deadline ~1s** — ✅ `Promise.race` con `setTimeout(1000)` y resultado tardío
  ignorado; query corta `<8` se salta; `embedQuery` no tocado.
- **Scheduler paralelo** — ✅ single-flight/`setImmediate`/`finally`/coalesce/
  cancel entre lotes/resume; estado propio; `limitReached` solo si `true`;
  parser tolerante (corrupto→idle). Scheduler de memoria intacto. (Véase M1.)
- **PUT + matriz 409** — ✅ casos 1-10: memoria 409 primero,
  `REMOTE_MESSAGE_RAG_CONFIRMATION_REQUIRED` 409 + `details.pendingMessages`;
  ambos estados `pending` en el mismo `setMany`; `onTargetCleared`/
  `onMessageRagDisabled` cancelan; truncado `processed = indexed+failed ≥ limit`.
- **Retrieval en el loader** — ✅ señal pendiente/último usuario (paridad S136);
  candidatos = persistidos fuera de activos pre-compactación + pendientes +
  `excludeMessageId`; dedup léxico `duplicate`; coseno umbral propio; 1
  chunk/mensaje; top-K 500 score desc; presupuesto `MESSAGE_RAG_BUDGET` medido
  `max(en,es)`.
- **Compactación/preview/no-overflow** — ✅ `recalled` tras `summary` antes de
  `proposals`; `baseTokens`/manifiesto la cuentan; recorte por score ascendente
  y re-ejecución sin fragmentos; compactación devuelve fragmentos efectivos;
  `generate-summary` sin fragmentos; send y preview comparten selección.
- **Fallback bit-igual** — ✅ RAG off / sin vectores / proveedor falla / query
  corta → prompt+manifiesto idénticos (eval escenario 5/9 con baseline real;
  PCT3 parity).
- **DTO/API** — ✅ formas exactas (`EmbeddingConfigDTO.messageRag`,
  `ConfigureEmbeddingInput.messageRag`, `MessageRagReindexStateDTO`,
  `ReindexMessageRagResultDTO`, `ContextManifestDTO.messageRag` +
  `MessageRagSelectionDTO` + sección `recalled`,
  `POST /api/settings/embeddings/message-rag/reindex`); sin texto/vector/key en
  DTO/estado/logs (sentinel real en eval escenario 8 + PRV1).
- **Privacidad** — ✅ logs solo provider/model/counts/errorClass; pino raw error
  evitado; `PromptContextDTO.systemPrompt` único lugar con texto.
- **UI** — ✅ toggle/tope/estado/polling/confirmación extraídos
  (`embedding-settings.tsx` 439 líneas < 500); ambos diálogos 409 no colisionan;
  vista `messageRag` en `context-manifest-view`; tarjeta de solo lectura en
  Historia; i18n en/es tuteo; `role="dialog"`/`aria-labelledby`/
  `aria-describedby`/`aria-live="polite"`/`tabular-nums`/Escape/focus.
- **Eval/tests** — ✅ fixtures deterministas sin red; recall ≥0.8 /
  irrelevantes ≤0.2 / presupuesto / overflow 0 / determinismo / cap; evals de
  regresión S136/S137/S138/S142/S144 intactas.
- **Scope/deps/versión** — ✅ sin lorebook RAG/rerank/sqlite-vec/FTS5; sin
  dependencias ni lockfile/package/version bump; `EXPORT_SCHEMA_VERSION` = 1.

### Riesgos residuales / notas (primera pasada)

- **M1** era el único hallazgo con dimensión de seguridad/privacidad.
- La paralelización/estilo (scheduler y helpers de `notifyMessageChanged`
  duplicados por use case) es deliberada y está alineada con el RFC §5.
- `findByIds` devuelve stored order (por `position`); consumidores usan un solo
  conversationId o un mapa por id.
- El estado `messageRag.reindex` queda `pending` mientras el RAG esté off tras
  un cambio de target; cosmético (el mismo `pending` que M1 blindó).
- `processed = indexed + failed` no cuenta mensajes de cero chunks, correcto
  respecto al coste y al RFC; sin N+1.

## Segunda pasada (`59df7d3..0b2f33c`)

**Estado:** PASS
**Revisor:** slice-reviewer
**Fecha:** 2026-12-20

### Hallazgos

- **Bloqueantes:** Ninguno.
- **Mayores:** Ninguno. M1 corregido en todos los caminos del scheduler.
- **Menores:** Ninguno.
- **Nits / residuales aceptados:**
  - **M3 (Deferred):** `MessageEmbeddingRepository.deleteByMessageIds` sigue
    implementado y cubierto por tests, sin uso en producción (delete/rewind usan
    cascade FK). Se mantiene como integridad del puerto; no bloquea.
  - **Micro-race teórica (M4):** el borrado de chunks en el caso cero-chunks
    (`message-rag.service.ts:67-79`) es incondicional (no re-lee `findByIds`
    como el flujo condicional). Un `embedMessage` cero-chunks retrasado podría
    borrar chunks recién escritos por una edición posterior; es best-effort, se
    auto-repara con el siguiente eager/reindex y no afecta corrección/seguridad.

### Verificación de fixes

- **M1 (gate de consentimiento)** — ✅ `resolveEnabled?` añadido; gate en
  `resumeOnStartup` antes de `resolveConfig` y en `executeRun`; `schedule()`
  cubierto vía `runLoop→executeRun`; `isEnabled()` fail-closed y
  backward-compatible; contenedor inyecta `resolveEnabled`;
  test de regresión `does not resume or run the reindex when message RAG is
  disabled` cubre `resumeOnStartup` + `runNow` sin invocar `execute`.
- **M4 (clear de chunks stale)** — ✅ `embedMessage` llama
  `replaceForMessage(message.id, [])` cuando el mensaje resuelve a cero chunks,
  con warn y `return null` ante fallo; FK/cascade intactos; SVC1 actualizado.
- **M2 (manifest con selección sin fragmentos)** — ✅ `ContextCompiler` emite
  `messageRag` siempre que `input.messageRag` esté presente; fallback bit-igual
  preservado (retrieval `null` → ausente); test nuevo
  `PCT1: keeps messageRag selection metadata when no excerpt is included`.
- **N1** — ✅ comentario corregido (3000 ms dentro del cap de 4 min).
- **N2** — ✅ `prompt.messageRag` eliminado de `en.ts` y `es.ts`.
- **N3** — ✅ `MessageRagManifest` y su import eliminados.
- **N4** — ✅ salto de línea final de `_journal.json` restaurado.

### Nota de la segunda pasada

Segunda pasada sobre los commits `7fa7d76`, `e437e16`, `ca86450`, `0b2f33c`
(diff `59df7d3..0b2f33c`): los hallazgos M1, M2, M4 y N1–N4 quedan resueltos y
verificados en código y tests. M1 (gate de consentimiento por `resolveEnabled`
en `resumeOnStartup`/`executeRun`, fail-closed) y M2 (manifiesto `messageRag`
emitido con selección aunque no haya fragmentos incluidos, preservando la
omisión en fallback) no introducen regresión ni rotura de contrato. M4 limpia
los vectores derivados al encoger a cero chunks. M3 (`deleteByMessageIds` sin
uso en producción, solo puerto/tests) se acepta como **Deferred**. Micro-race
teórica del borrado incondicional en el caso cero-chunks se acepta (best-effort,
auto-reparable). Verificación verde: backend 210/1721, frontend 108/616, eval
8/160, `pnpm check` arch 7/7 + typecheck 5/5 + lint 5/5, `git diff --check`
limpio. **Veredicto final: PASS.**
