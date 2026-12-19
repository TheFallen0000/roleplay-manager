# S146 — Review

**Estado:** PASS WITH NOTES
**Revisor:** slice-reviewer
**Fecha:** 2026-12-19

## Veredicto: PASS WITH NOTES

Revisé el RFC (`S146-progress.md`), el test plan (`S146-test-plan.md`) y el diff completo de `feat/S146-embedding-guardrails` (shared, backend, frontend, tests). No encontré bloqueos ni defectos de seguridad/corrección. La implementación cumple todos los criterios de aceptación; quedan tres notas menores (CHANGELOG pendiente de la etapa docs, tres huecos de cobertura no críticos y un NIT de clasificación conservadora).

> Limitación de entorno: `shell`/`git` no están disponibles en esta sesión, así que no pude ejecutar `git status` ni reejecutar las suites. Basé la revisión en lectura directa de archivos; los resultados reportados por el orquestador (`pnpm check` 7/7, backend 198/1559, frontend 103/575, eval 7/150, typechecks verdes) son coherentes con lo que leí (todas las suites de test existen y no hay asserts vacíos).

## Hallazgos por severidad

### MINOR

**1. CHANGELOG `[Unreleased]` vacío — `CHANGELOG.md:8-10`**
El criterio de aceptación #13 exige una entrada en inglés bajo `[Unreleased]`. Hoy está vacío. Es trabajo de la etapa `slice-docs` (posterior a esta revisión), no un defecto de código; lo señalo para que no se cierre el slice sin ella. Versión raíz sigue en `1.60.0` (correcto, sin bump).

**2. Hueco de cobertura: lote fallido consumiendo el tope remoto — `reindex-memory-embeddings.use-case.test.ts`**
El código es correcto (`indexed+failed ≤ limit`, `result.failed += batch.length` en `reindex-memory-embeddings.use-case.ts:142-148`), y tracé manualmente el caso límite=16 / 20 memorias con primer lote fallido → `{indexed:0, failed:16, missing:20, limitReached:true}` (correcto). Pero no hay un test que combine `resolveRemoteLimit` + un lote que devuelve `null` (el test "counts a failed batch…" no activa tope). Sugerencia: añadir un caso `locality:"remote", remoteLimit:16` con `embedTexts.mockResolvedValueOnce(null)`.

**3. Hueco de cobertura: `shouldStop` que se activa *durante* el `sleep` — `memory-embedding.service.test.ts`**
El código lo maneja (`embedTexts` consulta `shouldStop` después de `await sleep(delay)` en `memory-embedding.service.ts:137`). El test existente ("stops retrying when shouldStop becomes true") usa `shouldStop: () => true` desde el inicio (antes del primer sleep), así que no ejercita el chequeo post-sleep. Caso borde menor; el comportamiento es correcto.

**4. Hueco de cobertura: `remoteReindexLimit` corrupto en lectura**
`parseEmbeddingRemoteReindexLimit` (mismo patrón que `parseEmbeddingRetryMaxAttempts`) no tiene un test de lectura tolerante específico (sí lo tiene maxAttempts vía `resolveEmbeddingConfig`). El código es correcto (default 200 + clamp). Cobertura menor.

### NIT

**5. `classifyEmbeddingTargetUrl` clasifica hostnames alfabéticos con puerto y sin esquema como `remote` — `embedding-target-locality.ts:15-27`**
`new URL("localhost:11434")` parsea `localhost` como *scheme* (no lanza) y devuelve `hostname === ""`, por lo que `parseHostname` retorna `""` y el clasificador cae en `remote`. Afecta a entradas como `localhost:11434`, `foo.local:11434`, `x.ts.net:443` (sin `http://`). Es **conservador** (nunca menos cauteloso, que es lo que el RFC permite) y en la práctica no alcanzable: el adaptador Ollama hace `fetch(\`${baseUrl}/api/embed\`)` y esas URLs sin esquema fallarían igual; `instance.url`/`provider_openai_compatible_url` son siempre URLs completas. Sugerencia opcional: intentar el parse con prefijo `http://` primero cuando no hay `://` presente.

## Verificado — sin hallazgos

**1. Cumplimiento de criterios de aceptación** — Los 13 criterios del RFC están implementados y testeados: `EmbeddingProviderError {kind, httpStatus}`, `RemoteReindexConfirmationRequiredError` (409, `details.pendingMemories`), `DomainError.details?` opcional, `error-handler` emite `{error:{code,message,details?}}` (`error-handler.ts:137-150`), adaptadores Ollama/OpenAI traducen a `EmbeddingProviderError` sin regex/message matching (clasificación por `instanceof`+`kind` en `embedding-retry.ts:30-47`), política compartida con perfiles `reindex`/`interactive` (default interactive), límites compartidos en `shared/src/lib/embedding-guardrails.ts`, PUT aditivo con `retry`/`remoteReindexLimit`/`confirmRemoteReindex`, DTOs aditivos, resolvedor único de localidad, tope exacto y confirmación backend.

