# S146 — Test plan (guardrails de embeddings: retry con backoff + tope/confirmación remota)

**Estado:** Aprobado
**Rama:** `feat/S146-embedding-guardrails`
**Contrato:** `docs/10-slices/S146-progress.md` (Aprobado)
**Fecha:** 2026-12-19

> Matriz mínima: un test por criterio de aceptación + negativos clave. Tests
> deterministas sin red ni sleeps reales. `shared/` no tiene runner → los tests
> del módulo puro (`embedding-guardrails.ts`) viven en backend (como
> `context-overrides.test.ts` en S144). El `slice-test-author` lo implementa en
> Flash; el `slice-reviewer` lo contrasta en V4 Pro.

## Resumen del contrato

S146 no cambia umbrales/pesos/fallback de S136/S137 ni el manifiesto del send.
Añade: (1) `EmbeddingProviderError { kind: "transient"|"invalid-response"|"permanent", httpStatus }` y `RemoteReindexConfirmationRequiredError` (409, `details.pendingMemories`); (2) política de retry compartida en `MemoryEmbeddingService.embedTexts` con perfiles `reindex`/`interactive` (default), `sleep`/`random` inyectables, `shouldStop` entre intentos y kill-switch; (3) localidad por URL efectiva (un solo resolvedor); (4) tope de memorias/run solo para targets remotos con truncado exacto y `limitReached`; (5) PUT aditivo con `retry`/`remoteReindexLimit`/`confirmRemoteReindex` y confirmación backend (409); (6) DTO/API aditivos y propagación de `details` en el cliente frontend.

## Matriz por área

`R`=runtime-red, `G`=ya verde (pin/regresión), `T`=type-red.

