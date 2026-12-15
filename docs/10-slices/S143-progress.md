# S143 — Deuda técnica de embeddings (M3, N1–N4, NN1)

**Estado:** Completado
**Inicio:** 2026-12-14
**Fin:** 2026-12-14

> `Draft` → `Aprobado` → `En progreso` → `Completado`.
> Solo el usuario cambia `Draft` a `Aprobado`.

## Descripción

S143 cierra la deuda operativa diferida de S142 sobre el scheduler/estado del
reindex de embeddings: garantiza el `pending` del PUT de forma explícita (no por
intercalado de microtasks), precisa la semántica de `interrupted` al reanudar,
unifica el tope de polling, decide la política de `warn` del JSON corrupto en
GET, blinda la limpieza de `activeRun` y justifica el camino manual-desactivado.
Evalúa (y recomienda diferir) reintentos con backoff y límite de coste/ventana
remoto. Es un slice `chore`/deuda: no cambia umbrales S136/S137, no toca el
manifiesto del send y no hay bump de versión ni release.

## RFC

### Problema

Diferido en `S142-review.md` (segunda review, "Deuda persistente") y
`S142-progress.md` (`## Deferred`). Con evidencia de archivo/línea:

1. **M3 — la garantía `pending` del PUT descansa en microtasks.**
   `configure-embedding.use-case.ts:121-123` escribe `pending` y llama
   `onTargetChanged` → `schedule()`. El scheduler escribe `running` en
   `executeRun` **después** de `await resolveConfig()`
   (`memory-embedding-reindex.service.ts:162-180`). La ruta responde
   `res.json(await getEmbeddingConfig.execute())` (`settings-embedding.routes.ts:52-54`),
   y ese `SELECT` de `settings` se resuelve un microtask antes de que el
   scheduler escriba `running`. La garantía depende de (1) que `resolveConfig`
   sea async, (2) que `executeRun` espere antes de escribir `running` y (3) que
   better-sqlite3 ejecute síncrono en el `await`. Un refactor o driver async
   invierte el orden y devuelve `running`. El test de ruta
   (`settings-embedding.routes.test.ts:93-118`) mockea todo y no pine la ordenación.

2. **N1 — `resumeOnStartup` etiqueta `interrupted` a un `pending` que nunca arrancó.**
   `memory-embedding-reindex.service.ts:119` pasa `startLoop("interrupted")`
   tanto para `pending` como para `running`. `pending` = "encolado, no iniciado";
   `interrupted` es impreciso (aunque se limpia al terminar).

3. **N2 — tope de polling 4 min vs "p. ej. 5 min".**
   `use-embedding-reindex-polling.ts:8` fija `4 * 60 * 1000` y el test lo exige
   (`embedding-settings.test.tsx:395-429`); el RFC/test plan de S142 decían
   "~5 min". Divergencia documental, sin bug.

4. **N3 — JSON corrupto silencioso en GET.**
   `get-embedding-config.use-case.ts:53-55` parsea con
   `parseEmbeddingReindexState` (idle silencioso); el `warn` solo existe en
   `resumeOnStartup` (`memory-embedding-reindex.service.ts:98-102`). El RFC S142
   decía "se loguea un warn", lo que en GET generaría ruido por petición.

5. **N4 — race de `finishRun` no real; blindaje opcional.**
   `finishRun` (`:136-138`) ya se engancha a fulfillment y rejection
   (`:129-132`). La review verificó que no hay frontera de macrotask en la que un
   `schedule()` se pierda; mover `activeRun = null` a un `finally` sería blindaje
   puramente defensivo.

6. **NN1 — camino manual-desactivado fuera del `try/catch`.**
   En `executeRun` (`:163-169`), el retorno temprano `!config` devuelve
   `manual ? reindex.execute() : EMPTY_RESULT` **fuera** del `try/catch`
   (`:198-270`). Un throw de `reindex.execute()` con config nula rechaza el run
   (→ 500 en `runNow`, silenciado en `schedule`). Mismo contrato de error que
   S137 (la ruta llamaba `execute()` directo), pero hoy no está documentado ni
   pineado.

7. **Reintentos con backoff y límite de coste/ventana remoto** — evaluados en
   `S142 Deferred`, sin decisión: fallos por memoria se cuentan y se reintentan
   con el botón manual; no hay backoff automático ni tope de coste/ventana.

### Restricciones

