# S143 — Test plan (deuda de embeddings: M3, N1–N4, NN1)

**Estado:** Aprobado
**Rama:** `chore/S143-debt-and-deps`
**Contrato:** `docs/10-slices/S143-progress.md` (Aprobado)
**Fecha:** 2026-12-14

> Alcance: qué probar, con qué fixtures, qué debe fallar en rojo (T/R/I) y qué ya
> está verde, qué comandos ejecutar y qué riesgos hay. No es código. El
> `slice-test-author` lo implementa en Flash; el `slice-reviewer` lo contrasta
> en V4 Pro.

## Resumen del contrato

S143 no cambia umbrales S136/S137, no toca el manifiesto del send
(`countStatus` por conversación en `conversation-context-loader.service.ts:254`)
ni el fallback léxico. Cambia: (M3) `schedule()` difiere el arranque con
`setImmediate` y expone `activeRun` prometido desde el mismo tick; (N1)
`resumeOnStartup` usa `interrupted` solo para `running`; (N2) 4 min = tope
canónico (solo doc); (N3) GET con JSON corrupto → `idle` silencioso sin mutar
`settings`; (N4) `activeRun = null` en `finally`; (NN1) camino
manual-desactivado fuera del `try/catch`, throw → rechaza `runNow`.

## Matriz por área

`R`=runtime-red, `G`=ya verde (pin/regresión), `T`=type-red.

| # | Área | Caso | Rojo | Aserción clave | Archivo |
| - | ---- | ---- | ---- | -------------- | ------- |
| M3a | Scheduler | `schedule()` **no** arranca el loop en el tick: tras `schedule()` y un drenaje de **microtasks** (`await Promise.resolve()`), `reindex.execute` **no** fue llamado; solo tras drenar `setImmediate` (`await new Promise(setImmediate)` / `await whenIdle()`) se llama **una** vez | R | `expect(execute).not.toHaveBeenCalled()` después del microtask; `toHaveBeenCalledTimes(1)` tras drenar el check phase | memory-embedding-reindex.service.test.ts |
| M3b | Scheduler | `activeRun` se asigna en el mismo tick: un segundo `schedule()` antes del arranque diferido **coalesce** (sigue 1 run + rerun, nunca 2); `runNow()` y `whenIdle()` comparten/esperan ese run | R | `execute` 1 vez tras drenar; `maxActive===1`; `runNow()` devuelve el resultado del mismo run; `whenIdle()` no resuelve antes del drenaje (patrón `startedSignal`) | memory-embedding-reindex.service.test.ts |
| M3c | Integración | **Real** `DrizzleSettingsRepository` (SQLite temporal) + `ConfigureEmbeddingUseCase` + `MemoryEmbeddingReindexService` + `GetEmbeddingConfigUseCase` + fake embedding sin red: tras `configure.execute()` (que llama `onTargetChanged`→`schedule`) la primera lectura es `pending`; solo tras drenar `setImmediate` pasa a `running` (fake gated), y al soltar el gate → `completed` | R | `get.execute().reindex.status === "pending"` y `reindex.execute` no llamado; tras `setImmediate` → `"running"` y `execute` llamado; tras `whenIdle()` → `"completed"` | nuevo: `infrastructure/adapters/secondary/drizzle/repositories/drizzle-embedding-reindex.integration.test.ts` |
| N1a | Reanudación | `running` persistido → `resumeOnStartup` escribe `errorCode:"interrupted"` antes de continuar y lo limpia al terminar | G (split del `it.each` actual) | `readState().errorCode==="interrupted"` en running; final `null` | memory-embedding-reindex.service.test.ts |
| N1b | Reanudación | `pending` persistido → `resumeOnStartup` reanuda con `errorCode:null` (nunca `interrupted`) | R | `readState().errorCode===null` en el state running intermedio | memory-embedding-reindex.service.test.ts |
| N2 | Frontend | Tope canónico 240 s: `EMBEDDING_REINDEX_POLL_CAP_MS === 4*60*1000` y el test de cap ya lo exige (sin timers residuales tras el cap + reinicio manual) | G (verificar, sin código) | constante; `embedding-settings.test.tsx:395-429` verde | use-embedding-reindex-polling.ts / embedding-settings.test.tsx |
| N3 | GET corrupto | JSON corrupto en `embeddings_reindex_state` → `reindex.idle`; **no** llama a `settings.set/setMany` (sin mutación) y **no** hay logger (el use case no lo inyecta) | G (extiende el test actual 195-207) | `result.reindex===IDLE_STATE`; `settings.set/setMany` `not.toHaveBeenCalled()` | get-embedding-config.use-case.test.ts |
| N4 | Cleanup | Tras **éxito** el run se libera: `runNow()` posterior arranca un run **nuevo** (no devuelve el anterior) | G (pin del `finally`) | `execute` `toHaveBeenCalledTimes(2)`; segundo resultado distinto | memory-embedding-reindex.service.test.ts |
| N4b | Cleanup | Tras **throw** el run se libera: `resolveConfig` que lanza (o config nula + `reindex.execute` que lanza) rechaza el run; `whenIdle()` no cuelga y un `runNow()` posterior arranca limpio | G (pin) | `execute` llamado de nuevo tras el throw; `whenIdle()` resuelve | memory-embedding-reindex.service.test.ts |
| NN1a | Manual-desactivado | config nula + `runNow()` → devuelve el resultado de `reindex.execute()` (contrato S137), estado `idle` | G (ya en 251-262; conservar) | `value.toEqual(result(...))`; `readState()===idleState` | memory-embedding-reindex.service.test.ts |
| NN1b | Manual-desactivado | config nula + `runNow()` + `reindex.execute` que **lanza** → `runNow()` **rechaza** (propaga; →500), y `schedule()` lo silencia (fire-and-forget) | R (nuevo pin; comportamiento ya correcto pero sin test) | `await expect(runNow()).rejects.toThrow()`; `schedule()` no produce unhandled rejection | memory-embedding-reindex.service.test.ts |
| REG | Eval | Umbrales S137 intactos + fallback léxico bit-igual + escenario target-change S142 verde | G | recall ≥0.8, irrelevantes ≤0.2, presupuesto, `toEqual(lexical)` intermedio | `pnpm --filter @workspace/backend eval` |
| REG | Send manifest | `countStatus` por conversación intacto | G (sin test; lo verifica el reviewer en el diff) | ningún cambio en `conversation-context-loader.service.ts` | — |