| # | Área | Caso | Rojo | Aserción clave | Archivo |
| - | ---- | ---- | ---- | -------------- | ------- |
| SH1 | Shared puro | `EMBEDDING_RETRY` (`min 1 / max 5 / default 3 / enabledDefault true`) y `EMBEDDING_REINDEX_REMOTE_LIMIT` (`1/10000/200`); `clampEmbeddingMaxAttempts`/`clampRemoteReindexLimit` (enteros): `0→1`, `99→5`, `-5→1`, en-rango idéntico; `0→1`, `999999→10000` | T/R | constantes exactas; clamp devuelve límite | nuevo: `src/application/services/embedding-guardrails.test.ts` (importa `@workspace/shared/lib/embedding-guardrails`) |
| LOC1 | Localidad puro | `classifyEmbeddingTargetUrl`: `localhost`, `127.0.0.1`, `127.8.8.8`, `[::1]`, `10.0.0.5`, `172.16.0.1`, `192.168.1.10`, `169.254.0.1`, `[fe80::1]`, `100.64.0.1`, `foo.local`, `x.ts.net`, `a.tailscale.b` → `"local"`; `api.openai.com`, `https://192.0.2.1`, `""`, `null`, `undefined` → `"remote"` | T/R | `"local"`/`"remote"` exactos; vacío/irresoluble → `remote` | nuevo: `src/application/services/embedding/embedding-target-locality.test.ts` |
| LOC2 | Localidad resolvedor | ollama → `OLLAMA_BASE_URL`; openai-compatible con instancia → `instance.url` (mock `findById`); sin instancia → setting `provider_openai_compatible_url`; config null/incompleta → `null` | R | resolvedor devuelve la URL efectiva y clasifica; `null` sin config | nuevo: `embedding-target-locality.test.ts` |
| ERR1 | Domain errors | `EmbeddingProviderError` expone `kind`/`httpStatus`; `RemoteReindexConfirmationRequiredError` = code `REMOTE_REINDEX_CONFIRMATION_REQUIRED`, 409, `details.pendingMemories`; `DomainError.details` opcional (ausente en errores viejos) | T/R | `instanceof DomainError`, campos exactos; `details` undefined por defecto | nuevo: `src/domain/errors.test.ts` |
| AD1 | Ollama embed | `fetch` `!ok` con 429/500/503/408 → `EmbeddingProviderError transient` + `httpStatus`; 400/401/403/404/422 → `permanent` + status; `AbortError` → `transient` sin status; body no-JSON o `embeddings` ausente/forma inválida → `invalid-response` | R | `error.kind`/`error.httpStatus`; no `ProviderError` genérico en `embed` | extender: `providers/ollama-embedding.test.ts` |
| AD2 | OpenAI-compat embed | `RateLimitError`(429)/`APIConnectionError`/`APIConnectionTimeoutError` → `transient`; `InternalServerError`(5xx) → `transient`+status; `BadRequestError`/`AuthenticationError`/`PermissionDeniedError`/`NotFoundError` → `permanent`; vectores mismatched → `invalid-response` | R | `error.kind`/`error.httpStatus`; SDK mock por clase de error | extender: `providers/openai-compatible-embedding.test.ts` |
| CLS1 | Clasificador | `isRetryableEmbeddingError`: `transient` (con/sin status) → true; `invalid-response`/`permanent` → false; `EmbeddingUnavailableError`/error desconocido → false | R | booleano exacto; sin match de strings (solo `instanceof`+`kind`) | nuevo: `src/application/services/embedding/embedding-retry.test.ts` |
| RET1 | Retry reindex | `adapter.embed` falla 2 veces `transient` y triunfa a la 3ª (profile `reindex`) | R | `embed` llamado 3 veces; devuelve vectores; `indexed` cuenta el éxito | extender: `memory-embedding.service.test.ts` |
| RET2 | Retry permanente | `embed` lanza `permanent`/`invalid-response` | R | sin reintento (1 llamada), `null` inmediato (fallback léxico intacto) | `memory-embedding.service.test.ts` |
| RET3 | Retry interactivo | timeout largo (`transient` sin status) en eager/retrieval | R | no reintenta (`retryOnTimeout:false`), `null`; 429/5xx sí reintenta (hasta `min(max,2)`) | `memory-embedding.service.test.ts` |
| RET4 | Perfil default | `embedTexts` sin `profile` → usa `interactive` (base 250ms, deadline ~2s); reindex pasa `profile:"reindex"` | R | delays/`maxAttempts` por perfil; default = interactive | `memory-embedding.service.test.ts` + `reindex-memory-embeddings.use-case.test.ts` |
| RET5 | Kill-switch | `embeddings_retry_enabled="false"` | R | 1 solo intento (comportamiento S142/S143) | `memory-embedding.service.test.ts` |
| RET6 | Cancelación/backoff | `shouldStop` true entre intentos → no reintenta; `sleep`/`random` inyectados con fake timers → delays exactos `base×2^n` con jitter fijo; deadline interactivo no aborta la petición en vuelo | R | `sleep` llamado con el delay esperado; nº de llamadas a `embed`; sin `setTimeout` real | `memory-embedding.service.test.ts` |
| PRV1 | Privacidad logs | reintento fallido/éxito loguea solo `provider`/`model`/counts/`errorClass`/`code`/`httpStatus`/`kind`/`attempt` | R | sentinel: el texto/vector/key **no** aparece en los args del logger (`not.toContain`) | `memory-embedding.service.test.ts` |
| CFG1 | resolveConfig | `resolveEmbeddingConfig` lee `embeddings_retry_enabled`/`embeddings_retry_max_attempts` → `EmbeddingRuntimeConfig.retry` (defaults); corrupto/fuera de rango → default/clamp; literales existentes sin `retry` compilan | T/R | `toMatchObject({ retry: { enabled, maxAttempts } })`; `resolveEmbeddingConfig` opcional no rompe fixtures | `embedding-config` vía `get-embedding-config.use-case.test.ts` |
| CFG2 | Configure persist | PUT solo guardrails (`retry`/`remoteReindexLimit`) → escribe las 3 claves; **no** toca provider/dimension/reindex_state; **no** llama `onTargetChanged`/`onTargetCleared`/`countStatusGlobal`; omitir campos conserva valores; `maxAttempts=0/99` → clamp 1/5 | R | `settings.setMany` recibe solo claves nuevas; `dimension`/estado intactos; clamps | extender: `configure-embedding.use-case.test.ts` |
| CFG3 | Get config | `GetEmbeddingConfigUseCase` devuelve `targetLocality`, `retry`, `remoteReindexLimit`; desactivado → `targetLocality:null` + valores persistidos/default | R | DTO con campos nuevos; null cuando `provider:null` | extender: `get-embedding-config.use-case.test.ts` |
| CNF1 | Confirmación 409 | PUT a target remoto (cambio) sin `confirmRemoteReindex` → 409; `countStatusGlobal` llamado **solo** en ese camino | R | `RemoteReindexConfirmationRequiredError`; `pendingMemories = countStatusGlobal({provider,model,dimension:null}).missing` | extender: `configure-embedding.use-case.test.ts` |
| CNF2 | Confirmación OK/negativo | con `confirmRemoteReindex:true` → 200 + reindex `pending`; cambio a local / target sin cambios / desactivar → sin 409 ni `countStatusGlobal` (mock `not.toHaveBeenCalled`) | R | `onTargetChanged` llamado; `countStatusGlobal` no llamado | `configure-embedding.use-case.test.ts` |
| ERR2 | Error body | error-handler emite `{ error: { code, message, details: { pendingMemories } } }` para el 409; `ApiErrorBody.details?` opcional | R | shape exacto; sin secretos | extender: `middlewares/error-handler.test.ts` |
| RUT1 | Ruta PUT | Zod acepta `retry`/`remoteReindexLimit`/`confirmRemoteReindex`; `maxAttempts:0`/`6`, `remoteReindexLimit:0`/`10001`, `retry.maxAttempts:"abc"` → 400; `confirmRemoteReindex` ausente OK | T/R | 400 con código `VALIDATION_ERROR`; 200 con body DTO nuevo | extender: `routes/settings-embedding.routes.test.ts` |
| TOP1 | Tope exacto | reindex remoto, 500 memorias, `resolveRemoteLimit→200` | R | `indexed+failed === 200` (último lote truncado a 8), `missing === 300`, `limitReached:true` | extender: `reindex-memory-embeddings.use-case.test.ts` |
| TOP2 | Tope frontera | 200 memorias, limit 200 → procesa 200, `missing=0`, `limitReached:false` | R | `false` (no impidió nada) | `reindex-memory-embeddings.use-case.test.ts` |
| TOP3 | Tope local/stale | target local → sin tope (corre completo); fila stale (text cambiado) consume tope | R | local no trunca; stale se reprocesa y descuenta del límite | `reindex-memory-embeddings.use-case.test.ts` |
| SCH1 | Scheduler | use case devuelve `limitReached:true` → estado `completed` persiste `limitReached:true`; `runNow` devuelve el flag; sin auto-resume (`resumeOnStartup` no relanza `completed`) | R | `readState().limitReached === true`; `completed` + `missing>0` | extender: `memory-embedding-reindex.service.test.ts` |
| ST1 | Estado DTO | serializa `limitReached` **solo cuando true** (ausente en idle/pending/running/failed y completed sin tope); parser: ausente→false, presente no-booleano→idle; round-trip true/false | R | `JSON.parse(serialize)` shape exacto; `parse...` round-trip | extender: `embedding-reindex-state.test.ts` |
| INT1 | Integración Drizzle | SQLite temporal + `DrizzleSettingsRepository` real + `ConfigureEmbeddingUseCase` + fake embedding sin red: PUT a remoto sin flag → 409 con `pendingMemories` real; con flag → 200 + `pending`; persistencia de guardrails round-trip vía GET | R | 409 body + conteo real; GET devuelve `targetLocality/retry/remoteReindexLimit` | nuevo: `repositories/drizzle-embedding-guardrails.integration.test.ts` (espejo S143) |
| FE1 | UI guardrails | `embedding-guardrails.tsx`: toggle `retry.enabled` + input `maxAttempts` (min/max shared) + input `remoteReindexLimit`; construye update `{ retry, remoteReindexLimit }` sin tocar target | T/R | labels accesibles (`getByLabelText`); update parcial correcto | nuevo: `components/provider/embedding-guardrails.test.tsx` |
| FE2 | UI confirm dialog | `embedding-remote-confirm-dialog.tsx`: `role="dialog"`, `aria-labelledby`, foco; muestra `details.pendingMemories`; reenvía PUT con `confirmRemoteReindex:true` | R | `getByRole("dialog")`; `pendingMemories` visible; segundo `setEmbeddingConfig` con flag | nuevo: `components/provider/embedding-remote-confirm-dialog.test.tsx` |
| FE3 | UI settings | sustituye `isRemote = provider === "openai-compatible"` por `config.targetLocality`; aviso «límite alcanzado; pulsa Reindexar» cuando `reindex.limitReached`; i18n en/es tuteo (smoke render `en`/`es` sin fallar) | R | `targetLocality==="remote"` muestra aviso; `limitReached` muestra el aviso de continuar | extender: `components/provider/embedding-settings.test.tsx` |
| FE4 | API client | `apiRequest`/`ApiClientError` propagan `error.details` (aditivo) | R | `err.details.pendingMemories` accesible; sin parsear strings | extender: `lib/api/client.test.ts` |

