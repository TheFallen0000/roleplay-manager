# S142 — Test plan (fiabilidad de embeddings)

**Estado:** Aprobado
**Rama:** `chore/S142-embedding-reliability`
**Contrato:** `docs/10-slices/S142-progress.md` (Aprobado)
**Fecha:** 2026-12-06

> Alcance: qué probar, con qué fixtures, qué debe fallar en rojo y con qué tipo
> (T/R/I), qué comandos ejecutar y qué riesgos tiene. No es código. El
> `slice-test-author` lo implementa en Flash; el `slice-reviewer` lo contrasta
> en V4 Pro.

## Resumen del contrato

S142 cierra la deuda operativa de S137: (1) reindexado automático **global
single-flight** en segundo plano al cambiar el target activo, con estado
persistido en `settings` (`embeddings_reindex_state`), reanudación tras reinicio,
lotes de 16, cancelación entre lotes + rerun, y botón manual = `runNow()`; (2)
race create/edit por **`text_hash` + escritura condicional** (releer y descartar
si cambió/borró, en lote vía `MemoryRepository.findByIds`); (3) DTO aditivo
obligatorio `EmbeddingConfigDTO.reindex`; (4) agregación `countStatusGlobal` en
una consulta y `GetEmbeddingConfigUseCase` sin `ConversationRepository`; (5)
logs sin texto/vector/clave; (6) frontend con estado/progreso/polling con tope;
(7) sin migración, sin dependencias, sin cambiar umbrales S136/S137 (fallback
léxico bit-igual). **Tests existentes a actualizar** (por el campo `reindex`
obligatorio y los cambios de firma): `get-embedding-config.use-case.test.ts`,
`configure-embedding.use-case.test.ts`, `reindex-memory-embeddings.use-case.test.ts`,
`drizzle-memory-embedding.repository.test.ts`, `settings-embedding.routes.test.ts`,
`embedding-settings.test.tsx`. No se toca `memory-retrieval.service.test.ts` ni
los umbrales del eval S137.

## Costuras de test (fronteras que el test-author fija, no adivina)

- **A. Scheduler.** Nueva clase `MemoryEmbeddingReindexService`
  (`application/services/embedding/memory-embedding-reindex.service.ts`).
  Métodos: `schedule(): void` (single-flight, coalesce; fire-and-forget para el
  callback del PUT), `runNow(): Promise<ReindexEmbeddingsResultDTO>`,
  `resumeOnStartup(): Promise<void>` (programa y resuelve; no espera al run) y
  `whenIdle(): Promise<void>` (resuelve cuando no hay run activo ni rerun
  pendiente). **Sin `setTimeout`/sleeps dentro del servicio** (el polling es solo
  frontend). Los tests hacen `schedule(); await service.whenIdle()`.
- **B. `ConfigureEmbeddingUseCase`** gana un callback inyectado
  `onTargetChanged?(target)` y escribe el estado `pending` en el mismo `setMany`.
- **C. `ReindexMemoryEmbeddingsUseCase.execute(options?)`** con
  `{ onProgress?: (p:{indexed,failed}) => void; shouldStop?: () => boolean }`;
  relectura en lote por `MemoryRepository.findByIds` antes de `upsert`, y
  `countStatusGlobal` una sola vez al final para `missing`.
- **D. `MemoryRepository.findByIds(ids): Promise<Memory[]>`** (omite borradas).
- **E. `EmbeddingRepository.countStatusGlobal(target): Promise<EmbeddingStatus>`**
  (sin `conversationId`).
- **F. Estado.** Helper puro `parseEmbeddingReindexState(json): EmbeddingReindexStateDTO`
  (idle ante `null`/inválido, sin volcar contenido) + `serializeEmbeddingReindexState`.
- **G. Ruta.** POST `/embeddings/reindex` pasa a llamar al `runNow()` del
  scheduler (single-flight); GET incluye `reindex`.
- **H. Guard eager.** `MemoryEmbeddingServiceDeps` gana `memoryRepository`;
  `embedMemory()` relee `findById(memory.id)` y descarta (devuelve `null`, sin
  `upsert`) si la memoria no existe o si `textHash(current) !==
  textHash(snapshot)`. No hay método nuevo ni coordinador aparte. El reindex
  mantiene su guard en lote con `findByIds`.

Si el implementador resuelve alguna distinto, es cambio de contrato a confirmar.
**Actualización mecánica de mocks:** al añadir `countStatusGlobal` a
`EmbeddingRepository`, `findByIds` a `MemoryRepository` y `memoryRepository` a
`MemoryEmbeddingServiceDeps`, el typecheck señalará todos los mocks tipados que
haya que completar. Se actualizan sin cambiar su comportamiento; no se tocan los
tests de S136/S137 salvo esos mocks.

