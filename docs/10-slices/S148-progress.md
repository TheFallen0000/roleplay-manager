# S148 — RAG de mensajes (fase 1)

**Estado:** Completado
**Inicio:** 2026-12-19
**Fin:** 2026-12-20

> `Draft` → `Aprobado` → `En progreso` → `Completado`.
> Solo el usuario cambia `Draft` a `Aprobado`.

## Descripción

S148 añade recuperación semántica sobre el **historial de mensajes que ya no
está verbatim en el prompt** (historia resumida, o recortada por compactación),
reutilizando el pipeline de embeddings de S137/S142/S146. Cuando un detalle
concreto quedó fuera de la ventana reciente **y** no lo capturó el último
resumen, el sistema recupera fragmentos (chunks) de mensajes viejos
semánticamente próximos a la consulta y los inyecta en una sección propia del
system prompt, con presupuesto acotado, un deadline duro de ~1s para la query y
sin bloquear jamás el envío. Es opt-in y local-first; el índice es derivado, no
viaja en export/import y se reconstruye. No toca umbrales/pesos de S136/S137 ni
políticas de S138/S144.

## RFC

### Problema

1. **La historia antigua solo sobrevive como resumen o se pierde.** La ventana
   mantiene verbatim solo los mensajes posteriores al último resumen
   (`loadMessagesAfterSummary`, `load-messages-after-summary.ts:14-23`); el resto
   queda comprimido en `summary.content` (`summary.entity.ts:27`) o simplemente
   se recorta por compactación (`context-compaction.service.ts:260-297,
   426-464`). Si un detalle concreto (un nombre, un objeto, una promesa hecha
   hace 40 turnos) no llegó al resumen, **no hay forma de recuperarlo**: el
   prompt solo ve resumen + mensajes recientes
   (`PromptContextBuilderImpl.buildWithSections`, `prompt-context-builder.impl.ts:184-190`
   y `:300-318`). No existe ningún índice sobre mensajes.