**2. Privacidad** — Los tests de privacidad **no están vacíos** (evitado el fallo S142 M1): `memory-embedding.service.test.ts:809-880` usa sentinel `S146_SECRET_MEMORY_TEXT` y aserta `not.toContain` en los args del logger, además de verificar los campos estructurados (`provider`/`model`/`kind`/`httpStatus`/`attempt`). `logFailedAttempt` (`memory-embedding.service.ts:268-291`) nunca loguea `message`/texto/vector/clave. `memory-embedding-reindex.service.test.ts:745-776` aserta que el error crudo no llega a pino (`logger.error.mock.calls[0][1] === undefined`) y que el sentinel no aparece en estado ni logs. Estado serializa solo claves conocidas (`embedding-reindex-state.ts:129-148`). El error 409 expone solo `pendingMemories` y un `message` fijo sin secretos. `countStatusGlobal` solo se consulta en el camino 409 (`configure-embedding.use-case.ts:126-145`).

**3. Reintentos** — Clasificación estructurada sin strings (`isRetryableEmbeddingError` solo `instanceof`+`kind`; test con `new Error("transient 429 timeout")` → false). Traducción en ambos adaptadores (status/Abort/SDK/mismatched/no-JSON) cubierta por `ollama-embedding.test.ts` y `openai-compatible-embedding.test.ts`. `embedTexts` con `sleep`/`random` inyectables, backoff exponencial con jitter neutral (test exacto `[500,1000,2000]`), deadline interactivo que **no aborta** la petición en vuelo (test con `deferred` + `advanceTimersByTimeAsync`), kill-switch off = 1 intento, retry por lote, fallo final → `null` (fallback léxico intacto), `shouldStop` entre intentos, éxito cuenta `indexed`, sin contador persistido, sin timers reales (`vi.getTimerCount()===0`).

**4. Localidad y confirmación** — Clasificador puro conservador (IPs/hostnames/vacío→remote), un único resolvedor cableado una sola vez en `app-container.ts:434-445` y compartido por Configure/Get/reindex (mismo `ollamaBaseUrl`/`instance.url`/`provider_openai_compatible_url` que los adaptadores reales — verificado contra `provider-registry.ts`). `ConfigureEmbeddingUseCase` persiste guardrails sin tocar target/dimension/estado ni disparar callbacks/conteo (test "persists only the guardrail keys…"). 409 solo en cambio a remoto sin flag; `countStatusGlobal` solo en ese camino; con flag → 200+pending; target sin cambios/local/desactivar sin 409. Contrato `pending` S142 intacto. `details` exacto y aditivo. Ruta Zod con límites shared. Tests y UI manejan `ApiClientError.details`.

**5. Tope remoto** — Solo remoto; truncado exacto del último lote (500/200 → `[16×12, 8]`, `indexed+failed===200`); frontera 200/200 → `limitReached:false`; stale consume tope; corte del bucle exterior; manual y automático mismo tope; sin auto-resume; scheduler persiste `limitReached` solo en `completed`; `runNow` devuelve el flag; serialización solo cuando true, parser ausente→false / no-booleano→idle; rollback/round-trip cubiertos; eager/retrieval sin tope.

**6. Preservación S142/S143/S145** — Single-flight, cancelación entre lotes, `activeRun` liberado en `finally`, coalesce diferido (`setImmediate`) y colapso S145, `resumeOnStartup` solo pending/running, `cancelled` escribe idle, polling 4 min intactos (`use-embedding-reindex-polling.ts`). Wiring de `app-container` correcto (resolvedor compartido, `resolveRemoteLimit`, `embeddingRepository` inyectado en Configure).

**7. Frontend** — Componentes nuevos importados (dead-file OK, check:arch 7/7), aislamiento en `components/provider/`, todos ≤500 líneas (`embedding-settings.tsx` 467, `embedding-guardrails.tsx` 127, dialog 84, status 62), i18n en/es tuteo sin hardcode (claves presentes en ambos diccionarios; test "uses the translation dictionary instead of hardcoded copy"), diálogo accesible (`role=dialog`, `aria-labelledby`, foco), `targetLocality` sustituye el heuristic `provider === "openai-compatible"`, aviso de límite en `EmbeddingReindexStatus`, flujo 409 + confirmación reenvía PUT con `confirmRemoteReindex:true`, polling/estado S142 no rotos, `lib/api` agnóstico (`ApiClientError.details` propagado en `client.ts`).

**8. Hexagonal/shared puro/sin migración/`EXPORT_SCHEMA_VERSION`/sin bump** — Sin dependencias nuevas, sin migraciones nuevas (última `0024_context_overrides`), `EXPORT_SCHEMA_VERSION` sigue `1`, root `package.json` sigue `1.60.0`, sin cambios de contratos S138/S139/S144.

**9. Determinismo** — `deterministic-embedding.ts` extendido con `failTransientlyBeforeSuccess(n)`/`failWith(kind, status)`/`embedCalls` (sin red), SQLite temporal en integración (`drizzle-embedding-guardrails.integration.test.ts`), sin sleeps reales.

**10. Casos borde revisados manualmente (sin fallos)** — `configure` con `retry` parcial (cubierto), `maxAttempts` global <2 interactivo (clamp correcto), persistencia/tolerancia de claves (cubierto), `limitReached` con lote fallido (correcto, ver MINOR #2), cancelación durante sleep (correcto, ver MINOR #3), `resumeOnStartup` con `limitReached` (cubierto), error 409 sin sesión/secretos (cubierto), rollback JSON (cubierto).
