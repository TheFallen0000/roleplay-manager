# S142 — Fiabilidad de embeddings

**Estado:** Completado
**Inicio:** 2026-12-06
**Fin:** 2026-12-06

> `Draft` → `Aprobado` → `En progreso` → `Completado`.
> Solo el usuario cambia `Draft` a `Aprobado`.

## Descripción

S142 cierra la deuda operativa de S137 (embeddings opt-in/local-first, reindex
manual, fallback léxico) sin ampliar el RAG: reindexado automático en segundo
plano al cambiar el target, estado persistido con reanudación tras reinicio,
escritura condicional por `text_hash` contra la race de create/edit, agregación
de estado en una sola consulta y UI con progreso. Los umbrales y pesos de
S136/S137 no cambian.

## RFC

### Problema

1. **Reindexar es manual y silencioso.** `ConfigureEmbeddingUseCase` detecta el
   cambio de provider/instancia/modelo y limpia `embeddings_dimension`
   (`configure-embedding.use-case.ts:47-81`), pero no dispara nada: hasta que
   el usuario pulsa «Reindexar» en la UI, todo el retrieval degrada a léxico.
   No hay reanudación tras reinicio ni estado visible de ejecución.
2. **Race de create/edit (S137-review hallazgo 6, aceptado).**
   `embedMemoryBestEffort` (`app-container.ts:437-453`) es fire-and-forget:
   un create seguido de un edit inmediato puede persistir el vector de la
   versión anterior. Se auto-cura en retrieval, pero el vector quedaría
   erróneamente «indexado».
3. **Agregación O(2N) (S137-review hallazgo 4, aceptado).**
   `GetEmbeddingConfigUseCase.aggregateStatus()` lista todas las conversaciones
   y llama `countStatus()` por cada una (`get-embedding-config.use-case.ts:112-128`).
   `countStatus()` a su vez ejecuta 2 consultas (lista de memorias +
   `listMissingForConversation`) (`drizzle-memory-embedding.repository.ts:135-151`),
   y `ReindexMemoryEmbeddingsUseCase` lo repite al final por conversación
   (`reindex-memory-embeddings.use-case.ts:133-142`). El mismo `countStatus` de
   dos consultas se usa en el manifiesto del send
   (`conversation-context-loader.service.ts:254`).
4. **`embedTexts()` se traga los errores sin observabilidad**
   (`memory-embedding.service.ts:70-74`): no hay logger de start/progress/failure,
   y el reindex no expone progreso ni cancelación (`execute()` sin `onProgress`/
   `shouldStop`, `reindex-memory-embeddings.use-case.ts:41`).

### Restricciones

- **Hexagonal.** `application/` no importa `infrastructure/`; el nuevo método
  agregado vive en el puerto `EmbeddingRepository` (`domain/ports/`) y su SQL en
  Drizzle (`infrastructure/`). `shared/` puro; comentarios e identificadores en
  inglés; copy solo en i18n (en/es, tuteo).
- **Sin dependencias nuevas** ni extensiones nativas (`sqlite-vec`/ANN fuera).
- **Sin regresiones de S136/S137.** No se tocan `SEMANTIC_WEIGHT`,
  `SEMANTIC_THRESHOLD`, presupuesto, orden ni motivos. El fallback léxico debe
  seguir **bit-igual** cuando no hay embeddings o el proveedor falla.
- **Privacidad.** El state/DTO/logs nunca contienen texto de memoria, título,
  descripción, vector ni API key; solo códigos de error. Vectores derivados no
  viajan en export/import (`EXPORT_SCHEMA_VERSION` no cambia).
- **Sin migración si no es imprescindible.** Con la decisión 3 no hace falta:
  el state vive en `settings`. Si la implementación descubriera que sí, sería
  aditiva y compatible con export/import.
- **Proceso local único** (loopback/Tailscale/LAN opt-in). Sin coordinación
  distribuida multi-proceso; el estado persistido permite reanudar tras reinicio.
- **500 líneas / feature isolation / dead-file** en frontend
  (`embedding-settings.tsx` hoy 371 líneas; si se añade progreso, extraer hook/
  subcomponente en `components/provider/`).
- **Sin red en tests/eval:** proveedor de embeddings fake determinista.

### Opciones consideradas