2. **El retrieval semántico existente solo cubre la memoria dinámica.**
   `MemoryHybridRetrievalService` (`memory-hybrid-retrieval.service.ts:38-55`) y
   `selectMemoriesForPrompt` (`memory-retrieval.service.ts:58-181`) puntúan
   **memorias**, no mensajes; `memory_embeddings` (`memory-embeddings.schema.ts`)
   es 1:1 con `memories.id` y su hash cubre `title + description`
   (`memory-embedding.service.ts:61-65`). S137/S146 lo dejaron fuera
   (`S137-progress.md` `## Deferred`; `S146-progress.md` "RAG sobre
   mensajes/lorebooks completos → backlog S137").
3. **Sin infraestructura de chunks ni ciclo de vida para mensajes.** Los
   mensajes mutan por edit, cycle de alternativas, regenerate, rewind, branch e
   import (`message.entity.ts:51-93`, `edit-message.use-case.ts:37-38`,
   `cycle-alternative.use-case.ts:36-38`, `rewind-conversation.use-case.ts:71-78`,
   `branch-conversation.use-case.ts:109-123`, `import-character.use-case.ts:439-447`
   copian contenido con IDs nuevos), así que cualquier índice debe invalidarse
   por contenido y reconstruirse sin N+1.
4. **No hay evidencia de recall sobre historia resumida/recortada.** Ningún eval
   mide "detalle fuera de ventana + ausente del resumen".

### Restricciones

- **Hexagonal.** Chunker, scoring y orquestación en `application/services`; el
  repositorio de chunks es un puerto (`domain/ports/`); Drizzle en
  `infrastructure/`. `shared/` puro (sin React/Express/Drizzle/zod, sin
  `node:crypto`). El sha256 (runtime) vive en el servicio backend, no en shared.
- **Sin dependencias nuevas ni extensiones nativas.** Nada de `sqlite-vec`,
  ANN, FTS5, `onnx`. Coseno en JS sobre `Float32Array` (S137). Volumen = mensajes
  de una conversación.
- **Sin regresiones S136/S137/S142/S143/S144/S146.** No se tocan
  `SEMANTIC_WEIGHT`, `SEMANTIC_THRESHOLD`, `resolveMemoryBudget`,
  `resolveContextBudget`/`resolveEffectiveCompaction` (S138/S144), tokenizer
  (S139), presupuesto, orden ni motivos de memoria. El fallback léxico de S137 y
  la selección de memoria son **bit-iguales** cuando el RAG de mensajes está
  desactivado, no hay vectores o el proveedor falla. **El scheduler de memoria
  (`MemoryEmbeddingReindexService`) y sus contratos/tests quedan bit-iguales.**
- **El envío nunca se retrasa por el RAG.** La query de embedding de mensajes
  tiene un **deadline duro ~1s** (race/abort, resultado tardío ignorado) además
  del perfil `interactive` de S146; el backfill lazy y el reindex son
  fire-and-forget y **nunca se esperan** en el camino del send. No se toca el
  camino de retrieval de memoria de S137.
- **Privacidad.** Estado/DTO/logs nunca contienen texto de mensaje, chunk,
  vector ni API key; solo `provider`/`model`/counts/`errorClass`/`code`/
  `httpStatus`/`kind`/`attempt`/`messageId`/`position`. Los errores de
  confirmación solo exponen contadores. `PromptContextDTO.systemPrompt` sigue
  siendo el preview local del prompt (incluye el texto de los fragmentos) como
  hoy.
- **Migración aditiva (siguiente índice 0025).** `EXPORT_SCHEMA_VERSION` sigue
  en 1; chunks/vectores no viajan en export/import (derivados).
- **Proceso local único.** Tope y confirmación por proceso (S142/S143/S146).
- **500 líneas / dead-file / feature isolation** en frontend. i18n en/es
  neutro/tuteo; identificadores/comentarios en inglés.
- **Sin red en tests/eval.** Fake determinista (`deterministic-embedding`),
  SQLite temporal, `sleep`/`random`/reloj inyectables.
- **Sin bump/tag/release.** `CHANGELOG` bajo `[Unreleased]` en inglés al
  implementar; `package.json` raíz intacto.

### Opciones consideradas

| Grupo | Opción | Ventajas | Costes | ¿Elegida? |
| ----- | ------ | -------- | ------ | --------- |
| Opt-in | A. **Toggle propio `embeddings_message_rag_enabled` (default off) anidado bajo la config de embeddings compartida** | Un target/pipeline (S137/S146) heredado; control de gasto/privacidad separado; activar embeddings no indexa mensajes por sorpresa | Una clave + flag + DTO/UI | **Sí** |
| Opt-in | B. Compartir el toggle de embeddings sin flag propio | Cero settings | Activar embeddings indexaría **todos** los mensajes (volumen ≫ 40–60 memorias) sin consentimiento específico | No |
| Opt-in | C. Config de embeddings separada para mensajes | Aislamiento total | Duplica S137/S146 (target/localidad/retry/confirmación/tope); dos targets remotos; UX confusa | No |
| Elegibilidad | A. **Todos los mensajes `user`/`assistant` con contenido mostrado no vacío tras OOC y longitud mínima; indexar el contenido mostrado (cursor activo)** | Máximo recall; el contenido mostrado es lo que ve el prompt; la exclusión de ventana/pendiente es asunto de retrieval | Indexar mensajes cortos (se filtran por mín.) | **Sí** |
| Elegibilidad | B. Excluir saludo / solo `user` / excluir `assistant` | Menos volumen | Pierde contexto dicho por ambos lados; arbitrario | No |
| Elegibilidad | C. Indexar crudo sin parsear OOC | Simple | El prompt ya filtra OOC (`filterOocFromHistory`); indexar OOC añade ruido | No |
| Chunking | A. **Chunks deterministas sin overlap sobre el contenido limpio (estimador compartido S121); 1 chunk = mensaje corto; split si > ~256 tokens; mín. 16 tokens; cap de chunks por mensaje** | Determinista/offline; sin overlap simplifica dedup; offsets reconstruyen el texto; cap acota vectores por mensaje largo | Reconstrucción re-deriva el texto limpio | **Sí** |
| Chunking | B. Overlap | Mejor cobertura en fronteras | Complica dedup y hash; sobredimensionado para mensajes cortos | No |
| Chunking | C. Tokenizer real (`TokenCounterPort`) | Conteo exacto | Backend-only y dependiente de proveedor; rompe determinismo/reconstrucción offline del índice | No |
| Texto duplicado | A. **No almacenar texto; reconstruir de `messages.content` + offsets; guardar `text_hash`** | Una fuente de verdad; sin divergencia/bloat; índice puramente derivado | Re-derivar el texto limpio (barato) | **Sí** |
| Texto duplicado | B. Guardar el texto del chunk | Lectura directa | Duplica contenido; diverge al editar/ciclar; bloat | No |
| Persistencia | A. **Nueva tabla derivada `message_embeddings` (0025)** | 1:N por mensaje, PK `(message_id, chunk_index)`, `conversation_id` denormalizado; espejo S137; `memory_embeddings` intacto | Migración aditiva | **Sí** |
| Persistencia | B. Reutilizar `memory_embeddings` polimórfica | Sin migración | 1:1 vs 1:N incompatibles; contamina `countStatusGlobal`/FK/cascade de memoria | No |
| Presentación | A. **Sección propia del system prompt (nuevo `draft` id `recalled`, tras `summary`, antes de `proposals`)** | Aditiva; no toca orden de mensajes ni frontera summary/pending; visible en preview; presupuesto propio | Un bloque nuevo + i18n | **Sí** |
| Presentación | B. Insertar fragmentos como mensajes en el historial | — | Rompe orden/frontera OOC/manifiesto `history`/`pending` | No |
| Fusión | A. **Semántica pura sobre chunks (umbral propio + top-K + presupuesto), sin fusionar S136/S137** | No toca pesos/umbrales de memoria; pipeline independiente; fallback = sin sección | Un umbral nuevo (solo chunks) | **Sí** |
| Fusión | B. Fusionar chunks con scoring léxico/híbrido de memoria | Un ranking | Violaría "no cambiar S136/S137"; escalas distintas; opaco | No |
| Scheduler | A. **Job paralelo `MessageRagReindexService` + estado propio `message_rag_reindex_state`, reutilizando solo helpers puros; el scheduler de memoria queda intacto** | Cero regresión en memoria (tests pin exactos); estado/DTO propios | Pequeño código duplicado en estilo (no lógica de negocio) | **Sí** |
| Scheduler | B. Generalizar `MemoryEmbeddingReindexService` en un scheduler genérico | Una clase | Arriesga S143 M3 (garantía `pending`), coalesce, resume; dos use cases distintos | No |
| Tope remoto (unidades) | A. **Mensajes** (límite y contadores del run en mensajes) | Legible para el usuario; el backfill recorre mensajes | Un mensaje largo = varios chunks/vectores (mitigado por cap de chunks) | **Sí** |
| Tope remoto (unidades) | B. Chunks | Acota vectores exactos | Poco legible; un mensaje puede partirse a medias | No |
| Tope remoto (unidades) | C. Ambos (dos topes) | Control fino | Dos límites que configurar y dos contabilidades | No |

**Descarte explícito de B (opt-in):** indexar mensajes tiene volumen/coste mucho
mayor que 40–60 memorias; necesita consentimiento propio. **C:** duplicar el
target S146 no aporta nada.

**Descarte de B/C (chunking):** overlap complica dedup/hash; el tokenizer real
es backend-only y dependiente del proveedor (rompe determinismo/offline).

**Descarte de B (persistencia):** `memory_embeddings` es 1:1 con `memories.id` y
sus agregados/hash son específicos de memoria.

**Descarte de B (presentación):** insertar chunks como mensajes rompe la frontera
del summary, el filtro OOC y el manifiesto.

**Descarte de B (scheduler):** generalizar el scheduler de memoria pone en
riesgo S143 M3 (garantía `pending` por `setImmediate`), coalesce y resume.

**Descarte de B/C (tope):** chunks parte mensajes a medias y es poco legible;
dos topes es sobrediseño. Un cap de chunks por mensaje acota el caso peor.

### Decisión

Decisiones confirmadas por el usuario vía `ask` el 2026-12-20 (ver
`### Decisiones confirmadas (2026-12-20)`); el RFC sigue en `Draft` hasta la
aprobación formal.

#### 1. Opt-in: toggle propio bajo la config compartida

- Clave `embeddings_message_rag_enabled` (`"true"|"false"`, default `"false"`)
  en `settings`. El provider/modelo/dimensión/localidad/retry se **reutilizan**
  de S137/S142/S146 (`resolveEmbeddingConfig`, `embedding-config.ts:102-131`).
- **Efectividad:** `messageRag.enabled` efectivo = `embeddings.enabled &&
  embeddings_message_rag_enabled`. Guardar el flag sin target activo está
  permitido (es una preferencia) pero no indexa ni backfillea hasta que exista
  target (documentado; alternativa 400 descartada en
  `### Decisiones confirmadas (2026-12-20)`).
- Al desactivar el flag, los chunks **se conservan** (como los vectores de
  memoria en S142); el retrieval deja de usarlos. GC de chunks huérfanos
  diferido.

#### 2. Qué se indexa y chunking

- **Elegibles:** mensajes `user`/`assistant` con contenido mostrado no vacío tras
  `parseOoc` (`ooc-parser.ts:13-35`) y longitud mínima (≥ 32 chars limpios,
  confirmado). Se indexa **solo el contenido mostrado** (`Message.displayContent`,
  `message.entity.ts:46-49`); `text_hash` invalida al ciclar/regenerar/editar.
- **Chunker puro en `shared/lib/message-rag.ts`** (ver §7): sobre el contenido
  limpio, con `estimateTextTokens` (S121, `token-estimate.ts:16-17`):
  - Split a ~256 tokens en fronteras de párrafo/salto; mensaje ≤ umbral = 1
    chunk (start=0, end=length).
  - Mín. chunk ~16 tokens (residuos menores se descartan); mensaje limpio < 32
    chars se descarta.
  - **Sin overlap.** **Cap de chunks por mensaje** (8, confirmado): los chunks
    excedentes de un mensaje muy largo se descartan.
- **Metadatos por chunk (sin texto):** `message_id`, `chunk_index`,
  `conversation_id` (denormalizado), `start_offset`/`end_offset` (chars sobre el
  contenido **limpio**), `text_hash`, `provider`, `model`, `dimension`,
  timestamps. El texto se reconstruye con
  `parseOoc(message.content).cleanedContent.slice(start, end)`.
- **`text_hash` versionado:** `sha256(`${MESSAGE_RAG_VERSION}\n${chunkText}`)`
  con `MESSAGE_RAG_VERSION = 1` en shared, para que un futuro cambio de chunker
  invalide determinísticamente los chunks viejos.

#### 3. Persistencia / migración

- **Migración aditiva `0025_message_embeddings.sql`**:
  ```sql
  CREATE TABLE `message_embeddings` (
    `message_id` text NOT NULL,
    `chunk_index` integer NOT NULL,
    `conversation_id` text NOT NULL,
    `start_offset` integer NOT NULL,
    `end_offset` integer NOT NULL,
    `provider` text NOT NULL,
    `model` text NOT NULL,
    `dimension` integer NOT NULL,
    `vector` blob NOT NULL,
    `text_hash` text NOT NULL,
    `created_at` integer NOT NULL,
    `updated_at` integer NOT NULL,
    PRIMARY KEY (`message_id`, `chunk_index`),
    FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON DELETE cascade,
    FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON DELETE cascade
  );
  CREATE INDEX `message_embeddings_conversation_target_idx`
    ON `message_embeddings` (`conversation_id`, `provider`, `model`, `dimension`);
  ```
  - `vector` BLOB little-endian `Float32Array` (mismo `toBuffer`/`fromBuffer` de
    `drizzle-memory-embedding.repository.ts:28-45`).
  - El índice compuesto habilita `countByScope` en **una consulta** (espejo
    `drizzle-memory-embedding.repository.ts:146-187`) y el retrieval scoped sin
    N+1.
  - Snapshot `meta/0025_snapshot.json` + `_journal.json` con `db:generate`.
  - Chunks/vectores **no** en export/import (`EXPORT_SCHEMA_VERSION` = 1).

#### 4. Indexado / reindexado

- **Incremental best-effort** (fire-and-forget, nunca bloquea el guardado):
  - **send/continue/regenerate** (persistencia de mensaje,
    `send-message.use-case.ts:118,175`), **edit-message**
    (`edit-message.use-case.ts:37-38`), **cycle-alternative**
    (`cycle-alternative.use-case.ts:36-38`), **regenerate** (cambia el contenido
    mostrado).
  - **delete/rewind**: cascade `message_id → messages` (y `deleteAfterPosition`,
    `rewind-conversation.use-case.ts:71-78`).
  - **branch** (`branch-conversation.use-case.ts:109-123`) e **import**
    (`import-character.use-case.ts:439-447`): mensajes con IDs nuevos → sin
    chunks → lazy/backfill, no eager.
  - **Escritura condicional** (race guard S142): releer el mensaje actual
    (`findById`/`findByIds` bulk) y descartar si `text_hash` del contenido
    mostrado cambió o el mensaje se borró (espejo
    `memory-embedding.service.ts:172-182`).
  - **Re-embed reemplaza el set completo de chunks** del mensaje: dentro del
    flujo de escritura condicional, `deleteByMessageId` + insert del nuevo set en
    una transacción (`replaceForMessage`), para no dejar chunks viejos residuales
    (p. ej. un mensaje que encogió de 3 a 1 chunk).
- **Lazy backfill en retrieval:** si hay candidatos pero **cero chunks válidos**
  para el target activo, se dispara un backfill fire-and-forget (bounded) y el
  send continúa sin sección RAG ese turno. Cubre import/branch/activación tardía.
- **Reindex en segundo plano** (`MessageRagReindexService`, §5): al activar RAG o
  cambiar target, recorre conversaciones en lotes de mensajes, estado persistido,
  resume, coalesce, cancelación entre lotes, `limitReached` remoto.
- **Evitar N+1:** `listMissingMessagesForConversation` y `findByMessageIds`
  (bulk) + `findByIds` (relectura condicional bulk). Status global en una
  consulta.

#### 5. Scheduler reuse + PUT matrix

- **Reutilizado (sin cambios):** `MemoryEmbeddingService.embedTexts`/`embedQuery`
  y sus perfiles de retry (`embedding-retry.ts:12-28`), el resolvedor de
  localidad (`embedding-target-locality.ts:86-105`), los errores estructurados
  (`EmbeddingProviderError`), el estilo de parser/serializer de estado
  (`embedding-reindex-state.ts`), el polling del frontend.
- **Paralelo (no refactor):** `MessageRagReindexService` duplica el bucle
  single-flight/`setImmediate`/`finally`/coalesce/resume de
  `MemoryEmbeddingReindexService` (`memory-embedding-reindex.service.ts:43-181`)
  con su **propia** clave de estado `message_rag_reindex_state` y su **propio**
  DTO. **El scheduler de memoria no se toca**; sus tests (incluida la integración
  de S143 M3) permanecen bit-iguales. Solo se extraen helpers **puros**
  (`coerceState`/`serializeState` parametrizados) si los tests de memoria pin el
  shape serializado exacto; en caso de duda, duplicar.
- **Cableado en `ConfigureEmbeddingUseCase`:** al detectar cambio de target (o
  activación del RAG con backfill pendiente), escribe `embeddings_reindex_state`
  **y** `message_rag_reindex_state` como `pending` en el **mismo `setMany`**
  (eco de S143 M3), y `onTargetChanged` lanza `memoryEmbeddingReindex.schedule()`
  **y** `messageRagReindex.schedule()` (este último solo si el RAG está
  efectivamente activo). `onTargetCleared` llama a `cancel()` de ambos y deja
  ambos estados `idle`.
- **Matriz 409 (solo cuando el target efectivo es `remote` y hay backfill
  pendiente):**
  1. target sin cambios → no reindex, no 409 (aunque sea remoto) [S146 paridad].
  2. target → local → reindex de memoria (+ mensajes si RAG on) sin 409.
  3. target → remoto, RAG off → 409 de memoria `REMOTE_REINDEX_CONFIRMATION_REQUIRED`
     (S146 intacto).
  4. target → remoto, RAG on, `confirmRemoteReindex` false → 409 de memoria
     primero.
  5. target → remoto, RAG on, `confirmRemoteReindex` true pero
     `confirmRemoteMessageRag` false → 409 de mensajes
     `REMOTE_MESSAGE_RAG_CONFIRMATION_REQUIRED` con `details.pendingMessages`.
  6. ambos flags (o RAG off) → 200 + ambos `pending`.
  7. activar RAG (flag false→true) con target remoto y backfill pendiente → 409
     de mensajes (la memoria no reindexa: target sin cambios).
  8. activar RAG sin target (`provider: null`) → flag persistido, efectivo off,
     sin backfill, sin 409.
  9. target limpiado (`provider: null`) → ambos estados `idle`, ambos cancelados,
     chunks conservados.
  10. desactivar RAG → flag persistido, chunks conservados, reindex de mensajes
      cancelado → `idle`.
  - **Conteo `pendingMessages`** (solo en el camino que responderá 409): una
    consulta agregada (`countStatusGlobal` de mensajes, variante `dimension:
    null`) sin N+1, con el scope in-scope de §9 (`length(content) ≥ 32`). Es una
    **cota superior** (el SQL no aplica el strip de OOC, así que mensajes
    OOC-only largos se cuentan aunque luego produzcan cero chunks): sobreavisa,
    nunca infra.

#### 6. Retrieval (query)

- **Dónde corre (fuente de verdad única):** el RAG de mensajes se ejecuta en
  `ConversationContextLoader.load` (`conversation-context-loader.service.ts`),
  igual que el retrieval híbrido de memoria (`:199-216`), de modo que **send y
  preview comparten la misma selección** (la regla documentada del loader: "the
  preview and the real send go through it so their selection cannot drift"). El
  resultado (`recalledExcerpts`, `selection`, `budget`, `tokens`) viaja en el
  resultado del load y se consume desde `ChatEngine.prepareContext` **y**
  `GetPromptContextUseCase` (ver §7).
- **Señal:** el mensaje pendiente de usuario, o el último usuario del historial
  si no hay pendiente (paridad S136,
  `conversation-context-loader.service.ts:174-189`). **Si la query está vacía o
  es demasiado corta (< 8 chars), se salta la query de embedding** y no
  hay sección.
- **Query embedding con deadline duro ~1s.** El perfil `interactive` de S146 solo
  acota las **esperas entre reintentos**, no la petición en vuelo (el timeout del
  proveedor es ~120s). El RAG de mensajes envuelve `embedQuery` en un **race con
  deadline ~1000ms** (`Promise.race([embedQuery(...), timeout → null])`); un
  resultado tardío se ignora y no produce sección. Esto es **adicional** y
  **específico** del RAG de mensajes; no cambia `embedQuery` ni el camino de
  memoria S137. Fallo/deadline → sin sección (fallback bit-igual).
- **Conjunto candidato:** mensajes **persistidos** de la conversación cuyos IDs
  **no** están en los mensajes activos **pre-compactación** (el `loaded.messages`
  = `messagesAfterSummary` + pendientes, menos el excluido) ni en los pendientes,
  y **excluyendo `excludeMessageId`** (regenerate). La exclusión usa el conjunto
  pre-compactación a propósito: la compactación solo **quita** mensajes, nunca
  añade, así que no hay duplicados; se acepta que un mensaje recortado por la
  compactación de este turno se recupere en el turno siguiente (cuando ya no está
  en ventana). Implementación: el servicio consulta los chunks
  conversation+target (indexado), descarta por
  `activeMessageIds ∪ pendingIds ∪ {excludeMessageId}` y carga los mensajes
  candidatos con `findByIds` (bulk) para reconstruir texto/posición/rol. Sin
  summary y con toda la historia en ventana → candidatos vacíos → no-op natural.
  - **Regla de duplicado contra el resumen:** un chunk (o el mensaje completo si
    es de un solo chunk) cuyo texto **normalizado** (minúsculas, NFD sin acentos,
    espacios colapsados — reutilizar `normalizeMemoryText` de S136 o un helper
    equivalente en shared) es **substring** del contenido normalizado del resumen
    actual se excluye con `reason: "duplicate"`. Es un chequeo léxico barato, no
    semántico; el detalle ausente del resumen **no** es substring, así que el
    eval "detalle fuera del resumen" sigue pasando.
- **Scoring:** coseno `query · chunk` (L2-normalizados). Solo filas con
  `provider`/`model`/`dimension` = target activo y `text_hash` coincidente; hash
  desactualizado o target distinto → motivo `stale` en la selección (no puntúa).
  Umbral nuevo **solo para chunks** (`MESSAGE_RAG_THRESHOLD = 0.55` en shared).
  (La regla exacta de qué cuenta `indexed`/`missing` en los contadores está en
  §9 y se aplica aquí de forma consistente.)
- **Orden/dedup:** score desc, `message_id` asc (estable). **Cap 1 chunk por
  mensaje** en la selección final (fase 1). Candidatos acotados (top
  `MESSAGE_RAG_CANDIDATE_CAP = 500` chunks **por score desc** antes de
  presupuestar; ver el riesgo del cap en `## Riesgos`).
- **Presupuesto:** `MESSAGE_RAG_BUDGET = { ratio: 0.10, min: 256, max: 2048,
  fallback: 512 }` (constante independiente; **no** en `CONTEXT_POLICIES` ni en
  `resolveContextBudget`). La sección se recorta a ese presupuesto; lo que no
  cabe se omite como `budget`. Medición: sección renderizada en `en` y `es`
  (`Math.max`) con el `countText` inyectado (tokenizer S139) si existe, si no
  `estimateTextTokens` (espejo `renderMemoryTokens`,
  `memory-retrieval.service.ts:247-257`).
- **Fallo/desactivado/sin vectores/query corta:** sin sección RAG; prompt,
  selección de memoria y manifiesto **bit-iguales** al baseline (regresión).

#### 7. Presupuesto, compactación y preview (la sección `recalled` se tiene en cuenta)

- **Flujo:** el RAG se ejecuta en `ConversationContextLoader.load` (§6) y los
  fragmentos recuperados se propagan a **ambos** consumidores del loader:
  - `ChatEngine.prepareContext` (`chat-engine.service.ts:156-272`): añade
    `loaded.recalledExcerpts` a `compactionInput` y al input de
    `ContextCompiler.compile`.
  - `GetPromptContextUseCase` (`get-prompt-context.use-case.ts:45-87`): añade
    `loaded.recalledExcerpts` al `needsCompaction` y a `ContextCompiler.compile`.
  Así **preview y send comparten los mismos fragmentos y el mismo manifiesto**
  (sin drift entre ambos caminos).
- **`ContextCompactionService`** (`needsCompaction`, `compact`, `buildContext`) y
  **`ContextCompiler`** reciben un campo nuevo aditivo `recalledExcerpts` y lo
  pasan a `PromptContextBuilder.buildWithSections` vía un campo opcional en
  `PromptContextBuildParams` (`recalledExcerpts?: RecalledMessageExcerpt[]`).
  `RecalledMessageExcerpt = { messageId, position, role, chunkIndex, text, score }`
  (interno; lleva texto para render, no es DTO). Con esto `baseTokens`
  (`context-compaction.service.ts:564-598`), el manifiesto (`sections`), el
  preview y la estimación de compactación **incluyen** la sección.
- **No-overflow concreto:** si los fragmentos hacen que el contexto no quepa, se
  **descartan fragmentos por score ascendente** (primero los de menor score) y,
  si aun así no cabe, se **re-ejecuta la compactación sin fragmentos** antes de
  que pueda alcanzarse `CONTEXT_TOO_LARGE`. La compactación **devuelve los
  fragmentos efectivos** (los que realmente se enviaron tras el recorte) para que
  `ContextCompiler`/manifiesto reflejen lo enviado, no lo solicitado. Los
  fragmentos se eliminan primero, nunca los mensajes. El fallback bit-igual (sin
  fragmentos) es siempre alcanzable.
- **`generate-summary` no recibe fragmentos RAG:** el prompt de resumen usa su
  propio retrieval (S138) y queda intacto.
- **Camino desactivado/vacío bit-igual:** sin fragmentos no se añade la sección
  ni el campo `messageRag` al manifiesto (§8), y el prompt/manifiesto son
  idénticos al baseline.

#### 8. Manifest / API / DTO

- **DTO aditivos (formas exactas):**
  - `EmbeddingConfigDTO.messageRag: { enabled: boolean; remoteMessageLimit: number; reindex: MessageRagReindexStateDTO; status: { indexedMessages: number; missingMessages: number } }`.
    `enabled` = efectivo (`embeddings.enabled && flag`); con embeddings
    desactivado devuelve `enabled: false`, `status {0,0}`, `reindex` idle y
    `remoteMessageLimit` con el valor persistido (o default). Rollback: lectores
    antiguos ignoran el campo.
  - `ConfigureEmbeddingInput.messageRag?: { enabled?: boolean; remoteMessageLimit?: number; confirmRemoteMessageRag?: boolean }`.
  - `MessageRagReindexStateDTO` (espejo `EmbeddingReindexStateDTO`,
    `embedding.ts:52-64`): `status: idle|pending|running|completed|failed`,
    `target: EmbeddingReindexTargetDTO | null`, `startedAt`, `finishedAt`,
    `indexed`, `failed`, `missing` (todos en **mensajes**), `errorCode:
    "interrupted"|"provider-unavailable"|"unknown"|null`, `limitReached?`
    (serializa solo cuando `true`; parser tolerante ausente→false; corrupto→idle).
  - `ReindexMessageRagResultDTO: { indexed: number; missing: number; failed: number; limitReached?: boolean }` (mensajes).
  - `ContextManifestDTO.messageRag?: { enabled: boolean; recalled: number; tokens: number; budget: number; selection: MessageRagSelectionDTO[] }`.
  - `MessageRagSelectionDTO = { messageId: string; position: number; chunkIndex: number; included: boolean; score: number; reason: MessageRagSelectionReason }`.
  - `MessageRagSelectionReason = "semantic" | "budget" | "duplicate" | "below-threshold" | "stale"`.
    - `semantic`: incluido (score ≥ umbral).
    - `budget`: por encima del umbral pero recortado por presupuesto (`included: false`).
    - `duplicate`: excluido, texto ya en el resumen/ventana (`included: false`).
    - `below-threshold`: excluido por score < umbral (`included: false`).
    - `stale`: excluido, chunk con hash/target desactualizado (`included: false`).
- **Omission rules (fallback bit-igual):** `ContextManifestDTO.messageRag` se
  omite por completo y la sección `recalled` no aparece en `sections` cuando el
  RAG está desactivado, no hay vectores, el proveedor falla, la query es corta o
  no hay candidatos. Así el manifiesto es bit-igual al baseline en esos caminos.
- **Errores:** `RemoteMessageRagConfirmationRequiredError extends DomainError`
  con `code: "REMOTE_MESSAGE_RAG_CONFIRMATION_REQUIRED"`, status 409,
  `details = { pendingMessages: number }`; `error-handler` emite
  `{ error: { code, message, details? } }` (espejo S146). `DomainError.details?`
  ya existe.
- **Settings keys:** `embeddings_message_rag_enabled` (`"true"|"false"`,
  default `"false"`), `embeddings_message_rag_remote_limit` (`1..10000`,
  default `200`), `message_rag_reindex_state` (JSON).
- **Zod (rutas):** `messageRag.enabled: z.boolean()`,
  `messageRag.remoteMessageLimit: z.number().int().min(1).max(10000)`,
  `messageRag.confirmRemoteMessageRag: z.boolean()` (límites importados de
  `shared/lib/message-rag.ts`). Lectura tolerante (corrupto → default, clamp),
  espejo `parseEmbeddingRemoteReindexLimit` (`embedding-config.ts:77-84`).
- **Rutas:** `PUT /api/settings/embeddings` acepta `messageRag.*`;
  `POST /api/settings/embeddings/message-rag/reindex` → `runNow()` devuelve
  `ReindexMessageRagResultDTO`. El contrato de embeddings/memoria queda intacto.
- **Privacidad:** config/estado/selección nunca contienen texto/vectores/keys;
  `PromptContextDTO.systemPrompt` (preview local) sí contiene el texto de los
  fragmentos, igual que hoy contiene memoria/resumen.

#### 9. Puertos y repositorios

- **`MessageRepository.findByIds(ids: string[]): Promise<Message[]>`** (bulk):
  para la relectura condicional del eager, el reindex y la reconstrucción en
  retrieval, sin N+1.
- **Puerto `MessageEmbeddingRepository` (nuevo, `domain/ports/`):**
  - `replaceForMessage(messageId, records: MessageEmbeddingWrite[]): Promise<void>`
    (delete + insert del set de chunks del mensaje en transacción).
  - `findByMessageIds(messageIds): Promise<MessageEmbeddingRecord[]>`.
  - `listMissingMessagesForConversation(conversationId, target): Promise<string[]>`.
  - `findChunksForConversation(conversationId, target): Promise<MessageEmbeddingRecord[]>`.
  - `countStatus(conversationId, target): Promise<{ indexedMessages: number; missingMessages: number }>`.
  - `countStatusGlobal(target): Promise<{ indexedMessages: number; missingMessages: number }>`.
  - `deleteByMessageIds(messageIds): Promise<void>`.
- **Semántica `countStatus`/`countStatusGlobal` (regla única, usada en §6/§9/§10
  y en los criterios de forma consistente):**
  - **Scope (in-scope) =** mensajes con `length(content) ≥ 32` (predicado SQL
    sobre el contenido **crudo**; proxy barato de elegibilidad, no aplica el
    strip de OOC en SQL).
  - `indexedMessages` = mensajes in-scope con ≥1 chunk cuya fila coincide en
    `provider`/`model`/`dimension` con el target. **La staleness por `text_hash`
    NO entra en el conteo** (paridad de memoria): una fila con target válido
    cuenta `indexed` aunque su texto haya cambiado; el reindex la repara y el
    retrieval la marca `stale`.
  - `missingMessages` = in-scope − indexedMessages.
  - **Elegibilidad real (chunk-time):** al embeker, un mensaje cuyo contenido
    limpio tras OOC sea < 32 chars produce **cero chunks** y se considera
    **resuelto** (no `failed`, no re-encolado). El `missing` del **reindex**
    (`ReindexMessageRagResultDTO.missing` / `MessageRagReindexStateDTO.missing`)
    se calcula en JS como `in-scope − (mensajes con chunks válidos + resueltos)`
    y **alcanza 0**. El `status` de config usa el agregado SQL y puede
    sobre-reportar `missingMessages` para mensajes OOC-only largos hasta que un
    reindex los resuelva; se documenta como aproximación (la cifra autoritativa
    "falta por embeker" es `messageRag.reindex.missing`).
  - `pendingMessages` (409) = el mismo agregado SQL (variante `dimension: null`),
    **cota superior** (el SQL no puede strip de OOC/longitud): sobreavisa, nunca
    infra.
- **Query performance test:** `message-embedding-query-performance.test.ts`
  (espejo de `query-performance.test.ts`): agregado en una consulta, sin N+1,
  índice `(conversation_id, provider, model, dimension)` usado.
- **Ubicación del chunker/hash:** `shared/lib/message-rag.ts` = constantes
  (`MESSAGE_RAG_BUDGET`, `MESSAGE_RAG_THRESHOLD`, `MESSAGE_RAG_REMOTE_LIMIT`,
  `MESSAGE_RAG_VERSION`, `clampMessageRagRemoteLimit`) + chunker puro (usa
  `estimateTextTokens` + `parseOoc`, ambos shared puros). El sha256 (runtime
  `node:crypto`) vive en el servicio backend `message-rag.service.ts`, no en
  shared.

#### 10. Tope remoto y contadores

- **Unidades = mensajes.** `remoteMessageLimit` (default 200) y los contadores del
  run (`indexed`/`failed`/`missing`/`limitReached`) van en **mensajes**. El
  estado de salud del índice (`status.indexedMessages`/`missingMessages`) también
  en mensajes. La contabilidad de chunks es interna.
- **Qué cuenta como pendiente:** `missing`/`limitReached` se refieren a mensajes
  **in-scope** (§9) que aún carecen de un set de chunks válido para el target;
  los mensajes de cero chunks (OOC/short) se resuelven (no cuentan pendiente),
  de modo que `missing` alcanza 0 y `limitReached` solo acota pendientes reales.
- **Batching:** lotes de p. ej. 32 mensajes; cada mensaje se expande a sus chunks
  y se embebe como un lote de textos (el adaptador ya acepta `texts[]`).
- **Truncado exacto:** `processed = indexed + failed`; el run para cuando
  `processed ≥ limit`; el último lote se trunca a `limit - processed` mensajes.
  Un mensaje se procesa **atómico** (todos sus chunks, o `failed`). Se corta
  también el bucle exterior de conversaciones. `limitReached: true` solo si el
  tope impidió procesar pendientes.
- **Cap de chunks por mensaje (§2)** acota los vectores por mensaje largo, de
  modo que `200 mensajes` no degenera en un número ilimitado de vectores.

#### 11. UI

- **Sección Embeddings (`embedding-settings.tsx`, hoy 467 líneas):** toggle "RAG
  de mensajes", input de tope remoto, estado de reindex
  (`pending/running/completed/failed` + `limitReached`) y botón "Reindexar".
  Para no superar 500 líneas, extraer en `components/provider/`:
  `message-rag-settings.tsx` (toggle + tope), `message-rag-reindex-status.tsx`
  (estado), `message-rag-confirm-dialog.tsx` (o reutilizar
  `embedding-remote-confirm-dialog.tsx` parametrizado) y
  `use-message-rag-polling.ts` (o ampliar `use-embedding-reindex-polling.ts`).
  Consumen `config.messageRag`.
- **Vista de contexto (`context-manifest-view.tsx`):** renderiza
  `manifest.messageRag` (fragmentos recordados con posición/rol, score, motivo,
  recorte por presupuesto, staleness) y la línea de presupuesto de la sección
  `recalled`. El texto de los fragmentos ya se ve en el system prompt
  (`context-preview-dialog.tsx:105-107`). Nota: este preview se abre desde el
  menú del compositor del chat (`message-input.tsx:99-123` → `chat.tsx` →
  `ContextPreviewDialog`), **no** desde Historia.
- **Panel de Historia (`settings-panel.tsx`, sección "resúmenes"):** se añade una
  **tarjeta de solo lectura** del estado del RAG de mensajes — efectivo
  (activado/desactivado), target/modelo efectivo, contadores del reindex
  (`indexed`/`missing`/`limitReached`) y un hint/enlace a Embeddings para
  gestionarlo. Sin mutación ahí (la config vive en Embeddings). Así el estado de
  indexado es visible junto al resto de ajustes de contexto sin duplicar
  controles.
- **i18n en/es (tuteo):** `providers.messageRagHeading/Description/Toggle`,
  `providers.messageRagRemoteLimit`, `providers.messageRagConfirmTitle/Body`
  (con `{count}`), `providers.messageRagLimitReached`,
  `providers.messageRagReindex/Running/Done`, `chat.messageRagSection`,
  `chat.messageRagSelectionTitle`, `chat.messageRagReasonSemantic/Budget/Duplicate/
  BelowThreshold/Stale`, `chat.messageRagBudget`, `prompt.messageRagHint`, y para
  la tarjeta de Historia `settings.messageRagStatusCard/Enabled/Disabled/Missing`.
  Accesibilidad: labels asociados, `aria-live="polite"`, `tabular-nums`, diálogo
  `role="dialog"`/`aria-labelledby`.

### Fuera de alcance

- **RAG sobre lorebooks** (solo mensajes; backlog).
- **Reranking con LLM**, memoria entre conversaciones, `sqlite-vec`/ANN/FTS5.
- **Tokenizer (S139), políticas (S138), overrides (S144), umbrales/pesos S136/S137.**
- **Cambios en `resolveContextBudget`/`CONTEXT_POLICIES`:** el presupuesto RAG es
  una constante aparte.
- **Dedup semántico contra el resumen** (solo el substring léxico barato de §6;
  el rerank/dedup semántico queda diferido).
- **GC de chunks huérfanos** (cascade ya limpia al borrar conversaciones/mensajes;
  chunks stale se reparan por re-embed; purga proactiva diferida).
- **Ventana temporal de llamadas por tiempo** (rate-limit): sigue diferida
  (S146). El tope remoto por mensajes + confirmación acotan el gasto por run.
- **Vista de gestión/mutación del RAG en Historia** (solo hay una tarjeta de
  estado de solo lectura, §11; la configuración vive en Embeddings).
- **Nuevas dependencias, migración de `memory_embeddings`, `EXPORT_SCHEMA_VERSION`,
  bump/tag/release.**

### Decisiones confirmadas (2026-12-20)

Confirmadas por el usuario vía `ask` el 2026-12-20 (recomendación + racional
en una línea). El RFC sigue en `Draft` hasta la aprobación formal.

| # | Decisión | Resuelto | Racional |
| - | -------- | -------- | -------- |
| 1 | Toggle propio vs compartido | **Propio** (`embeddings_message_rag_enabled`) | Indexar mensajes tiene volumen/coste ≫ memoria; consentimiento específico |
| 2 | Defaults de chunking | **256 tokens / sin overlap / mín. 16 tokens / mín. 32 chars / cap 8 chunks** | Mensajes cortos de roleplay; overlap y tokenizer real aportan complejidad sin beneficio |
| 3 | Ratio presupuesto RAG | **0.10 / 256–2048** | Coherente con los caps de S138 sin tocar sus políticas |
| 4 | Unidades/default del tope remoto | **Mensajes / 200** | Legible; el cap de chunks por mensaje acota los vectores |
| 5 | Fusión semántica vs léxica | **Semántica pura** | No toca S136/S137; fallback = sin sección |
| 6 | Roles indexados | **Ambos (`user`+`assistant`)** | El detalle recuperable puede haberlo dicho cualquiera |
| 7 | Desactivar conserva vs purga vectores | **Conservar** | Coherente con S142; GC diferido |
| 8 | Activar RAG sin target activo | **Guardar flag; efectivo off** (400 descartado) | Es una preferencia; evita un estado "habilitado pero roto" |
| 9 | Presentación como sección del system prompt vs insertar en historial | **Sección propia** | Aditiva; no rompe orden/frontera OOC/manifiesto |
| 10 | Scheduler paralelo vs generalizar | **Paralelo** | El scheduler de memoria está pinado por S142/S143; no arriesgar su contrato |
| 11 | Constantes calibrables (deadline ~1000 ms, umbral 0.55, cap 500 por score desc) | **Calibrar en eval** | Punto de partida; se ajustan con la eval determinista sin tocar umbrales S136/S137 |

### Riesgos

| Riesgo | Prob. | Impacto | Mitigación |
| ------ | ----- | ------- | ---------- |
| Activar RAG reenvía texto de mensajes a target remoto sin consentimiento claro | Media | Alto | Toggle off por defecto + 409 `REMOTE_MESSAGE_RAG_CONFIRMATION_REQUIRED` + aviso de privacidad + tope por run |
| Backfill remoto de todas las conversaciones es caro | Media | Alto | Tope por run (200 mensajes, `limitReached` + continuar), lotes, cancelación, resume; nunca bloquea el send |
| La query de embedding enlentece el send (timeout del proveedor ~120s) | Media | Alto | Deadline duro ~1s (race/abort, tardío ignorado); query corta se salta; backfill/reindex fire-and-forget |
| El system prompt crece y dispara compactación antes (percibido como regresión) | Media | Medio | Presupuesto acotado; la compactación y el preview **incluyen** la sección; se recortan/descartan fragmentos antes de `CONTEXT_TOO_LARGE`; fallback bit-igual |
| Race create/edit/cycle persiste vector de contenido anterior | Media | Medio | Escritura condicional por `text_hash` (releer bulk + descartar); `replaceForMessage` reemplaza el set; `text_hash` como última defensa |
| Regresión S136/S137/S142/S144 por tocar loader/compiler/compactación | Media | Alto | Sección aditiva opt-in; con RAG off el resultado es bit-igual (paridad); scheduler de memoria intacto |
| Divergencia chunk reconstruido vs embebido (offsets sobre contenido limpio) | Baja | Medio | Una única función pura de limpieza+chunking compartida; `text_hash` versionado (`MESSAGE_RAG_VERSION`) invalida drift |
| Chunks viejos residuales al re-embedar un mensaje que encogió | Media | Medio | `replaceForMessage` (delete+insert transaccional) en el flujo de escritura condicional |
| Confirmación/tope de mensajes confundidos con los de memoria | Baja | Bajo | Código/campo distintos (`REMOTE_MESSAGE_RAG_CONFIRMATION_REQUIRED`, `pendingMessages`); estado/DTO separados |
| Scheduler paralelo con bugs de single-flight/resume | Media | Medio | Reutiliza los patrones S142/S143 probados (`setImmediate`, `finally`, coalesce, resume); integración con SQLite temporal |
| Cap de candidatos (500 chunks) pierde un detalle relevante en conversaciones muy largas | Media | Medio | El cap se aplica **por score desc** (no por antigüedad), maximizando relevancia; `MESSAGE_RAG_CANDIDATE_CAP` es una constante calibrable; un fixture de conversación larga en eval mide el recall en el cap |

## Plan de eval

**Obligatorio:** cambia el contenido del prompt (inyecta fragmentos) y la
latencia del send.

- **Fixtures (sin red):** reutilizar/extender `deterministic-embedding.ts` (fake
  determinista, dimensión 8, clústeres de sinónimos). Nuevo
  `evals/fixtures/message-rag.ts` con conversaciones largas donde **un detalle
  distintivo vive fuera de la ventana final** (historia resumida o recortada por
  compactación) y **no aparece en el texto del resumen**; más ruido irrelevante.
  Sinónimos/paráfrasis para que el léxico falle por diseño (espejo S137).
- **Escenarios:**
  1. Paráfrasis pura del detalle fuera de ventana → RAG lo recupera (recall).
  2. Sinonimia parcial + ruido → no inyecta irrelevantes por encima del umbral.
  3. Presupuesto con más candidatos que tokens → recorta sin romper orden;
     `tokens ≤ budget`.
  4. Dedup/exclusión: mensajes en la ventana activa/pendiente y `excludeMessageId`
     no se recuperan; texto ya presente en el resumen → `duplicate`; 1 chunk por
     mensaje.
  5. Fallback bit-igual: RAG off / sin vectores / proveedor falla / query corta →
     prompt + manifiesto **idénticos** al baseline (0 diffs).
  6. Target change/invalidación/backfill: cambiar provider/modelo invalida
     (hash/target) y el backfill reconstruye; import/branch dejan chunks
     faltantes y el lazy/backfill los cubre.
  7. **Ciclo de vida:** edit (hash invalida → re-embed), cycle-alternative
     (contenido mostrado cambia → invalida), delete (cascade), rewind
     (`deleteAfterPosition` cascade), branch/import (IDs nuevos → backfill),
     summary-dedup, no-summary no-op (candidatos vacíos).
  8. **Privacidad sentinel:** asserts de que logs/estado/DTO no contienen texto
     de mensaje/chunk, vector ni API key (strings sentinel).
  9. **Matriz settings/toggle/proveedor:** toggle off, embeddings off, proveedor
     fallando, sin vectores → fallback bit-igual.
  10. No regresión: S136/S137 (`memory-vector-retrieval.eval.test.ts`),
      `context-policy`/`context-overrides` (S138/S144) y target-change S142
      verdes sin cambios.
  11. **Cap de candidatos y recorte por overflow:** conversación muy larga con
      >500 chunks candidatos → el cap (score desc) y el recorte por overflow
      (fragmentos descartados por score ascendente) no degradan el recall del
      detalle etiquetado; orden estable entre dos ejecuciones.
- **Métricas:** recall de fragmentos relevantes etiquetados, irrelevantes
  incluidos, `tokens` vs `budget` (nunca superado), overflow total (0),
  determinismo (dos ejecuciones), latencia del pipeline RAG (informativa),
  deadline de query (la query tardía no produce sección), y orden antes del cap
  de candidatos (score desc).
- **Baseline:** comportamiento actual sin RAG (prompt/manifiesto S138/S139/S144).
  El recall del detalle fuera de ventana es ~0 hoy.
- **Umbral:** recall ≥ 0,8 en paráfrasis; irrelevantes ≤ 0,2; presupuesto nunca
  superado; fallback bit-igual (0 diffs); determinismo; sin regresión. Se
  recalibran `MESSAGE_RAG_THRESHOLD`/`MESSAGE_RAG_BUDGET` si hace falta (sin
  tocar umbrales S136/S137).
- **Comandos:** `pnpm --filter @workspace/backend eval`;
  `pnpm --filter @workspace/backend exec vitest run
  src/infrastructure/database/migrations/migration-0025.test.ts` y las suites
  nuevas de chunker/repo/reindex/retrieval/query-performance.

## Criterios de aceptación

- [x] `shared/lib/message-rag.ts` (puro) expone `MESSAGE_RAG_BUDGET`,
      `MESSAGE_RAG_THRESHOLD`, `MESSAGE_RAG_REMOTE_LIMIT`, `MESSAGE_RAG_VERSION`,
      `clampMessageRagRemoteLimit` y el chunker puro (offsets) compartido por
      indexado y retrieval (sin `node:crypto`).
- [x] Migración aditiva `0025_message_embeddings` con `message_embeddings`
      (PK `(message_id, chunk_index)`, FK cascade a `messages` y `conversations`,
      índice `(conversation_id, provider, model, dimension)`, vector BLOB,
      `text_hash`, offsets) + snapshot/journal + test; sin `EXPORT_SCHEMA_VERSION`,
      sin rebuild, sin dependencias.
- [x] Puerto `MessageEmbeddingRepository` con `replaceForMessage` (delete+insert
      transaccional), `findByMessageIds`, `listMissingMessagesForConversation`,
      `findChunksForConversation`, `countStatus`/`countStatusGlobal` (una
      consulta, unidades en mensajes), `deleteByMessageIds`; Drizzle sin N+1.
- [x] `MessageRepository.findByIds` (bulk) usado por eager/reindex/retrieval sin
      N+1.
- [x] Semántica de contadores coherente (§9): `indexedMessages`/`missingMessages`
      sobre mensajes in-scope (`length(content) ≥ 32`) por target
      (provider/model/dimension), sin contar hash-stale; mensajes de cero chunks
      se resuelven; `reindex.missing` alcanza 0; `status` SQL es aproximación
      documentada y `pendingMessages` (409) es cota superior.
- [x] Servicio de mensajes: indexa contenido mostrado con OOC quitado, mínimo de
      longitud, 1 chunk por mensaje corto / split + cap en largos, sin overlap,
      sin duplicar texto; `text_hash` versionado; escritura condicional
      (releer + descartar) y `replaceForMessage` en eager y reindex.
- [x] Indexado incremental best-effort en send/continue/regenerate/edit/
      cycle-alternative (fire-and-forget); delete/rewind por cascade; branch/
      import por lazy/backfill; proveedor caído → sin vector y sin excepción.
- [x] Query embedding con deadline duro ~1s (race/abort, tardío ignorado); query
      vacía/corta se salta; no se toca `embedQuery` ni el camino de memoria S137.
- [x] `MessageRagReindexService` (paralelo) con single-flight, `setImmediate`,
      `finally`, cancelación entre lotes, coalesce, resume `pending`/`running`,
      estado `message_rag_reindex_state`, `limitReached`; el scheduler de memoria
      queda intacto (tests bit-iguales).
- [x] PUT: ambos estados `pending` escritos en el mismo `setMany`; `onTargetChanged`
      programa ambos (RAG si activo), `onTargetCleared` cancela ambos; matriz 409
      exacta (§5) con `REMOTE_MESSAGE_RAG_CONFIRMATION_REQUIRED` +
      `details.pendingMessages` (conteo agregado, cota superior, sin N+1); tope
      remoto por mensajes con truncado exacto (`indexed+failed ≤ limit`).
- [x] Retrieval (en el loader, fuente única send+preview): señal
      pendiente/último usuario (paridad S136); candidatos = persistidos fuera de
      los mensajes activos pre-compactación + pendientes + `excludeMessageId`;
      summary-dedup léxico (`duplicate`); coseno con umbral propio; 1 chunk por
      mensaje; top-K por score; presupuesto `MESSAGE_RAG_BUDGET` nunca superado
      (medido en en/es con `countText` si existe).
- [x] Compactación y preview incluyen la sección `recalled` (campo aditivo en
      `PromptContextBuildParams` y paso por `ContextCompactionService`/
      `ContextCompiler`); `baseTokens`, manifiesto y `get-prompt-context` la
      cuentan; los fragmentos se recortan/descartan por score y se re-ejecuta la
      compactación sin fragmentos antes de `CONTEXT_TOO_LARGE`; la compactación
      devuelve los fragmentos efectivos; `generate-summary` no recibe fragmentos
      RAG; send y preview comparten la misma selección (sin drift).
- [x] Presentación: sección `recalled` tras `summary`, antes de `proposals`; sin
      tocar `resolveContextBudget`/overrides; overflow=0.
- [x] Con RAG off/sin vectores/proveedor fallando/query corta, prompt, selección
      de memoria y manifiesto son **bit-iguales** al baseline (regresión
      S136/S137/S142/S144); `messageRag` y sección `recalled` se omiten.
- [x] DTO/API aditivos (`EmbeddingConfigDTO.messageRag`,
      `ConfigureEmbeddingInput.messageRag`, `MessageRagReindexStateDTO`,
      `ReindexMessageRagResultDTO`, `ContextManifestDTO.messageRag` +
      `MessageRagSelectionDTO.included` + sección `recalled`,
      `POST /api/settings/embeddings/message-rag/reindex`); sin texto/vector/key
      en DTO/estado/logs (sentinel).
- [x] UI: toggle/tope/estado/polling/confirmación en Embeddings (subcomponentes
      extraídos, `embedding-settings.tsx` < 500 líneas); selección RAG + budget
      en el preview (abierto desde el compositor del chat); tarjeta de estado de
      solo lectura en Historia (sin mutación); i18n en/es tuteo; accesible.
- [x] Eval de message-RAG en verde (recall ≥ 0,8, irrelevantes ≤ 0,2, presupuesto,
      fallback bit-igual, determinismo, ciclo de vida, privacidad sentinel) y sin
      regresión en S136/S137/S142/S144.
- [x] `pnpm check`, tests backend/frontend, `pnpm build`, `pnpm audit --prod` y
      `pnpm eval` en verde; `CHANGELOG` bajo `[Unreleased]` en inglés (solo al
      implementar); sin bump/tag/release.

## Red tests

- **Comandos:**
  - Backend dirigido (19 archivos): `pnpm --filter @workspace/backend exec vitest run --reporter=dot src/application/services/embedding/message-rag.test.ts src/application/services/embedding/message-rag.service.test.ts src/application/services/embedding/message-rag-reindex.service.test.ts src/application/services/embedding/message-rag-reindex-state.test.ts src/application/services/message-rag-retrieval.service.test.ts src/infrastructure/database/migrations/migration-0025.test.ts src/infrastructure/adapters/secondary/drizzle/repositories/drizzle-message-embedding.repository.test.ts src/infrastructure/adapters/secondary/drizzle/repositories/drizzle-message-embedding.query-performance.test.ts src/infrastructure/adapters/secondary/drizzle/repositories/drizzle-message.repository.test.ts src/application/use-cases/memory/configure-embedding.use-case.test.ts src/application/use-cases/memory/get-embedding-config.use-case.test.ts src/infrastructure/adapters/primary/routes/settings-embedding.routes.test.ts src/infrastructure/adapters/primary/middlewares/error-handler.test.ts src/application/services/conversation-context-loader.service.test.ts src/application/services/context-compaction.service.test.ts src/application/services/context-compiler.service.test.ts src/application/use-cases/conversation/get-prompt-context.use-case.test.ts src/application/use-cases/conversation/get-prompt-context.parity.test.ts src/application/services/chat-engine.service.test.ts`
  - Backend completo: `pnpm --filter @workspace/backend test -- --reporter=dot`
  - Eval: `pnpm --filter @workspace/backend eval`
  - Frontend dirigido (11 archivos): `pnpm --filter @workspace/frontend exec vitest run --reporter=dot src/components/provider/message-rag-settings.test.tsx src/components/provider/message-rag-reindex-status.test.tsx src/components/provider/message-rag-confirm-dialog.test.tsx src/components/provider/use-message-rag-polling.test.ts src/components/provider/embedding-settings.test.tsx src/components/provider/embedding-settings-message-rag.test.tsx src/components/provider/embedding-guardrails.test.tsx src/components/provider/embedding-remote-confirm-dialog.test.tsx src/components/conversation/context-manifest-view.test.tsx src/components/conversation/settings-panel.test.tsx src/lib/api/embeddings.test.ts`
  - Frontend completo: `pnpm --filter @workspace/frontend exec vitest run --reporter=dot`
  - Arquitectura/diff: `pnpm check:arch && git diff --check`
- **Fallo esperado:** módulos/símbolos y comportamiento S148 aún ausentes: `@workspace/shared/lib/message-rag` (constantes + chunker), `message-rag.service`/`message-rag-reindex.service`/`message-rag-reindex-state`/`message-rag-retrieval.service`, `MessageEmbeddingRepository`, `drizzle-message-embedding.repository`, `MessageRepository.findByIds`, migración `0025`/snapshot/journal, `EmbeddingConfigDTO.messageRag`/`MessageRagReindexStateDTO`/`ReindexMessageRagResultDTO`/`ContextManifestDTO.messageRag`/`RemoteMessageRagConfirmationRequiredError`, `PromptContextBuildParams.recalledExcerpts` y propagación por compactación/compilador; 409/route `POST /api/settings/embeddings/message-rag/reindex`, hooks eager `onMessageChanged`, sección `recalled`, y componentes/hook/i18n/claves frontend (`message-rag-settings`, `message-rag-reindex-status`, `message-rag-confirm-dialog`, `use-message-rag-polling`, claves `providers.messageRag*`, `chat.messageRag*`, `settings.messageRagStatus*`). Fallos legítimos de import/type (`Cannot find module`), símbolo no exportado o aserción de comportamiento ausente; sin errores de sintaxis ni mocks mal definidos.
- **Salida relevante:**
  - Backend dirigido: `Test Files 19 failed (19)` · `Tests 39 failed | 141 passed (180)`.
  - Backend completo: `Test Files 25 failed | 185 passed (210)` · `Tests 45 failed | 1570 passed (1615)`. Todos los fallos son S148 (nuevos o ampliaciones); los tests existentes quedan verdes con mocks/fixtures aditivos (`findByIds`, `messageRag`).
  - Eval: `Test Files 1 failed | 7 passed (8)` · `Tests 150 passed (150)`; solo falla `evals/message-rag.eval.test.ts` (`Cannot find package '@workspace/shared/lib/message-rag'`); las evals S136/S137/S138/S142/S144 (7 archivos / 150 tests) siguen verdes.
  - Frontend dirigido: `Test Files 8 failed | 3 passed (11)` · `Tests 13 failed | 64 passed (77)`.
  - Frontend completo: `Test Files 8 failed | 100 passed (108)` · `Tests 13 failed | 576 passed (589)`.
  - `pnpm check:arch`: 7/7; `git diff --check`: limpio. Typecheck/lint completos quedan pendientes de la implementación (rojo de tipos esperado por símbolos ausentes).
  - Pins verdes esperados: MIG2 (`memory_embeddings`/`EXPORT_SCHEMA_VERSION` intactos), EAG2/EAG3 (cascade/sin eager en delete/rewind/branch/import), PCT3 (fallback/omisión), CFG3 (memoria 409 primero / target sin cambios) y PRV1 sin campos nuevos; eval S136/S137/S138/S142/S144 sin cambios.

## Decisiones

Implementación fiel al RFC aprobado; decisiones y detalles no obvios observados
en el diff y en el review:

- **Chunker puro compartido, sin cripto en `shared/`.**
  `packages/shared/src/lib/message-rag.ts` expone las constantes
  (`MESSAGE_RAG_BUDGET`, `MESSAGE_RAG_THRESHOLD`, `MESSAGE_RAG_REMOTE_LIMIT`,
  `MESSAGE_RAG_VERSION`, `MESSAGE_RAG_CANDIDATE_CAP`,
  `clampMessageRagRemoteLimit`) y `chunkMessageText`, determinista, sin overlap
  y sin `node:crypto`: limpia OOC con `parseOoc`, exige ≥ 32 chars limpios,
  agrupa por líneas hasta ~256 tokens, descarta un residuo final < 16 tokens y
  corta a 8 chunks. El `sha256` versionado
  (`MESSAGE_RAG_VERSION + "\n" + chunkText`) vive en
  `application/services/embedding/message-rag.service.ts`; los offsets son
  sobre el contenido limpio y permiten reconstruir el texto sin duplicarlo.
- **Migración aditiva `0025_message_embeddings`.** Crea `message_embeddings` con
  PK `(message_id, chunk_index)`, FK cascade a `messages` y `conversations`,
  índice `(conversation_id, provider, model, dimension)`, vector BLOB,
  `text_hash` y offsets; snapshot y journal generados. No almacena texto de
  mensaje, no toca `memory_embeddings` y no cambia `EXPORT_SCHEMA_VERSION` (= 1)
  ni export/import.
- **Servicio de indexado con escritura condicional y reemplazo completo.**
  `MessageRagService` embebe el contenido mostrado tras quitar OOC, propaga
  dimensión/provider/model, relee el mensaje en bulk (`findByIds`) y descarta
  si fue borrado o su contenido cambió mientras el proveedor respondía;
  persiste con `replaceForMessage` (delete + insert transaccional) para
  reemplazar el set completo de chunks. Un mensaje que resuelve a cero chunks
  (OOC-only, corto o editado a vacío) limpia sus chunks previos con
  `replaceForMessage(id, [])` (fix M4); fallo del proveedor devuelve `null` sin
  lanzar y nunca bloquea el guardado.
- **Retrieval en el loader, fuente única send+preview.**
  `MessageRagRetrievalService` se inyecta como dependencia opcional de
  `ConversationContextLoader` y devuelve `recalledExcerpts`, selección,
  presupuesto y tokens en el resultado del `load`, que consumen tanto
  `ChatEngine.prepareContext` como `GetPromptContextUseCase`. Señal = mensaje
  pendiente de usuario o último usuario (paridad S136); query < 8 chars se salta;
  la query de embedding va envuelta en un race con deadline duro de 1000 ms
  (resultado tardío ignorado, sin sección). Candidatos = mensajes persistidos
  fuera de los activos pre-compactación, pendientes y `excludeMessageId`;
  dedupe léxico contra el resumen actual (`duplicate`); coseno con umbral propio
  `MESSAGE_RAG_THRESHOLD = 0.55`; orden score desc / `message_id` asc; cap 500
  candidatos por score desc; 1 chunk por mensaje en la selección; presupuesto
  `MESSAGE_RAG_BUDGET` medido en `en` y `es` (`Math.max`) con `countText` si
  existe. El camino de memoria S137 y `embedQuery` no se tocan.
- **Sección `recalled` integrada en compactación y preview.**
  `PromptContextBuildParams.recalledExcerpts` es aditivo; `ContextCompactionService`
  y `ContextCompiler` lo propagan y la sección `recalled` se renderiza tras
  `summary` y antes de `proposals`. `baseTokens`, manifiesto y
  `get-prompt-context` la cuentan. Sin overflow: se descartan fragmentos por
  score ascendente y, si aun así no cabe, se re-ejecuta la compactación sin
  fragmentos antes de `CONTEXT_TOO_LARGE`; la compactación devuelve los
  fragmentos efectivos y `generate-summary` no recibe fragmentos RAG. Con RAG
  off, sin vectores, proveedor caído o query corta se omite `messageRag` y la
  sección, con prompt/manifiesto bit-iguales al baseline.
- **Scheduler paralelo con gate de consentimiento fail-closed.**
  `MessageRagReindexService` (estado propio `message_rag_reindex_state`,
  `MessageRagReindexStateDTO`) replica single-flight, `setImmediate`, `finally`,
  coalesce, cancelación entre lotes, resume y `limitReached` (serializado solo
  si `true`) sin tocar el scheduler de memoria ni sus tests. El fix M1 añade
  `resolveEnabled?` fail-closed: `resumeOnStartup`, `executeRun` (y por tanto
  `schedule`/`runNow`) no ejecutan nada si el RAG de mensajes no está
  efectivamente activo; el contenedor inyecta `resolveEnabled` leyendo
  `embeddings_message_rag_enabled` y el target efectivo.
- **Configuración, matriz 409 y tope remoto en mensajes.**
  Claves nuevas `embeddings_message_rag_enabled` (default `false`),
  `embeddings_message_rag_remote_limit` (1–10000, default 200) y
  `message_rag_reindex_state`. El PUT escribe ambos estados `pending` en el
  mismo `setMany`; `onTargetChanged` programa memoria y mensajes (mensajes solo
  si está activo), `onTargetCleared`/desactivación cancelan. La matriz 409
  mantiene primero el 409 de memoria de S146 y añade
  `REMOTE_MESSAGE_RAG_CONFIRMATION_REQUIRED` (409,
  `details.pendingMessages`, conteo agregado `dimension: null`, cota superior
  sin N+1). El tope remoto se contabiliza en mensajes con truncado exacto
  (`processed = indexed + failed ≤ limit`). Nueva ruta
  `POST /api/settings/embeddings/message-rag/reindex` devuelve
  `ReindexMessageRagResultDTO`; los DTO de config/manifiesto son aditivos.
- **Indexado eager y lazy best-effort.** Hooks fire-and-forget (no await, sin
  propagar errores) desde send/continue/regenerate/edit/cycle-alternative vía
  un `notifyMessageChanged` cableado en el contenedor; delete/rewind usan
  cascade FK; branch/import no hacen eager y quedan cubiertos por el backfill
  lazy bounded (32 mensajes) cuando el retrieval encuentra cero chunks válidos.
- **Privacidad.** DTO, estado, selección y logs solo exponen
  provider/model/counts/errores/kind/httpStatus/ids; nunca texto de mensaje,
  chunk, vector ni API key. `PromptContextDTO.systemPrompt` sigue siendo el
  único lugar con texto (preview local), como antes.
- **UI extraída y accesible.** Para mantener `embedding-settings.tsx` < 500
  líneas (439) se extrajeron `embedding-settings-header.tsx`,
  `embedding-target-fields.tsx`, `message-rag-section.tsx`,
  `message-rag-settings.tsx`, `message-rag-reindex-status.tsx`,
  `message-rag-confirm-dialog.tsx` y `use-message-rag-polling.ts` (polling 3000
  ms dentro del cap de 4 min). `context-manifest-view.tsx` renderiza selección,
  motivos, score y presupuesto de `messageRag`; Historia añade la tarjeta de
  solo lectura `message-rag-status-card.tsx` con hint a Embeddings. i18n en/es
  con tuteo y atributos accesibles (`role="dialog"`, `aria-labelledby`,
  `aria-describedby`, `aria-live="polite"`, `tabular-nums`).
- **Fixes del review.** M1 (gate `resolveEnabled` en resume/runNow/schedule),
  M2 (`ContextCompiler` emite `messageRag` con selección aunque no haya
  fragmentos incluidos, preservando la omisión en fallback), M4 (limpieza de
  chunks stale al resolver a cero chunks), N1 (comentario del polling), N2
  (clave i18n muerta `prompt.messageRag` eliminada), N3 (tipo muerto
  `MessageRagManifest` eliminado) y N4 (newline final de `_journal.json`
  restaurado). M3 (`deleteByMessageIds` sin uso en producción) se acepta como
  Deferred.

## Verificación

- **Red tests:** backend dirigido 19 archivos / 180 tests (39 failed, 141
  passed); backend completo 210 archivos / 1615 tests (45 failed, 1570 passed);
  eval 8 archivos (1 failed / 7 passed; 150 passed); frontend dirigido 11
  archivos / 77 tests (13 failed, 64 passed); frontend completo 108 archivos /
  589 tests (13 failed, 576 passed); `pnpm check:arch` 7/7 y `git diff --check`
  limpio. Detalle en `## Red tests`.
- **`pnpm --filter @workspace/backend test`:** **210 archivos / 1723 tests
  passed**.
- **`pnpm --filter @workspace/frontend exec vitest run`:** **108 archivos /
  616 tests passed**.
- **`pnpm --filter @workspace/backend eval`:** **8 archivos / 160 tests
  passed** (incluye `message-rag.eval.test.ts` y regresión S136/S137/S138/S142/
  S144).
- **`pnpm check`:** arquitectura (`check:arch`) **7/7**; typecheck **5/5**;
  lint **5/5**.
- **`pnpm build`:** **4/4 tareas** correctas.
- **`pnpm audit --prod`:** `No known vulnerabilities found`.
- **`git diff --check`:** limpio.
- **Release dry-run:** no aplica (sin cambios de `package.json`, lockfile,
  dependencias, módulos nativos ni packaging).
- **Merge / CI:** PR **#201** (`feat/S148-message-rag` → `master`) mergeado vía
  squash en `master` como **`91747d8`** (2026-12-20; rama remota borrada). CI
  `Checks` verde antes del merge (run `50700570729`, 2m4s) y en `master` tras el
  merge (run `50700863572`, 2m10s). Sin prueba manual de navegador registrada.
  No se ha hecho bump de versión, tag ni release.

## Review

- **Estado:** PASS (primera pasada `59df7d3`: PASS WITH NOTES; segunda pasada
  `59df7d3..0b2f33c`: PASS)
- **Informe:** `docs/10-slices/S148-review.md`
- **Bloqueantes resueltos:** ninguno (0 BLOCKER en ambas pasadas). Resueltos en
  la segunda pasada: M1 (gate de consentimiento `resolveEnabled` fail-closed en
  `resumeOnStartup`/`executeRun`/`schedule`), M2 (manifiesto `messageRag` con
  selección sin fragmentos incluidos), M4 (limpieza de chunks stale al encoger a
  cero chunks) y N1–N4 (comentario de polling, clave i18n muerta, tipo muerto,
  newline de `_journal.json`). M3 queda aceptado como Deferred; micro-race
  teórica del borrado incondicional en cero-chunks aceptada como best-effort
  auto-reparable.
- **Auditoría de release:** `docs/10-slices/S148-release.md` — READY WITH
  NOTES → MERGED en `91747d8` (PR #201).

## Deferred

- **M3 — `MessageEmbeddingRepository.deleteByMessageIds` sin uso en
  producción:** implementado y cubierto por tests (integridad del puerto);
  delete/rewind se apoyan en el cascade FK. No bloquea.
- **Micro-race teórica en el borrado de cero chunks:** el borrado de chunks
  cuando un mensaje resuelve a cero chunks es incondicional (sin relectura
  `findByIds` como el flujo condicional); un `embedMessage` retrasado podría
  borrar chunks recién escritos por una edición posterior. Es best-effort, se
  auto-repara con el siguiente eager/reindex y no afecta corrección ni
  seguridad.
- **Cadencia de polling 3000 ms vs 2000 ms del sibling:** aceptada dentro del
  cap de 4 minutos; no hay contrato que fije el intervalo (N1 documentado).
- **`messageRag.reindex` puede quedar `pending` mientras el RAG está off tras un
  cambio de target:** comportamiento del RFC/test; se resuelve al reanudar o
  cancelar. Cosmético (el flag de consentimiento M1 impide ejecutar el reindex).
- **Cap de candidatos 500:** riesgo ya documentado en el RFC; se aplica por
  score desc y es calibrable; el eval de conversación larga mide el recall en el
  cap.
- **Sin release/bump:** los cambios quedan bajo `[Unreleased]`; el bump y la
  release se preparan de forma batcheada con `/release` cuando corresponda.
- Ya fuera de alcance por RFC: RAG de lorebooks, reranking LLM, `sqlite-vec`/
  ANN/FTS5, dedup semántico, GC proactivo de chunks, rate-limit temporal,
  mutación del RAG en Historia.

## Commits

1. `8a6b210` `docs(slice): add S148 message RAG RFC`
2. `5efd6ab` `docs(slice): confirm S148 RFC decisions`
3. `28e3e8f` `docs(slice): approve S148 RFC`
4. `fcdd870` `docs(slice): add S148 test plan`
5. `d0684ce` `test(backend): add S148 message RAG red tests and eval fixtures`
6. `fd74450` `test(frontend): add S148 message RAG red tests`
7. `3c6f533` `docs(slice): record S148 red tests`
8. `3bc6638` `feat(shared): add S148 message RAG contracts and chunker`
9. `8ef9490` `test(backend): reset prepare counter before S148 findByIds assertion`
10. `68cdf98` `feat(backend): add S148 message embedding persistence and migration`
11. `f0441c9` `feat(backend): add S148 message RAG services and reindex scheduler`
12. `ef522e0` `test(backend): fix S148 loader and retrieval test typing`
13. `1de93c9` `feat(backend): integrate S148 message RAG retrieval and prompt section`
14. `2738f26` `test(backend): fix S148 migration guard and sqlite test typings`
15. `d49e141` `feat(backend): add S148 message RAG config, routes and eager indexing`
16. `de98469` `test(frontend): remove unused dialog variable in S148 confirm test`
17. `59df7d3` `feat(frontend): add S148 message RAG settings, status and manifest UI`
18. `7fa7d76` `fix(backend): gate S148 message reindex on enabled and clear stale chunks`
19. `e437e16` `test(backend): cover S148 disabled reindex and empty selection`
20. `ca86450` `chore(shared): remove unused S148 prompt key`
21. `0b2f33c` `chore(frontend): correct S148 polling comment`
22. `bd8724b` `docs(slice): add S148 review report`
23. `fbac790` `docs(slice): update S148 docs and changelog`
24. `91747d8` `feat(embeddings): add opt-in message RAG semantic recall (#201)` (squash merge en `master`)

PR **#201** mergeado vía squash en `master` como **`91747d8`** (2026-12-20; rama
`feat/S148-message-rag` borrada). CI `Checks` verde antes del merge (run
`50700570729`) y en `master` tras el merge (run `50700863572`). Sin bump de
versión (raíz en `1.60.0`), sin tag ni release; la entrada de S148 queda bajo
`[Unreleased]`. El cierre documental se prepara en un PR de solo docs sobre
`docs/S148-closeout` (`docs(slice): mark S148 complete after merge`).