- **Hexagonal.** Cambios en `application/` sin importar `infrastructure/`. El
  servicio/scheduler y los use cases siguen en `application/`; la ruta y el repo
  real solo se tocan para el test de integración de M3 (test, no producción).
  Identificadores y comentarios en inglés; copy solo i18n.
- **Sin regresiones S136/S137/S142.** No se tocan `SEMANTIC_WEIGHT`,
  `SEMANTIC_THRESHOLD`, presupuesto, orden ni motivos; el fallback léxico sigue
  bit-igual; el DTO `EmbeddingReindexStateDTO` no cambia de forma.
- **`countStatus` por conversación en el manifiesto del send NO se toca** — es
  correcto: es el scope del send, no el global. No consolidar ni reordenar.
- **Sin dependencias nuevas, sin migración, sin cambios de `package.json`/lockfile**
  ni de `EXPORT_SCHEMA_VERSION`. Sin timers frágiles en tests de backend: el
  scheduler no usa `setTimeout`/`sleep`; el polling sigue siendo solo frontend.
- **Privacidad.** El estado/DTO/logs nunca contienen texto de memoria, título,
  descripción, vector ni API key; solo códigos de error. Cualquier `warn` de JSON
  corrupto no debe volcar el contenido.
- **Proceso local único.** Sin coordinación distribuida.
- **500 líneas / dead-file / feature isolation** en frontend (los componentes
  afectados ya cumplen; no crecer).
- **Sin red en tests/eval.** Fake determinista (`deterministic-embedding`) y
  SQLite temporal para integración.

### Opciones consideradas

| Grupo | Opción | Ventajas | Costes | ¿Elegida? |
| ----- | ------ | -------- | ------ | --------- |
| M3 | A. Diferir `startLoop` con `setImmediate` en `schedule()` (con `activeRun` prometido desde ya) | Determinista: el check phase corre tras el flush de la respuesta; sin depender de que `resolveConfig` sea async | Reescribir `schedule()` para mantener `whenIdle`/`runNow` correctos | **Sí** |
| M3 | B. `queueMicrotask` en `schedule()` | Barato | Sigue intercalándose en el mismo drenaje de microtasks; aún depende de que `resolveConfig` ceda | No |
| M3 | C. Aceptar `running` inmediato y documentarlo | Cero código | No cumple el requisito de garantizar `pending` | No |
| N1 | A. `interrupted` solo para `running`; `pending` reanuda limpio (sin código) | Semántica exacta: "encolado" ≠ "interrumpido" | Cambiar el test `it.each(["pending","running"])` actual | **Sí** |
| N1 | B. Mantener `interrupted` para ambos, documentar | Cero código | Impresión falsa en el DTO | No |
| N2 | A. Adoptar 4 min como tope canónico y documentar | Cero código; ya implementado y testeado | Solo actualizar la prosa del RFC/test plan | **Sí** |
| N2 | B. Cambiar a 5 min (constante + test + UI) | Alineación literal con "~5 min" | Churn sin beneficio de usuario; 120 polls de 2s bastan | No |
| N3 | A. GET en silencio (idle tolerante); `warn` solo en `resumeOnStartup` | Sin ruido por poll; el GET no tiene logger inyectado | Documentar la desviación del RFC S142 | **Sí** |
| N3 | B. `warn` en GET sin volcar contenido | Consistente con la letra del RFC S142 | Ruido cada 2s durante un run + en cada carga de config | No |
| N4 | A. `activeRun = null` en un `finally` (una sola vía de cleanup) | Invariante expresado en un solo punto; sobrevive refactors | Cambio defensivo; riesgo bajo | **Sí** |
| N4 | B. Dejar como está, documentar "no es bug" | Cero código | El `.then(ok, err)` doble es fácil de romper en el futuro | No |
| NN1 | A. Dejar manual-desactivado fuera del `try/catch`, justificar y testear | Mismo contrato de error que S137; un fallo de BD real es un 500 legítimo, no un "reindex failed" | Documentar explícitamente | **Sí** |
| NN1 | B. Meterlo dentro del `try/catch` (`failed` + `unknown`) | Uniformidad con el camino activo | Enmascara un error de infraestructura como resultado de reindex | No |
| Reintentos | A. **Diferir** reintentos con backoff | Mantiene el modelo simple (manual retry); sin reenvío extra de texto remoto | Sin recuperación automática de blips transitorios | **Sí** |
| Reintentos | B. Backoff automático por lote | Recupera blips sin acción del usuario | Coste/privacidad remoto, interacción con `shouldStop`/single-flight, mayor superficie | No (diferir) |
| Coste/ventana | A. **Diferir** límite de coste/ventana | El reindex ya es opt-in, explícito, secuencial y cancelable | Sin tope duro de gasto remoto | **Sí** |
| Coste/ventana | B. Tope de memorias/ventana por run | Protege el gasto | UX de reanudación parcial/"continuar", contradice "correr hasta completar" | No (diferir) |