## Fixtures y builders (reutilizar, no reinventar)

- **Servicio/use case:** `buildSettings` (Map-backed `SettingsRepository` con
  `stateWrites()`), `buildLogger` (spy `debug/info/warn/error/child`),
  `buildService`, `deferred<T>`, `startedSignal` ya existentes en
  `memory-embedding-reindex.service.test.ts`. Fake `reindex.execute` gated con
  `deferred` para observar `running`.
- **Fake determinista sin red:** `createDeterministicEmbeddingProvider` +
  `embeddingVectorForText` (`src/test-utils/deterministic-embedding.ts`),
  modelo `deterministic-embed`, dim 8.
- **M3c integración:** SQLite temporal — `mkdtempSync(join(tmpdir(),"rm-…"))`
  + `buildDatabase` + `runMigrations` + `DrizzleSettingsRepository(db)` real
  (patrón de `drizzle-memory-embedding.repository.test.ts`); `DrizzleMemoryEmbeddingRepository`
  para `countStatusGlobal`; `ProviderInstanceRepository` fake (`findById→null`,
  sin instancia). `resolveConfig` inyectado devuelve el target activo que
  `configure` escribió (sin red). Cerrar `sqlite.close()` + `rmSync` en
  `afterAll`.
- **Drenar el check phase:** `await new Promise<void>((r) => setImmediate(r))`.
  **Sin fake timers** para M3 (setImmediate no es timer); prohibidos timers
  reales en backend.