## Matriz por área

`T`=type-red (`tsc`), `R`=runtime-red (`vitest`), `I`=import-red (módulo nuevo).

| Área | Caso | Rojo | Aserción clave | Archivo |
| ---- | ---- | ---- | -------------- | ------- |
| Agregación | `GetEmbeddingConfigUseCase` llama **una vez** `countStatusGlobal` y **no** usa `ConversationRepository` | T/R | `countStatusGlobal` `toHaveBeenCalledTimes(1)`; `conversationRepository.list` `not.toHaveBeenCalled()`; `status {indexed,missing}` intacto | get-embedding-config.use-case.test.ts |
| Agregación | DTO incluye `reindex` parseado desde `embeddings_reindex_state` | T/R | `result.reindex` = estado parseado; corrupto → `idle` | get-embedding-config.use-case.test.ts |
| Agregación | `countStatusGlobal`: multi-conversación, wrong provider/model/dimension → missing, sin fila → missing, `dimension:null` → todas missing, 0 memorias → `{0,0}` | R | resultado exacto en SQLite temporal (semántica = suma de `countStatus` por conversación) | drizzle-memory-embedding.repository.test.ts |
| Agregación | `countStatus(conv,target)` a una consulta; fila stale con target válido cuenta `indexed` (hash lo cubre el reindex) | R | `{indexed,missing}` con fila `textHash:"stale"` pero provider/model/dimension correctos → `indexed` | drizzle-memory-embedding.repository.test.ts |
| Agregación | reindex usa `countStatusGlobal` al final, no `countStatus` por conversación | R | `countStatusGlobal` 1 vez; `countStatus` `not.toHaveBeenCalled()` | reindex-memory-embeddings.use-case.test.ts |
| Cambio target | PUT provider/model/instancia distinto → limpia dimension + escribe `pending` con target + `onTargetChanged` **una vez** | R | `setMany` incluye `embeddings_dimension:""` y `embeddings_reindex_state` pending con target; callback `toHaveBeenCalledTimes(1)` | configure-embedding.use-case.test.ts |
| Cambio target | sin cambio → ni pending ni callback; desactivar → `idle`; cambiar solo slot inactivo → sin callback | R | `setMany` sin `embeddings_reindex_state` (o idle) y callback `not.toHaveBeenCalled()` | configure-embedding.use-case.test.ts |
| Scheduler | single-flight: dos `schedule()` = **un** run + un rerun (target nuevo) | R | `reindex.execute` 1 vez (o 2 con rerun), nunca 2 concurrentes; `whenIdle()` resuelve | memory-embedding-reindex.service.test.ts |
| Scheduler | transición `pending→running→completed` persistida | R | `settings.set` escribe estado por fase; final `completed` | memory-embedding-reindex.service.test.ts |
| Scheduler | `runNow()`: sin run activo lanza; con run activo espera; con rerun pendiente espera al final; dos `runNow` concurrentes comparten resultado | R | devuelve `{indexed,missing,failed}`; `execute` no se duplica | memory-embedding-reindex.service.test.ts |
| Scheduler | `resumeOnStartup()`: `pending`/`running` reanuda; `idle`/`completed` no; target distinto → target activo; desactivado → `idle`; JSON corrupto → `idle` + warn; `running` persistido → `running` con `errorCode:"interrupted"` antes de continuar y lo limpia al terminar | R | `execute` llamado/no llamado; state intermedio con `interrupted`; final con `errorCode:null`; `logger.warn` en corrupto sin volcar contenido | memory-embedding-reindex.service.test.ts |
| Scheduler | progreso: `onProgress` por lote; estado start/lote/final; `missing` final desde `countStatusGlobal` | R | `onProgress` acumulado; `missing` = `countStatusGlobal(target).missing` | memory-embedding-reindex.service.test.ts |
| Scheduler | fallos: lote falla → `failed+=batch.length` y sigue; todos fallan → `completed` + `failed=N` + `errorCode:"provider-unavailable"`; excepción inesperada → `unknown`; cancelación entre lotes → rerun | R | contadores y `errorCode` exactos; `shouldStop` se consulta entre lotes (no a mitad de embed) | memory-embedding-reindex.service.test.ts |
| Race (eager) | texto igual → upsert; texto cambiado o borrada → no upsert; cambio solo actor → upsert | R | `upsert` llamado/no; `findById` relectura antes de persistir | memory-embedding.service.test.ts (nuevo describe) |
| Race (reindex) | batch parcialmente cambiado/borrado → solo upserts de los vigentes; `findByIds` **una vez** por lote (no N+1); superseded **no** suma `failed` | R | `upsert` solo ids vigentes; `findByIds` `toHaveBeenCalledTimes(batches)`; `failed` sin superseded | reindex-memory-embeddings.use-case.test.ts |
| Race (regresión) | retrieval ignora `text_hash` stale | R | `resolveSemanticScores` no puntúa fila con hash ≠ actual (S137) | memory-hybrid-retrieval (regresión ya cubierta) |
| State/DTO | forma exacta `EmbeddingReindexStateDTO`; `completed` vs `failed`; `missing` vs `failed`; `errorCode ∈ {interrupted,provider-unavailable,unknown,null}` | T | tipo + `toEqual` con la forma del RFC | shared/types (typecheck) + get-embedding-config.use-case.test.ts |
| Privacidad | sentinel de texto/título/descripción/vector/API key **no** aparece en `JSON.stringify(dto)` ni en logs | R | `not.toContain(sentinel)` sobre dto y `logger.*` args | get-embedding-config + memory-embedding-reindex.service.test.ts |
| Observabilidad | logger recibe start/progress/end/failure con provider/model/counts/duración/error class | R | `logger.info/error` con `{provider,model,indexed,failed,durationMs,errorClass}` y **sin** texto | memory-embedding-reindex.service.test.ts |
| Frontend | render de estados (`pending/running/completed/failed`) y contadores | R | `findByText` estado + `indexed/failed/missing` | embedding-settings.test.tsx |
| Frontend | polling mientras `pending/running` y parada al `completed/failed/idle` | R | `getEmbeddingConfig` llamado ≥2 veces con fake timers; tras `completed` deja de llamar | embedding-settings.test.tsx |
| Frontend | tope de polling (~5 min) + refresco manual | R | tras N ticks deja de llamar; botón manual reinicia | embedding-settings.test.tsx |
| Frontend | `failed` warning + botón manual; `running` → botón deshabilitado/spinner | R | alert `reindexFailed`; botón `disabled` + `Spinner` | embedding-settings.test.tsx |
| Frontend | `setEmbeddingConfig` con `reindex.status:"pending"` dispara polling; cleanup al desmontar | R | tras PUT pending, `getEmbeddingConfig` re-llamado; `unmount` no deja timers | embedding-settings.test.tsx |
| Frontend | i18n en/es sin strings hardcodeadas | R | `queryByText("providers.…")` ausente; copy via diccionario | embedding-settings.test.tsx |
| Eval/regresión | target A indexado → semántico; cambio a B sin reindexar → **fallback léxico bit-igual** a S136; reindex B → semántico | R | `toEqual(lexicalSelection)` intermedio; recall ≥0,8, irrelevantes ≤0,2, presupuesto, determinismo | memory-vector-retrieval.eval.test.ts (escenario nuevo) |
| Eval/regresión | eval S137 verde sin tocar umbrales | R | mismos umbrales; sin red | `pnpm --filter @workspace/backend eval` |