### Decisión

- **M3 — `pending` determinista.** `schedule()` deja de arrancar el run en el
  mismo tick: encola `startLoop` con `setImmediate` (macrotask del check phase,
  estrictamente posterior al flush de la respuesta HTTP) y expone `activeRun`
  como una promesa que se resuelve cuando ese arranque diferido termina, para que
  `whenIdle()`/`runNow()` sigan compartiendo el run. El PUT ya escribió `pending`
  en el `setMany` del use case; el GET de la ruta lee ese `pending` antes de que
  el scheduler escriba `running`. No depende de que `resolveConfig` sea async ni
  del driver. Un segundo `schedule()` antes de que corra el `setImmediate` no
  pierde la intención de rerun: los flags no se limpian al arrancar el run
  diferido de forma que se pise esa solicitud. **Test de integración:** cablear
  `DrizzleSettingsRepository` (SQLite temporal) + `ConfigureEmbeddingUseCase` +
  `MemoryEmbeddingReindexService` + `GetEmbeddingConfigUseCase` (fake de
  embedding sin red) y asertar que, tras el `onTargetChanged`, la primera
  lectura del estado es `pending` y solo después de drenar el `setImmediate`
  pasa a `running`.
- **N1 — `interrupted` solo para `running`.** `resumeOnStartup()` pasa
  `initialErrorCode` según el estado persistido: `running` → `"interrupted"`
  (murió a mitad de vuelo); `pending` → `null` (nunca arrancó; no hubo
  interrupción). El test `it.each(["pending","running"])` se divide en dos con
  aserciones distintas.
- **N2 — tope canónico 4 min.** Se adopta 4 min (240 s, ~120 polls de 2 s) como
  valor definitivo; la constante y el test ya coinciden y la decisión se
  documenta en S143 (sin reescribir los docs históricos de S142). Sin cambio de
  código.
- **N3 — GET en silencio.** `get-embedding-config` sigue parseando corrupto →
  `idle` sin logger (el use case no lo inyecta y no emite `warn`); el `warn` sin
  volcar contenido permanece solo en `resumeOnStartup`. Se documenta la
  desviación del RFC S142 y el test de JSON corrupto en GET pinea `idle` sin
  mutar `settings` (silencio y sin efectos laterales).
- **N4 — cleanup en `finally`.** La limpieza de `activeRun` se expresa en una sola
  vía (`finally` sobre el run, o `.finally` equivalente) en lugar del doble
  `.then(ok, err)`. Comportamiento idéntico hoy; test de que tras un throw el run
  queda liberado y un `runNow()` posterior arranca un run nuevo.
- **NN1 — fuera del `try/catch`, justificado.** El camino manual-desactivado
  (`!config`) devuelve `manual ? reindex.execute() : EMPTY_RESULT` sin capturar:
  un fallo inesperado de BD es un error de servidor legítimo (→ 500), no un
  "reindex failed"; coincide con el contrato S137. Se documenta en el código y se
  pine con un test (devuelve el resultado del use case; un throw rechaza
  `runNow`).
- **Reintentos/backoff y coste/ventana: diferir (confirmado por el usuario el
  2026-12-14).** Ambos son features, no deuda: reintentos con backoff
  reenviarían texto de memoria a proveedores remotos y complicarían
  `shouldStop`/single-flight; un tope de coste/ventana exige UX de reanudación
  parcial. Se registran como fuera de alcance (backlog). El modelo actual
  (fallos contados + botón manual + cancelación) sigue siendo la base.

### Fuera de alcance

- Reintentos automáticos con backoff por proveedor → backlog (§06; S142 Deferred).
- Límite de coste/ventana del reindex remoto → backlog (S142 Deferred).
- `countStatus` per-conversación en el manifiesto del send (correcto, no se toca).
- `sqlite-vec`/ANN, RAG de mensajes/lorebooks, reranking, memoria entre
  conversaciones → backlog S137/PM.