## Fixtures y builders (reutilizar, no reinventar)

- **Fake determinista:** extender `src/test-utils/deterministic-embedding.ts` con: `failTransientlyBeforeSuccess(n)` (rechaza `n` veces con `EmbeddingProviderError { kind:"transient" }` y luego `fakeEmbed`), `failWith(kind, httpStatus?)` (error estructurado directo), y contador de llamadas (`embedCalls`) para asserts `toHaveBeenCalledTimes`. Mantener `fail`/`missingEmbed` actuales.
- **Settings:** `buildSettings` (Map-backed con `stateWrites()`/spies) ya en `configure-embedding.use-case.test.ts` y `memory-embedding-reindex.service.test.ts`; reutilizar y ampliar con las claves nuevas.
- **Retry:** `sleep`/`random` inyectables + `vi.useFakeTimers()` para delays exactos; `shouldStop` con bandera mutable. Prohibidos timers reales.
- **Integración:** `mkdtempSync(join(tmpdir(),"rm-…"))` + `buildDatabase` + `runMigrations` + `DrizzleSettingsRepository` real (patrón `drizzle-embedding-reindex.integration.test.ts`); `DrizzleMemoryEmbeddingRepository` para `countStatusGlobal`; `ProviderInstanceRepository` fake (`findById` con `instance.url` remota). `resolveLocality`/`resolveRemoteLimit` inyectados (callbacks). Cerrar `sqlite.close()` + `rmSync` en `afterAll`.
- **Frontend:** `vi.hoisted` mocks (ya en `embedding-settings.test.tsx`); ampliar fixtures `EmbeddingConfigDTO` con `targetLocality`/`retry`/`remoteReindexLimit`; `hasTranslation`/`translate` de `@workspace/shared/i18n`.