## Fixtures y builders

- **Fake determinista sin red:** reutilizar `createDeterministicEmbeddingProvider` +
  `embeddingVectorForText` (`src/test-utils/deterministic-embedding.ts`); modelo
  `deterministic-embed`, dim 8. Fallos con `{ fail: true }`, sin `embed` con
  `{ missingEmbed: true }`.
- **Settings fake con JSON:** `SettingsRepository` con `Map<string,string>` como
  respaldo (mismo patrón que `buildSettings` actual); `get/set/getMany/setMany`
  mantienen el estado persistido para leer `embeddings_reindex_state`.
- **Logger spy:** `{debug,info,warn,error:vi.fn(), child:vi.fn(()=>self)}` para
  asertar start/progress/end/failure y ausencia de sentinels.
- **`MemoryRepository` fake con `findByIds` + `findById`** respaldado por un
  `Map<string,Memory>` mutable, para que el test cambie/borre una memoria entre
  la relectura y el upsert (race). `findByIds` devuelve solo las existentes.
- **SQLite temporal** para el repo (`mkdtempSync` + `buildDatabase` +
  `runMigrations` + seed por `sqlite.prepare(...).run(...)`, patrón del test
  actual del repo); un `describe` por archivo, sin reutilizar `db`.
- **Frontend:** `vi.useFakeTimers()`; clicks con `fireEvent` o
  `userEvent.setup({ advanceTimers: vi.advanceTimersByTime })`; esperas con
  `await screen.findBy…` y `await act(async () => vi.advanceTimersByTimeAsync(…))`.
  Mockear `@/lib/api/embeddings` (ya está con `vi.hoisted`).
- **Eval target-change:** escenario nuevo que corre retrieval 2 veces con la
  misma lista de memorias y configs A/B distintas (target B sin reindexar = filas
  keyed a A → `resolveSemanticScores` → `undefined` → léxico).

## Rojo esperado