- UX de contexto de S144, tokenizer (S139), políticas de contexto (S138).
- Release/bump de versión: S143 es `chore`, no publica.

### Riesgos

- **`setImmediate` en `schedule()` cambia el timing observable.** Mitigación:
  `activeRun` se asigna en el mismo tick, así que `whenIdle()`/`runNow()` y el
  coalesce/rerun no pierden el run; test específico de coalesce tras el arranque
  diferido.
- **`pending` sin arrancar en tests que usan el servicio sin drenar el check
  phase.** Mitigación: los tests del servicio deben drenar el `setImmediate`
  (fake timers o `await whenIdle()`); el test plan lo fija.
- **Cambio de semántica de `interrupted`.** Un cliente que leyera `interrupted`
  en un `pending` reanudado ya no lo verá; es más correcto y la UI no distingue.
- **Documentar NN1 sin cambiar contrato.** El POST manual desactivado que lanza
  sigue devolviendo 500, igual que S137; riesgo solo si alguien esperaba
  `{failed:…}`.
- **Regresión de retrieval.** Se mitiga corriendo el eval S137 y el escenario
  target-change de S142 sin cambios.

## Plan de eval

Obligatorio: cambia el comportamiento de reindex/scheduler/estado (transiciones
y etiquetas), no la calidad del retrieval.

- **Fixtures:** fake determinista sin red (`deterministic-embedding`) para los
  tests de servicio/use case; SQLite temporal (`buildDatabase` + `runMigrations`
  + `DrizzleSettingsRepository` real) para la integración de M3; reutilizar el
  escenario target-change de S142 como guard de regresión.
- **Métricas/contratos (no recall):** (1) orden de transición `pending` antes que
  `running` tras el PUT (integración); (2) `errorCode` de reanudación
  (`running`→`interrupted`, `pending`→`null`); (3) tope de polling = 240 s con
  parada y sin timers residuales; (4) GET corrupto → `idle` sin `warn`; (5)
  `activeRun` liberado tras éxito y tras throw; (6) contrato manual-desactivado
  (resultado S137 / throw → reject).
- **Baseline:** S142 verde: 190 archivos / 1389 tests backend, 99 / 550 frontend,
  eval 6 / 124; `pnpm check` 7/7 arquitectura.
- **Umbral:** los umbrales S137 (recall ≥ 0,8, irrelevantes ≤ 0,2, presupuesto,
  fallback bit-igual) **no cambian**; el eval S137 y el escenario target-change
  S142 deben seguir verdes. Los nuevos tests de S143 deben pasar sin tocar esos
  umbrales.

## Criterios de aceptación

- [x] M3: PUT responde `pending` de forma determinista; `schedule()` difiere el
      arranque con `setImmediate` y `activeRun` queda prometido desde el mismo
      tick; test de integración con `DrizzleSettingsRepository` real que aserta
      `pending` antes que `running`.
- [x] N1: `resumeOnStartup()` usa `interrupted` solo para `running`; `pending`
      reanuda sin código; tests separados.
- [x] N2: tope de polling canónico en 4 min, decisión documentada en S143.
- [x] N3: GET con JSON corrupto → `idle` silencioso; `warn` solo en
      `resumeOnStartup`; test que pine `idle` sin mutar `settings` en GET.
- [x] N4: `activeRun = null` en un `finally` (una sola vía); test de que un throw
      libera el run y un `runNow()` posterior arranca limpio.
- [x] NN1: manual-desactivado documentado fuera del `try/catch`; test que pine el
      contrato (resultado S137 / throw → reject).
- [x] Reintentos/backoff y coste/ventana evaluados y diferidos, registrados en
      backlog/Deferred.
- [x] `countStatus` per-conversación del send intacto; umbrales S136/S137 intactos;
      fallback léxico bit-igual (regresión eval).
- [x] `pnpm check`, tests backend/frontend, `pnpm build`, `pnpm audit --prod` y
      `pnpm eval` en verde.
- [x] `CHANGELOG` bajo `[Unreleased]` (inglés); sin bump de versión ni release.

## Decisiones aprobadas (2026-12-14)

Revisadas y aprobadas en nombre del usuario (revisión delegada del RFC el
2026-12-14; el usuario confirmó explícitamente diferir retries/backoff y
coste/ventana remoto):