| Grupo | Opción | Ventajas | Costes | ¿Elegida? |
| ----- | ------ | -------- | ------ | --------- |
| Disparo | A. Job por conversación al cambiar target | Aislamiento, fallos localizados | N jobs coordinados, estado fragmentado, más complejo | No |
| Disparo | B. Reindex solo manual (S137) | Simple, sin background | Deuda actual: degradación léxica invisible | No |
| Disparo | C. Background global single-flight + estado persistido + reanudación + botón manual como reintento | Un único run, sobrevive reinicio, PUT no bloquea | Necesita scheduler + persistencia de estado | **Sí** |
| Race | A. Await/serializar por memoria en el guardado | Orden estricto en proceso | Bloquea o retrasa el guardado; no cubre reinicio ni concurrencia real; choca con best-effort | No |
| Race | B. Cola idempotente persistente | Orden total y reintentos | Migración + cola + worker; sobrediseñado para un proceso local | No |
| Race | C. Migración/flag para invalidar | Sencillo | Migración extra; no resuelve la race por sí solo | No |
| Race | D. Versionado por `text_hash` + escritura condicional (releer y descartar si cambió/borró) | Sin migración; acota eager y reindex; el hash del retrieval sigue de última defensa | Una relectura extra por escritura (en lote en el reindex) | **Sí** |
| Estado | A. Tabla nueva | Tipado/consultable | Migración; el estado es efímero y no viaja en export | No |
| Estado | B. Memoria volátil | Trivial | Se pierde al reiniciar | No |
| Estado | C. `settings` JSON (`embeddings_reindex_state`) | Persistente, sin migración, no viaja en export/import | Parse/validación de JSON corrupto | **Sí** |
| Opt-in | A. Flag extra, default off | Conservador con coste/privacidad | Reintroduce la deuda por defecto | No |
| Opt-in | B. Flag extra, default on | Permite desactivar el gasto automático | Segunda palanca incoherente con `enabled`; setting/UI/tests extra | No |
| Opt-in | C. Seguir la config de embeddings | Un único interruptor; cierra la deuda | Reindex remoto automático implica coste/privacidad (ya opt-in) | **Sí** |
| Agregación | A. O(2N) actual | Ya funciona | 2N consultas en ajustes; `countStatus` además hace 2 por conversación | No |
| Agregación | B. `countStatusGlobal(target)` en 1 consulta + `countStatus` a 1 consulta | Menos roundtrips; el reindex usa el global al final | SQL agregado con LEFT JOIN/COUNT/SUM CASE | **Sí** |

### Decisión

- **Disparo: background global.** El PUT responde ya con `reindex.status:
  pending`; un único job en segundo plano reindexa por lotes de 16 con estado
  persistido, reanudación tras reinicio y el botón manual como reintento. Nada
  de un job por conversación ni de depender solo del reindex manual.
- **Race create/edit: versionado por `text_hash` + escritura condicional.**
  Antes de persistir (eager y reindex), releer la memoria actual y descartar el
  vector si el texto cambió o la memoria se borró. El guard eager vive en el
  servicio/coordinador al que se inyecta `MemoryRepository`; el reindex relee en
  lote (`MemoryRepository.findByIds(ids)` nuevo en el puerto, o recarga de la
  conversación) para no introducir N+1. Sin cola persistente ni migración. El
  chequeo de `text_hash` en retrieval sigue siendo la última defensa.
- **Estado/progreso: `settings` como JSON** (clave `embeddings_reindex_state`).
  Sobrevive reinicio, no exige migración y no viaja en export/import de
  personajes. El JSON no contiene texto, vectores ni claves.
- **Opt-in: sigue la config de embeddings, sin flag extra.** Si embeddings está
  activo, cambiar provider/instancia/modelo reindexa solo. Si se desactiva,
  cancela/no arranca y deja `idle`.
- **Agregación:** nuevo `EmbeddingRepository.countStatusGlobal(target)` con una
  sola consulta agregada (LEFT JOIN `memories`/`memory_embeddings` + COUNT/SUM
  CASE; con `dimension === null`, todas missing sin join).
  `GetEmbeddingConfigUseCase` deja de depender de `ConversationRepository`.
  `countStatus(conversationId, target)` se refactoriza a una sola consulta
  (hoy 2) porque se usa en el manifiesto del send
  (`conversation-context-loader.service.ts:254`). Contrato `status:
  {indexed, missing}` y semánticas intactos (fila con provider/model/dimension
  activos; el hash stale lo cubre el reindex). El reindex usa `countStatusGlobal`
  una vez al final en vez de `countStatus` por conversación.