```sh
pnpm --filter @workspace/backend test            # runtime/import red
pnpm --filter @workspace/frontend exec vitest run # runtime red (polling/UI)
pnpm --filter @workspace/backend eval             # eval nuevo (falla al no existir el escenario) + regresión
pnpm check                                        # type red (tsc/astro)
```

- **T (type):** `pnpm check` falla en `EmbeddingReindexStateDTO`,
  `EmbeddingRepository.countStatusGlobal`, `MemoryRepository.findByIds`,
  `execute(options?)`, `MemoryEmbeddingReindexService`, y en los fixtures DTO
  existentes que aún no tienen `reindex` (obligatorio).
- **I (import):** `memory-embedding-reindex.service.test.ts` y el test del helper
  de estado fallan con "Cannot find module".
- **R (runtime):** repo → `repository.countStatusGlobal is not a function`;
  configure → callback `onTargetChanged` nunca llamado / `embeddings_reindex_state`
  no escrito; scheduler → no se puede instanciar; route → POST no pasa por
  `runNow()`.
- **Cómo comprobar que no es un fallo accidental de mock:** el mensaje debe
  referirse al **símbolo/API inexistente** (`…is not a function`, `Cannot find
  module`, error de `tsc` con el símbolo), no a un `expect(...).toBe(...)`
  desalineado. Correr un archivo aislado (`vitest run <archivo>`) y confirmar la
  clase de error antes de seguir.

## Riesgos de test

- **Promesas flotantes del scheduler:** si `schedule()` no devuelve la promesa,
  el test cierra antes de la relectura → falso verde/rojo. Mitigación: `await
  runNow()/whenIdle()` en cada caso; no depender de `microtask`/`setTimeout`.
- **Timers reales:** prohibidos. Todo el polling/progreso con fake timers; el
  servicio backend sin timers internos (costura A).
- **Conteo de statements SQL frágil:** no asertar número de `prepare` en el repo;
  la garantía "una consulta" se limita a la llamada única del use case y a la
  semántica del resultado; la revisión del SQL real queda al reviewer.
- **`act` warnings en frontend:** esperar con `findBy`/`waitFor` tras
  `advanceTimersByTimeAsync`; no mezclar `userEvent` con fake timers sin
  `advanceTimers`.
- **Estado global de settings:** un `Map` compartido entre casos contamina; crear
  un fake por `it` (o `beforeEach`).
- **Regresión S136/S137:** `memory-retrieval.eval.test.ts` y
  `memory-retrieval.service.test.ts` deben quedar verdes sin tocarse; si el
  cambio de `countStatus`/`countStatusGlobal` los rompe, es invasión de contrato.

## Archivos a tocar (solo tests)

**Nuevos:** `application/services/embedding/memory-embedding-reindex.service.test.ts`;
`application/services/embedding/embedding-reindex-state.test.ts` (parse/serialize
tolerante + privacidad). **Extendidos:** `get-embedding-config.use-case.test.ts`,
`configure-embedding.use-case.test.ts`, `reindex-memory-embeddings.use-case.test.ts`,
`memory-embedding.service.test.ts` (describe race eager),
`drizzle-memory-embedding.repository.test.ts` (`countStatusGlobal`),
`settings-embedding.routes.test.ts` (POST vía scheduler `runNow`),
`embedding-settings.test.tsx`, `evals/memory-vector-retrieval.eval.test.ts`
(+ fixture target-change en `evals/fixtures/memory-vector-retrieval.ts`).
**No tocar:** `memory-retrieval.service.test.ts`, `memory-retrieval.eval.test.ts`,
migraciones.

## Decisiones de test cerradas (2026-12-06)

1. **Guard eager dentro de `MemoryEmbeddingService`.** Se añade
   `memoryRepository` a sus deps y `embedMemory()` relee antes del `upsert`. No
   hay método nuevo ni coordinador aparte; el reindex conserva su guard en lote
   con `findByIds`.
2. **Scheduler sin promesas flotantes.** `schedule()` es fire-and-forget
   (`void`); los tests esperan con `whenIdle()`. `runNow()` devuelve el resultado
   final (incluido rerun) y `resumeOnStartup()` solo programa.
3. **`errorCode:"interrupted"` tiene camino observable.** `resumeOnStartup()`
   lo escribe al reanudar un state persistido `pending`/`running` y lo limpia al
   terminar el run; el test lo comprueba en el state intermedio. `runNow()` no lo
   emite.
4. **Garantía N+1.** Se prueba en el use case (`countStatusGlobal` una vez,
   `ConversationRepository` no usado) y en la semántica del repo; el conteo de
   `prepare` y la revisión del SQL de una sola consulta quedan al reviewer.
5. **Superseded no es failed.** Una memoria cambiada/borrada durante el reindex
   no suma `failed`; se reevalúa en el siguiente run y el `missing` final refleja
   su estado real.