- **Frontend N2:** no se toca; solo verificar. `vi.useFakeTimers()` +
  `advanceTimers(4*60*1000)` ya presente.

## Rojo esperado

```sh
pnpm --filter @workspace/backend test            # M3a/b, N1b, NN1b, integración
pnpm --filter @workspace/backend exec vitest run \
  src/application/services/embedding/memory-embedding-reindex.service.test.ts \
  src/infrastructure/adapters/secondary/drizzle/repositories/drizzle-embedding-reindex.integration.test.ts
pnpm --filter @workspace/backend eval             # REG (ya verde; debe seguir)
pnpm --filter @workspace/frontend exec vitest run \
  src/components/provider/embedding-settings.test.tsx   # N2 verify (verde)
pnpm check                                         # arch + typecheck + lint
```

- **M3a/b (R):** con el código actual `execute` se invoca tras el microtask de
  `resolveConfig`; el test que exige "no llamado hasta `setImmediate`" falla con
  `expect(...).not.toHaveBeenCalled()` (no error de mock). M3b falla si
  `activeRun` no se asigna en el tick (doble `schedule()` → 2 runs).
- **M3c (R):** integración falla en la primera lectura (`pending` vs `running`)
  o con `reindex.execute` invocado antes del drenaje.
- **N1b (R):** el `it.each(["pending","running"])` actual emite `interrupted`
  para ambos; el split `pending`→`null` falla con `errorCode` desalineado.
- **N4/N4b/NN1a (G):** ya verdes hoy; son pins. Si fallan tras el refactor de
  `finally` o del `setImmediate`, es regresión del invariante.
- **NN1b (R):** test nuevo; debe pasar ya (contrato correcto), pero hoy no
  existe → import/red hasta implementarlo.
- **Comprobación de fallo legítimo:** el mensaje debe referirse al
  comportamiento (`not.toHaveBeenCalled`, `toEqual`, `rejects`) y no a un mock
  inexistente; correr el archivo aislado y confirmar la clase de error.

## Riesgos de test (no adivinar)

- **`setImmediate` vs microtask:** no usar `await Promise.resolve()` para
  "drenar el arranque diferido" — solo `setImmediate`/`whenIdle` drenan el check
  phase. Mezclarlos da falsos verdes/rojos.
- **Promesas flotantes:** `schedule()` es fire-and-forget; esperar con
  `whenIdle()`/`runNow()` en cada caso y con `startedSignal` para observar
  `running`.
- **Fake del run en M3c:** gatear `reindex.execute` con un `deferred` para
  congelar `running`; sin gate el run completa y la lectura intermedia sería
  `completed`.
- **State compartido:** un `Map` de settings por `it` (o `beforeEach`), nunca
  compartido entre casos.
- **Ubicación del integración test:** debe importar `DrizzleSettingsRepository`
  (infrastructure) → vive bajo `infrastructure/…/drizzle/repositories/`, no en
  `application/` (no violar la hexagonal en el archivo de test).
- **No tocar:** `memory-retrieval.service.test.ts`,
  `memory-retrieval.eval.test.ts`, `memory-vector-retrieval.eval.test.ts`,
  `conversation-context-loader.service.ts`, migraciones, `package.json`/lockfile.

## Intencionalmente no probado

- **Reintentos con backoff y límite coste/ventana** — diferidos (backlog S142);
  no hay código que probar.
- **Conteo de statements SQL** en `countStatusGlobal`/`countStatus` — ya cubierto
  en S142; el reviewer revisa el SQL real.
- **`warn` de JSON corrupto en `resumeOnStartup`** — ya cubierto (S142); S143
  solo documenta que el GET **no** emite `warn` (N3).
- **Umbrales de retrieval y recall** — regresión pura vía eval; no se añaden
  fixtures nuevos de recall.
- **UI de estados del reindex** — sin cambios en S143; N2 es solo verificación
  documental del cap ya existente.