- **DTO/state aditivo.** `EmbeddingConfigDTO` gana un campo obligatorio
  `reindex: EmbeddingReindexStateDTO`; los campos existentes (`enabled`,
  provider, `models`, `hasApiKey`, `dimension`, `status.indexed/missing`) no
  cambian. Forma exacta:

  ```ts
  interface EmbeddingReindexStateDTO {
    status: "idle" | "pending" | "running" | "completed" | "failed"
    target: {
      provider: ProviderId
      providerInstanceId: string | null
      model: string
    } | null
    startedAt: string | null
    finishedAt: string | null
    indexed: number
    failed: number
    /** Memorias sin vector válido al terminar; null mientras corre. */
    missing: number | null
    errorCode: "interrupted" | "provider-unavailable" | "unknown" | null
  }
  ```

  `EmbeddingConfigDTO.status` conserva `indexed`/`missing`; `failed` vive en
  `reindex` porque es un resultado de ejecución, no un estado persistente por
  memoria. `completed` significa que el bucle terminó, aunque `failed > 0`
  (fallos por memoria, contados y reintentables); `failed` es un aborto
  inesperado o una interrupción al arrancar. Si el proveedor falla en todos los
  lotes, el run termina `completed` con `failed = N` y
  `errorCode: "provider-unavailable"`; si hay fallos parciales, `failed > 0` y
  `errorCode: null`. `missing` mantiene la semántica de S137 (sin fila o target
  distinto): una fila stale que falle el reindex sigue contando como `indexed`
  por target, pero el retrieval la ignora y `failed` la delata. `indexed` y
  `failed` son los contadores del run que describe `startedAt`/`finishedAt`. El
  JSON persistido se parsea con tolerancia; si es inválido se trata como `idle`
  y se loguea un warn sin volcar el contenido.
- **Scheduler: `MemoryEmbeddingReindexService`** (aplicación) single-flight que
  envuelve `ReindexMemoryEmbeddingsUseCase`. `schedule()` desde
  `ConfigureEmbeddingUseCase` (callback inyectado) al cambiar el target activo;
  el `pending` lo escribe el propio use case en el mismo `setMany` del PUT antes
  de responder, y el scheduler lo pasa a `running`. Si provider/modelo quedan
  vacíos, deja `idle` y no programa. `runNow()` para el POST manual: si no hay
  run activo lanza uno; si lo hay, espera a que termine y, si quedó un rerun
  pendiente por cambio de target, espera también a ese run; devuelve el
  resultado final `{indexed, missing, failed}` (contrato actual). Dos POST
  concurrentes comparten el mismo run. `resumeOnStartup()` desde `index.ts onListening`, no bloqueante,
  en dev y empaquetado (sin gate `packaged`): solo actúa si el state persistido
  es `pending`/`running`; no escanea la BD en cada arranque cuando está
  `idle`/`completed` (el botón manual cubre datos importados). Si el target
  persistido no coincide con la config activa, arranca con el target activo. Si
  embeddings se desactiva, cancela/no arranca y deja `idle`.
- **Cancelación/rerun:** single-flight; si cambia el target durante un run,
  cancelar **entre lotes** (nunca a mitad de una llamada), marcar rerun y lanzar
  otro con el target nuevo. Nunca dos runs concurrentes.
- **Progreso:** `ReindexMemoryEmbeddingsUseCase.execute(options?)` con
  `onProgress` (indexed/failed acumulados) y `shouldStop`. Persistir el state en
  start, por lote y al final. Lotes de 16; fallos por memoria no abortan.
- **Observabilidad:** logger con start/progress/end/failure: provider/model,
  counts, duración, clase/código de error. Nunca texto de memoria, título,
  descripción, vector ni API key. Errores del proveedor degradan a `null`/
  fallback; el state solo guarda un código, no el mensaje crudo.
- **Frontend:** mostrar estado del reindex automático (`pending`/`running`/
  `completed`/`failed`), contadores y fallos; polling cada ~2 s mientras
  `pending`/`running`, con tope (p. ej. 5 min) y refresco manual para evitar
  bucles infinitos; cleanup al desmontar; botón manual deshabilitado/spinner
  mientras corre y reintento al terminar. i18n en/es neutral (tuteo).