- **Retries/backoff y coste/ventana remoto:** diferir (fuera de alcance).
- **N2 polling cap:** adoptar 4 min, documentado en S143.
- **N3 warn policy:** GET en silencio e `idle` sin mutar `settings`; `warn` solo
  en `resumeOnStartup`.
- **N1 label semantics:** `interrupted` solo para `running`; `pending` limpio.
- **N4:** aplicar `finally` defensivo para liberar `activeRun`.
- **NN1:** dejar manual-desactivado fuera del `try/catch`, justificado y testeado.

## Red tests

- **Comando:**
  `pnpm --filter @workspace/backend exec vitest run src/application/services/embedding/memory-embedding-reindex.service.test.ts src/infrastructure/adapters/secondary/drizzle/repositories/drizzle-embedding-reindex.integration.test.ts src/application/use-cases/memory/get-embedding-config.use-case.test.ts`
- **Fallo esperado:** 4 fallos runtime por comportamiento (no imports/mocks):
  M3a y M3b porque `reindex.execute` se llama tras drenar microtasks; N1b
  porque `pending` reanudado escribe `interrupted`; M3c integración porque la
  primera lectura del GET devuelve `running` en vez de `pending`.
- **Salida relevante:**

  ```text
  × defers the run start until after the microtask drain
  × assigns activeRun in the same tick and shares the deferred run
  × resumeOnStartup resumes a persisted pending state without an error code
  × keeps the persisted reindex pending until the check phase starts the run
  Test Files  2 failed | 1 passed (3)
       Tests  4 failed | 32 passed (36)
  ```

  Suite completa: `pnpm --filter @workspace/backend test` → 4 fallos / 1391
  pasados. Pins verdes: N1a, N3 idle sin mutar settings, N4/N4b cleanup,
  NN1a/NN1b. Frontend N2 verificado: `embedding-settings.test.tsx` 20/20.

## Decisiones

Implementación cerrada contra el RFC aprobado y los fixes de la segunda review.

- **M3 — arranque diferido explícito.** `schedule()` encola el primer run con
  `setImmediate` (fase check, después del flush HTTP) y `startLoop()` asigna
  `activeRun` en el mismo tick, de modo que `whenIdle()`/`runNow()` y el
  coalesce comparten el run diferido. Antes de ceder se reinician
  `rerunRequested`/`stopRequested` (`preserveScheduledFlags`) para conservar un
  rerun solicitado durante la espera; tras el `setImmediate`, si no hay
  `cancel()`, se limpia `stopRequested` para que un `schedule()` coalescido no
  aborte el primer run aún no iniciado (fix `3f2ffb4`).
- **N1 — reanudación.** `resumeOnStartup()` usa `errorCode: "interrupted"` solo
  cuando el estado persistido es `running`; un `pending` reanuda con
  `errorCode: null`. Tests separados para ambos casos.
- **N2 — tope de polling.** Se adopta 4 min (240 s) como valor canónico y se
  documenta en S143, sin cambios de código (constante y test ya coincidían).
- **N3 — GET silencioso.** `get-embedding-config` mantiene el parseo tolerante a
  `idle` sin logger y sin mutar `settings`; el `warn` por estado corrupto sigue
  solo en `resumeOnStartup`. El test de GET pinea `settings.set`/`setMany` no
  llamados.
- **N4 — cleanup.** `activeRun` se libera en una única vía (`finally` del
  `runLoop`), después de éxito o throw; `finishRun` desaparece.
- **NN1 — manual-desactivado.** El retorno temprano `!config` sigue fuera del
  `try/catch`, con comentario explicando que un fallo real propaga como 500
  (contrato S137) en vez de reportarse como reindex fallido; tests de resultado y
  de rechazo.
- **Test de integración M3.** Usa `DrizzleSettingsRepository` real sobre SQLite
  temporal (migraciones + `resolveEmbeddingConfig` real) y un fake `gate` para
  `reindex.execute`, y aserta `pending` → `running` → `completed` en el orden de
  lectura. El nombre `drizzle-embedding-reindex.integration.test.ts` indica que
  el test ejercita el repo Drizzle real.