## Comandos exactos

```sh
# Backend unit + integración (rojo esperado)
pnpm --filter @workspace/backend exec vitest run \
  src/application/services/embedding-guardrails.test.ts \
  src/application/services/embedding/embedding-target-locality.test.ts \
  src/application/services/embedding/embedding-retry.test.ts \
  src/domain/errors.test.ts \
  src/application/services/embedding/memory-embedding.service.test.ts \
  src/application/use-cases/memory/configure-embedding.use-case.test.ts \
  src/application/use-cases/memory/get-embedding-config.use-case.test.ts \
  src/application/use-cases/memory/reindex-memory-embeddings.use-case.test.ts \
  src/application/services/embedding/memory-embedding-reindex.service.test.ts \
  src/application/services/embedding/embedding-reindex-state.test.ts \
  src/infrastructure/adapters/secondary/providers/ollama-embedding.test.ts \
  src/infrastructure/adapters/secondary/providers/openai-compatible-embedding.test.ts \
  src/infrastructure/adapters/primary/middlewares/error-handler.test.ts \
  src/infrastructure/adapters/primary/routes/settings-embedding.routes.test.ts \
  src/infrastructure/adapters/secondary/drizzle/repositories/drizzle-embedding-guardrails.integration.test.ts
pnpm --filter @workspace/backend test      # suite completa backend
pnpm --filter @workspace/backend eval      # regresión S136/S137/S142 (debe seguir verde)

# Frontend
pnpm --filter @workspace/frontend exec vitest run \
  src/lib/api/client.test.ts \
  src/components/provider/embedding-guardrails.test.tsx \
  src/components/provider/embedding-remote-confirm-dialog.test.tsx \
  src/components/provider/embedding-settings.test.tsx
pnpm --filter @workspace/frontend exec vitest run   # suite completa frontend

pnpm check && pnpm build && pnpm audit --prod
```

## Rojo esperado