### Fuera de alcance

- RAG sobre mensajes/lorebooks completos, reranking, memoria entre
  conversaciones, `sqlite-vec`/ANN nativo → **backlog S137 Deferred / PM**.
- Cambiar umbrales/pesos de S136/S137 (`SEMANTIC_WEIGHT`, `SEMANTIC_THRESHOLD`,
  presupuesto, orden).
- Tokenizer (S139), políticas de contexto (S138).
- Coordinación distribuida multi-proceso.

### Riesgos

- **Reindex remoto automático = coste/privacidad.** Cambiar el target de un
  proveedor remoto reenvía el texto de memoria sin una confirmación adicional.
  Mitigación: es una acción explícita del usuario que ya optó por remoto; la UI
  avisa de que el cambio reindexa solo; lotes secuenciales, sin reintentos y con
  cancelación entre lotes.
- **Proveedor caído o lento.** Cada lote falla a `failed`; el run termina con
  `completed` + `failed = N` y `errorCode: "provider-unavailable"`; retrieval
  sigue léxico y el botón manual reintenta. No hay reintentos infinitos.
- **JSON de state corrupto o de una versión futura.** Parse tolerante → `idle`,
  warn sin volcar contenido; el siguiente run lo reescribe.
- **Cambios concurrentes de target.** Single-flight + rerun; nunca dos runs
  escribiendo; el run viejo se cancela entre lotes y sus filas quedan invalidadas
  por target hasta el nuevo run.
- **Race residual entre la relectura y el upsert.** La comprobación es
  single-process y best-effort; el `text_hash` del retrieval sigue siendo la
  última defensa, y el reindex manual repara.
- **Carga de `settings` por lote.** Volumen pequeño (lotes de 16); si el número
  de memorias crece, se puede espaciar la persistencia de progreso.
- **Arranque en dev con proveedor real.** `resumeOnStartup()` solo actúa si hay
  un run interrumpido (`pending`/`running`), no escanea en `idle`; los tests usan
  fake sin red.

## Plan de eval

Obligatorio: toca el comportamiento de retrieval durante el cambio de target.

- **Fixtures:** reutilizar `packages/backend/evals/fixtures/memory-vector-retrieval.ts`
  (fake determinista sin red) y los cinco fixtures de S136 como regresión.
- **Escenario determinista nuevo (sin red):** (1) embeddings activos con target A
  y vectores indexados → retrieval semántico OK; (2) cambio a target B (modelo
  distinto) → antes de reindexar, retrieval degrada a **fallback léxico**; (3)
  tras reindexar con el fake de B → **recuperación semántica**. Verifica que el
  fallback intermedio es bit-igual a S136 y que la recuperación final vuelve a
  recuperar paráfrasis.
- **Métricas:** recall de relevantes, irrelevantes incluidas, presupuesto
  respetado, determinismo entre ejecuciones. La agregación y la race se cubren
  con tests unitarios/integración, **no** con métricas de retrieval.
- **Baseline:** S136/S137 actuales: el eval `memory-vector-retrieval.eval.test.ts`
  ya verde con sus umbrales.
- **Umbral:** los umbrales de S137 (`recall ≥ 0,8`, `irrelevantes ≤ 0,2`,
  presupuesto nunca superado, fallback bit-igual a S136) **no cambian** y el eval
  de S137 debe seguir verde; el nuevo escenario de cambio de target debe pasar
  con los mismos umbrales en los estados léxico y semántico.

## Criterios de aceptación

- [x] `EmbeddingRepository.countStatusGlobal(target)` resuelve `{indexed,
      missing}` en **una sola consulta**; `GetEmbeddingConfigUseCase` ya no
      depende de `ConversationRepository`.
- [x] `countStatus(conversationId, target)` se reduce a **una sola consulta** y
      mantiene el manifiesto del send intacto.
- [x] PUT cambia target → responde con `reindex.status: pending` y **un único**
      run en segundo plano (single-flight), por lotes de 16.
- [x] POST manual es single-flight: dos llamadas concurrentes comparten run y,
      si hay un rerun pendiente, espera y devuelve el resultado final.