- **Alcance.** Sin migración, dependencias, `package.json`/lockfile,
  `EXPORT_SCHEMA_VERSION` ni cambios en umbrales S136/S137 o en `countStatus`
  per-conversación del manifiesto del send. Reintentos/backoff y coste/ventana se
  difieren (confirmado por el usuario) y quedan en `Deferred`.

## Verificación

- **Tests targeted (rojo → verde):** antes de implementar, 4 fallos / 32 pasados
  (M3a, M3b, N1b, M3c); tras implementar, **36/36** pasados.
- **Backend:** `pnpm --filter @workspace/backend test` → **191 archivos / 1395
  tests** pasados.
- **Frontend:** `pnpm --filter @workspace/frontend exec vitest run` → **99
  archivos / 550 tests** pasados.
- **Eval:** `pnpm --filter @workspace/backend eval` → **6 archivos / 124 tests**
  pasados.
- **`pnpm check`:** arquitectura **7/7**; typecheck y lint **5/5** paquetes
  pasados.
- **`pnpm build`:** **4/4 tareas** correctas (backend, frontend, shared y
  website).
- **`pnpm audit --prod`:** `No known vulnerabilities found`.
- **`git diff --check`:** sin errores.
- **Release audit:** `docs/10-slices/S143-release.md` — READY WITH NOTES; sin
  dry-run de release porque el diff no toca `package.json`, lockfile, módulos
  nativos ni packaging.
- **CI:** `Checks` verde en el PR #182 (2m36s).
- **Release dry-run:** no aplica (sin cambios de `package.json`/lockfile,
  packaging ni módulos nativos).
- **Prueba manual:** no realizada; la lógica está cubierta por tests unitarios y
  de integración.

## Review

- **Estado:** PASS WITH NOTES
- **Informe:** `docs/10-slices/S143-review.md` (review inicial y segunda review
  de fixes, ambas PASS WITH NOTES).
- **Bloqueantes resueltos:** ninguno (sin bloqueantes ni mayores).
- **MINOR corregidos en `3f2ffb4`:** el `stopRequested` de un `schedule()`
  coalescido ya no aborta el primer run diferido (test M3b pinea
  `shouldStop === false`), y NN1b aclara que el camino `schedule()` con config
  nula nunca invoca `reindex.execute`. El MINOR de CHANGELOG se resuelve en esta
  etapa documental.
- **Residual:** limitación teórica de double-run/zero-overwrite en el coalesce
  durante el defer, documentada en `Deferred`.

## Deferred

- Reintentos automáticos con backoff por proveedor → backlog (§06; confirmado
  diferir el 2026-12-14).
- Límite de coste/ventana del reindex remoto → backlog (confirmado diferir el
  2026-12-14).
- `countStatus` per-conversación en el manifiesto del send (sin cambios;
  correcto: es el scope del send, no global).
- Limitación teórica del coalesce durante el defer: si un segundo `schedule()`
  llega mientras corre el `setImmediate`, el primer run hace el trabajo completo
  y el rerun preservado es un no-op que sobrescribe el `completed` con ceros. No
  es alcanzable por HTTP (un segundo PUT es otro macrotask y el `setImmediate`
  dispara antes); si se aborda, colapsar el `schedule()` coalescido en un único
  run.
- NIT aceptado: el nombre `drizzle-embedding-reindex.integration.test.ts` se
  mantiene; el prefijo indica que ejercita `DrizzleSettingsRepository` real.
- Release/bump de versión: fuera de este slice; la auditoría de preparación de
  release está en `docs/10-slices/S143-release.md` (READY WITH NOTES).

## Commits

1. `7dd30e5` `docs(slice): add S143 RFC`
2. `662b3cc` `docs(slice): approve S143 RFC`
3. `6e95d77` `docs(slice): add S143 test plan`
4. `6df2281` `test(backend): add S143 red tests for reindex debt`
5. `4df4b8e` `docs(slice): record S143 red tests`
6. `8b3d3a2` `fix(backend): harden embedding reindex scheduling and resume`
7. `3f2ffb4` `fix(backend): avoid aborting a deferred reindex on coalesced schedule`
8. `53b1426` `docs(slice): add S143 review report`
9. `c12bf41` `docs(slice): update S143 docs and changelog`
10. `0b7f61c` `docs(slice): add S143 release readiness`
11. `219733f` `fix(embeddings): harden embedding reindex scheduling and resume (#182)` (squash merge)
12. `25a6f3c` `docs(slice): mark S143 complete after merge (#183)`