- **T (type-red):** nuevos módulos (`embedding-guardrails.ts`, `embedding-target-locality.ts`, `EmbeddingProviderError`, `details` en DTO) no existen → `Cannot find module`/`Property does not exist`. Es el único rojo "de import": los archivos de test deben importar símbolos con nombre correcto (sin typos) para que el fallo sea de módulo, no de sintaxis.
- **R (runtime-red) sobre código existente:** `embedTexts` hoy se traga todo → RET1 falla con `embed` llamado 1 vez (espera 3); CNF1 falla porque el PUT remoto actual devuelve 200 (espera 409); TOP1 falla con `indexed+failed === 208`/`undefined limitReached`; ST1 falla con `limitReached` ausente en la serialización; AD1/AD2 fallan porque aún lanzan `ProviderError` genérico (espera `EmbeddingProviderError`); FE4 falla con `err.details === undefined`.
- **G (pin/regresión):** eval S136/S137/S142 y el resto de suites verdes sin cambios; `embedding-settings.test.tsx` existente se ajusta solo por los campos DTO nuevos (fixtures).
- **Comprobación de fallo legítimo:** el mensaje debe referirse a comportamiento (`toHaveBeenCalledTimes`, `toEqual`, `rejects`, `toThrow`) o a un símbolo/módulo inexistente, nunca a un mock no definido en el test.

## Riesgos de test (no adivinar)

- **Determinismo del backoff:** inyectar `sleep`/`random` y usar `vi.useFakeTimers()`; el jitter debe venir de un PRNG inyectado para asserts exactos de delays. Sin `setTimeout` real ni red.
- **Deadline interactivo no aborta la petición en vuelo:** el deadline acota la espera entre reintentos, no la llamada al adaptador. El test debe gatear `adapter.embed` con un `deferred` y verificar que el bucle decide abandonar por deadline, no por timeout del adapter.
- **`setImmediate` (scheduler S143) vs fake timers:** no mezclar; los tests del scheduler que drenan `setImmediate` no activan fake timers (setImmediate no es timer), y los de retry sí. Separar en archivos/describes distintos.
- **Conteo exacto del tope:** `processed = indexed + failed` y el truncado del último lote; usar lotes que no dividan exactamente (500/200/16) y una frontera exacta (200/200/16) para fijar `limitReached:true/false`. El mock `countStatusGlobal` debe devolver `missing` consistente.
- **`countStatusGlobal` solo en el camino 409:** asertar `not.toHaveBeenCalled()` en el PUT normal/guardrails (el RFC exige no consultar el conteo fuera de la confirmación).
- **Serialización `limitReached`:** solo emitir cuando `true`; el round-trip debe probar que `false` se omite y se relee `false`. No alterar el shape persistido de S142/S143 en los demás estados.
- **Rollback de lector antiguo:** `coerceState` devuelve solo claves conocidas; un JSON con `limitReached:true` leído por el parser nuevo da `true`, y por un lector viejo se ignora. Cubrir con el test de parser (ST1), no con un test de "versión antigua" real.
- **Hexagonal en archivos de test:** el integration test que importa `DrizzleSettingsRepository` vive bajo `infrastructure/…/drizzle/repositories/`; los tests de `application/` no importan `infrastructure/`.
- **No tocar:** `memory-retrieval.service.test.ts`, `memory-retrieval.eval.test.ts`, `memory-vector-retrieval.eval.test.ts`, `conversation-context-loader.service.ts`, migraciones, `package.json`/lockfile.

## Intencionalmente NO testado

- **Ventana temporal de llamadas/tiempo (rate-limit deslizante):** diferida por decisión; no hay código que probar.
- **Reintentos de generación (chat/sumario/título):** fuera de alcance; `generate`/`generateStreaming` siguen sin retry.
- **Umbrales/recall/fallback S136/S137:** regresión pura vía eval existente; no se añaden fixtures nuevos de recall.
- **Conteo SQL de `countStatusGlobal`:** ya cubierto en S142/S143; el reviewer revisa el SQL real.
- **Round-trip de un lector "antiguo" real:** se fija con el parser tolerante + rollback documentado, no con una segunda implementación del parser.
- **Rediseño de la UI de embeddings / catálogo de modelos / release:** fuera de alcance.