- [x] Reanudación tras reinicio: `resumeOnStartup()` solo actúa con state
      `pending`/`running`, sin gate `packaged` y sin escanear en `idle`/
      `completed`; target distinto → target activo; desactivado → `idle`.
- [x] Race cubierta en eager y reindex: relectura en lote sin N+1 y descarte si
      el texto cambió o la memoria se borró.
- [x] DTO `reindex` con la forma exacta del RFC; `completed` vs `failed` y
      `missing` vs `failed` según la semántica documentada; sin texto, vectores
      ni API key; JSON tolerante a corrupción.
- [x] Logs sin texto de memoria/vectores/claves; solo provider/model/counts/
      duración/error class.
- [x] Fallback léxico bit-igual a S136 cuando el proveedor falla o no hay
      embeddings (test de regresión).
- [x] Frontend muestra estado de reindex (pending/running/completed/failed),
      contadores y fallos; polling con tope y cleanup; botón manual deshabilitado
      mientras corre; i18n en/es.
- [x] Sin migración; `EXPORT_SCHEMA_VERSION` sin cambios y los vectores no
      viajan en export/import.
- [x] `pnpm check`, tests backend/frontend, `pnpm build`, `pnpm audit --prod` y
      `pnpm eval` pasan.
- [x] `CHANGELOG` bajo `[Unreleased]`, en inglés; sin bump de versión.

## Red tests

- **Backend:** `pnpm --filter @workspace/backend test --reporter=dot` →
  **8 archivos / 29 tests rojos** de 190 archivos / 1354 tests. Fallan
  exactamente los 8 archivos de S142:
  - `embedding-reindex-state.test.ts` y
    `memory-embedding-reindex.service.test.ts`: import-red
    (`Cannot find module`).
  - `get-embedding-config.use-case.test.ts`: `TS2554` (3 args vs 4),
    `Cannot read properties of undefined (reading 'list')` y `reindex` ausente.
  - `configure-embedding.use-case.test.ts`: `TS2554` (2 vs 3),
    `embeddings_reindex_state` no escrito.
  - `reindex-memory-embeddings.use-case.test.ts`: `execute(options?)` no acepta
    argumentos, `countStatusGlobal`/`findByIds` a 0, `onProgress`/`shouldStop`
    ignorados.
  - `memory-embedding.service.test.ts`: `memoryRepository` no existe en deps;
    `findById` no se llama y se hace `upsert` tras editar/borrar.
  - `drizzle-memory-embedding.repository.test.ts`:
    `repository.countStatusGlobal is not a function`.
  - `settings-embedding.routes.test.ts`: `reindex` no existe en el DTO; POST
    devuelve 500 con la dep antigua.
- **Frontend:**
  `pnpm --filter @workspace/frontend exec vitest run src/components/provider/embedding-settings.test.tsx`
  → **16 failed / 4 passed**. Fallos por claves i18n ausentes
  (`embeddingReindexPending`/`Completed`), componente que ignora
  `config.reindex` y ausencia de polling; sin `Cannot find module` ni mocks
  desalineados.
- **Typecheck backend:** `pnpm --filter @workspace/backend exec tsc --noEmit` →
  type-red por `EmbeddingReindexStateDTO`, `countStatusGlobal`, `findByIds`,
  `memoryRepository`, `execute(options?)`, aridad de constructores y `reindex`.
- **Eval:** `pnpm --filter @workspace/backend eval` → **6 archivos / 124 tests
  verdes**. El escenario nuevo de cambio de target es un guard de regresión
  (A indexado → semántico; B sin reindexar → léxico bit-igual; B reindexado →
  semántico), no un test rojo: el comportamiento de invalidación por target ya
  existe; lo nuevo es el disparo automático, cubierto en unit tests. No se
  tocaron umbrales.
- **Verificación del rojo:** los fallos son por símbolo/API inexistente o
  aserción de comportamiento nuevo, no por mocks mal tipados. Pasan como guardas
  los casos de «sin cambio»/«slot inactivo», los tests antiguos de reindex y los
  casos preexistentes de GET/repo.
- **Lint/diff:** `pnpm --filter @workspace/backend lint`,
  `pnpm --filter @workspace/frontend lint` y `git diff --check` limpios.

## Decisiones

Implementación cerrada contra el RFC aprobado, más los fixes de la review.

- **Agregación en una consulta.** `EmbeddingRepository.countStatusGlobal(target)`
  y `countStatus(conversationId, target)` comparten `countByScope` en Drizzle:
  una sola consulta con `LEFT JOIN` 1:1 y `SUM CASE`; con `dimension === null`,
  un `count(*)` sin join. `GetEmbeddingConfigUseCase` deja de recibir
  `ConversationRepository` y llama `countStatusGlobal` una vez.
  `ReindexMemoryEmbeddingsUseCase` sustituye el `countStatus` por conversación
  del final por un único `countStatusGlobal`. El manifiesto del send conserva
  `countStatus` per-conversación (es su scope).
- **Scheduler single-flight.** `MemoryEmbeddingReindexService` expone
  `schedule(): void` (fire-and-forget, coalesce y rerun), `runNow()` (manual,
  comparte el run activo, espera el rerun y devuelve el resultado final),
  `whenIdle()` (tests y espera sin timers) y `resumeOnStartup()` (solo programa).
  Un run nunca se solapa con otro; la cancelación se consulta entre lotes.
  El estado vive como JSON en `settings` (`embeddings_reindex_state`), lotes de
  16, `pending` escrito por el PUT en el mismo `setMany` y `running` por el
  scheduler. Reanudar un state `pending`/`running` escribe `interrupted` antes de
  continuar y lo limpia al terminar. El run termina `completed` con
  `errorCode: "provider-unavailable"` si `indexed === 0 && failed > 0`; los
  fallos parciales dejan `failed > 0` con `errorCode: null`. `resumeOnStartup()`
  corre en dev y empaquetado, sin gate `packaged`, y no escanea la BD en
  `idle`/`completed`.
- **Race create/edit por `text_hash` + escritura condicional.** El eager relee
  `findById` antes del `upsert` y descarta el vector si el texto cambió o la
  memoria se borró. El reindex relee una vez por lote con `findByIds` (sin N+1),
  descarta superseded/deleted sin sumar `failed` y mantiene el `text_hash` del
  retrieval como última defensa. `textHash` excluye `actor` a propósito.
- **DTO/state exacto.** `EmbeddingReindexStateDTO` con `status`, `target`,
  `startedAt`, `finishedAt`, `indexed`, `failed`, `missing`, `errorCode`;
  `serializeEmbeddingReindexState` emite solo esas claves. `completed` significa
  que el bucle terminó aunque haya fallos por memoria; `failed` es un aborto
  inesperado o una interrupción. `missing` conserva la semántica S137: una fila
  stale con provider/model/dimension válidos cuenta `indexed` (el hash lo cubre
  el reindex y el retrieval la ignora). JSON corrupto → `idle`.
- **M1 (resuelto):** `logger.error` ya no recibe el objeto `Error`; solo
  `errorClass` en el contexto, porque pino serializa `message`/`stack` y podrían
  arrastrar texto. El test de privacidad aserta sobre el segundo argumento y el
  sentinel.
- **M2 (resuelto):** `runNow()` con embeddings desactivados delega en el use
  case (`manual = true`) y preserva el contrato S137
  `{indexed: 0, missing: total, failed: 0}`; `schedule()` y `resumeOnStartup()`
  siguen sin ejecutar en ese caso.
- **MN1 (resuelto):** `ConfigureEmbeddingOptions` gana `onTargetCleared` y el
  scheduler `cancel()`. Desactivar embeddings cancela el run en vuelo, deja
  `idle` y no encadena rerun; el container conecta ambos.
- **N2:** el tope de polling es de 4 min, fijado por el test; el RFC decía
  «p. ej. 5 min». Se documenta la desviación.
- **M3:** la garantía de que el PUT responde `pending` depende del intercalado
  de microtasks (resolver config antes de escribir `running`); queda como deuda.
  La UI trata `pending` y `running` igual, así que un `running` inmediato también
  sería válido.
- **N1/N4/NN1:** documentados como deuda/NIT en `Deferred` (etiqueta
  `interrupted` también para un `pending` no iniciado, race de `finishRun` no
  real en el event loop y camino manual-desactivado fuera del `try/catch`).

## Verificación

- **Backend:** 190 archivos / **1389 tests** passed.
- **Frontend:** 99 archivos / **550 tests** passed (incluye
  `embedding-settings.test.tsx` 20/20).
- **Eval:** 6 archivos / **124 tests** passed.
- **`pnpm check`:** arquitectura **7/7**; typecheck y lint **5/5** paquetes.
- **`pnpm build`:** **4/4** tareas correctas.
- **`pnpm audit --prod`:** sin vulnerabilidades conocidas.
- **`git diff --check`:** limpio.
- **CI:** `Checks` verde en el PR #172 (2m23s).
- **Release dry-run:** no aplica (sin cambios de packaging, lockfile, módulos
  nativos ni workflows; ver `S142-release.md`).
- **Prueba manual:** no realizada; la UI está cubierta por tests de componente.
- **Alcance:** sin migración, sin dependencias nuevas, sin cambios en
  `package.json`/lockfile ni en `EXPORT_SCHEMA_VERSION`; umbrales de S136/S137
  intactos.

## Review

- **Estado:** PASS WITH NOTES
- **Informe:** `docs/10-slices/S142-review.md` (primera review y segunda review de
  fixes, ambas PASS WITH NOTES).
- **Resueltos:** M1 (logs sin `message`/`stack`), M2 (POST manual desactivado
  conserva el contrato S137), M4 (comentario obsoleto del test de frontend) y
  MN1 (desactivar cancela el run en vuelo).
- **Deuda:** M3 (garantía `pending` por microtasks, sin test de integración),
  N1–N4 y NN1. Detalle en `Deferred`.

## Deferred

- **M3:** la garantía `pending` del PUT descansa en el intercalado de
  microtasks; considerar `setImmediate`/`queueMicrotask` explícito y un test de
  integración con los repos reales. La UI ya acepta `running` inmediato.
- **N1:** `resumeOnStartup()` etiqueta `interrupted` también a un `pending` que
  nunca arrancó; sin impacto funcional.
- **N2:** tope de polling de 4 min frente al «p. ej. 5 min» del RFC; aceptado y
  fijado por test.
- **N3:** el JSON corrupto se parsea en silencio en el GET (warn solo en
  `resumeOnStartup`) para no generar ruido por petición.
- **N4:** la race de `finishRun` no es real en el event loop; si se quiere
  blindaje explícito, mover `activeRun = null` a un `finally` de `runLoop`.
- **NN1:** el camino manual-desactivado queda fuera del `try/catch` del
  scheduler; mismo comportamiento de error que S137, sin regresión.
- Reintentos automáticos con backoff por proveedor (coherente con §06; hoy
  fallos por memoria se cuentan y reintentan con el botón manual).
- Límite de coste/ventana del reindex remoto (volumen pequeño, timeout por
  proveedor).
- `countStatus` por conversación en el manifiesto del send sigue siendo
  per-conversación (correcto: es el scope del send, no global).
- `sqlite-vec`/ANN, RAG de mensajes/lorebooks, reranking, memoria entre
  conversaciones → backlog existente.

## Commits

1. `a46344f` `docs(slice): add S142 RFC`
2. `7ef39a4` `docs(slice): approve S142 RFC`
3. `6ebcd66` `docs(slice): add S142 test plan`
4. `67edf8c` `test(backend): add S142 red tests for embedding reliability`
5. `0ea544e` `test(eval): add S142 target change regression`
6. `3a47d46` `test(frontend): add S142 reindex status tests`
7. `61f96a3` `docs(slice): record S142 red tests`
8. `880eab5` `feat(shared): add embedding reindex state DTO`
9. `6b23dbc` `feat(backend): add automatic embedding reindex and conditional writes`
10. `ccc58bd` `feat(frontend): show embedding reindex progress`
11. `36bff3b` `test(eval): align S142 mocks with the reindex contract`
12. `751dd65` `fix(backend): harden reindex logging and disabled manual runs`
13. `ccbd3a6` `docs(slice): add S142 review report`
14. `6fd1fa4` `fix(backend): cancel in-flight reindex when embeddings are disabled`
15. `8ab54b3` `docs(slice): record S142 fix review and MN1`
16. `1ab3e29` `docs(slice): update S142 docs and changelog`
17. `1fd94ef` `docs(slice): add S142 release readiness`
18. `1ada654` `docs(slice): refresh S142 release verification`
19. `5393193` `feat(embeddings): automate reindex and harden embedding writes (#172)` (squash merge)
20. `c905030` `docs(slice): mark S142 complete after merge (#173)`
