# S146 — Guardrails del reindex de embeddings: reintentos con backoff y límite de coste/ventana remoto

**Estado:** Completado
**Inicio:** 2026-12-19
**Fin:** 2026-12-19

> `Draft` → `Aprobado` → `En progreso` → `Completado`.
> Solo el usuario cambia `Draft` a `Aprobado`.

## Descripción

S146 añade dos guardrails operativos al pipeline de embeddings (S137/S142/S143)
que quedaron diferidos explícitamente en `S142-progress.md` `## Deferred` y
confirmados como "diferir" en `S143-progress.md` `## Decisión`: **reintentos
automáticos con backoff** ante errores transitorios (nunca ante validación), y
un **límite de memorias por run + confirmación explícita** para reindexados que
envían texto de memoria a un target **remoto**. Ambas cosas con un contrato
estructurado de errores (sin acoplar a strings), configuración global visible y
persistible en la sección Embeddings (i18n en/es, tuteo) y un DTO/API aditivo
compatible con rollback. No cambia umbrales/pesos de S136/S137, no toca
S138/S139/S144 y no hay bump de versión ni release.

## RFC

### Problema

1. **No hay reintentos ni clasificación de errores recuperables.** El único
   camino que habla con el proveedor de embeddings es
   `MemoryEmbeddingService.embedTexts`
   (`packages/backend/src/application/services/embedding/memory-embedding.service.ts:46-77`),
   y su `catch` se traga **todo** (`:72-76`) devolviendo `null`: un blip de red,
   un 429 o un 5xx se cuentan igual que un 400/401/404 permanente, y cada fallo
   cuenta como `failed` en el reindex
   (`reindex-memory-embeddings.use-case.ts:107-116`). §06 lo dejó claro:
   reintentos solo ante errores transitorios y nunca ante validación, con
   transparencia y desactivación desde settings
   (`docs/06-provider-architecture.md:212-224`). Hoy **no existe** señal
   estructurada transitorio/permanente:
   - `openai-compatible.adapter.ts:272-293` (`embed`) envuelve **todo** error del
     SDK en `ProviderError("PROVIDER_CONNECTION_FAILED")`, perdiendo el status
     HTTP (429/5xx vs 4xx). El cliente SDK se crea con `maxRetries: 0` y
     `timeout` (`:39-52`), así que el 429/5xx/connection-timeout llega crudo y se
     aplanan.
   - `ollama.adapter.ts:213-233` (`embed`) usa `fetchWithTimeout`; un `AbortError`
     se traduce a `ProviderTimeoutError` (transitorio) en `:49-61`, pero un
     `!response.ok` (incluido 429/5xx/408) se lanza como
     `ProviderError("PROVIDER_CONNECTION_FAILED")` **sin** el status (`:219-224`).
   - `ProviderError`/`ProviderTimeoutError` (`error-handler.ts:39-57`) solo llevan
     `code` (`PROVIDER_CONNECTION_FAILED`/`PROVIDER_GENERATION_FAILED`/
     `PROVIDER_TIMEOUT`) y status 502/504: no hay campo `httpStatus` ni `kind`.
   Cualquier clasificador basado en `message`/`code` sería frágil y está
   prohibido por el requisito del slice.

2. **Reindex remoto sin tope ni confirmación.** `ConfigureEmbeddingUseCase`
   (`configure-embedding.use-case.ts:46-124`) detecta el cambio de target
   (provider/instancia/modelo), limpia `embeddings_dimension` y encola el
   reindex (`:106-123`) **sin** distinguir si el target es local o remoto y sin
   pedir confirmación: un cambio a un `openai-compatible` remoto reenvía el
   texto de memoria sin freno, y corre **hasta terminar** (el bucle de
   `reindex-memory-embeddings.use-case.ts:75-174` no tiene límite de memorias).
   `S142-progress.md` `## Riesgos` ya lo señaló ("Reindex remoto automático =
   coste/privacidad") y `S143` confirmó diferirlo. Además no hay forma fiable de
   saber si el target es remoto: `provider`/`instance.kind` **no** implican
   localidad (`openai-compatible` puede apuntar a `localhost`/LAN/Tailscale;
   `ollama` puede usar `OLLAMA_BASE_URL` remoto), y la localidad no está expuesta
   en ningún DTO.

3. **Sin transparencia/configuración ni persistencia.** No hay forma de
   desactivar reintentos, de acotar los intentos ni de ver el tope de coste; el
   DTO `EmbeddingConfigDTO` (`shared/src/types/embedding.ts:62-71`) no expone
   localidad, política de reintentos ni límite, y el PUT
   (`ConfigureEmbeddingInput`, `:73-77`) no los acepta ni los persiste.

### Restricciones

- **Hexagonal.** `application/` no importa `infrastructure/` (salvo la excepción
  `error-handler` ya documentada). El clasificador/política de reintentos y el
  resolvedor de localidad viven en `application/services/embedding/`; los
  adaptadores (`infrastructure/`) solo **traducen** errores SDK/fetch a un error
  de dominio estructurado. El puerto `ProviderPort.embed` no cambia de firma
  (sigue `EmbedRequest → EmbedResult`); cambia su **contrato de error**
  documentado. `shared/` puro (sin React/Express/Drizzle/zod runtime).
- **Sin dependencias nuevas.** Nada de `p-retry`/`backoff`/SDKs extra. Reloj y
  `sleep` inyectables (o fake timers de Vitest) para determinismo; sin sleeps
  reales en tests/eval.
- **Sin regresiones S136/S137/S142/S143/S144/S145.** No se tocan
  `SEMANTIC_WEIGHT`, `SEMANTIC_THRESHOLD`, presupuesto, orden, motivos,
  tokenizer ni políticas de contexto. Fallback léxico bit-igual cuando el
  proveedor falla o no hay embeddings. Se preservan: single-flight, cancelación
  entre lotes/intentos (`shouldStop`), `finally` (liberación de `activeRun`),
  coalesce, `resumeOnStartup` (solo `pending`/`running`), polling 4 min y
  paridad de DTO/estado S142/S143/S145. El contrato S142/S143 del PUT (responde
  `pending` al cambiar el target) queda intacto.
- **Privacidad.** Estado/DTO/logs nunca contienen texto de memoria, título,
  descripción, vector ni API key; solo `provider`/`model`/counts/`errorClass`/
  `code`/`httpStatus`/`kind`/`attempt`. El error de confirmación solo expone un
  **contador** de memorias pendientes.
- **Migración solo si es estrictamente necesaria (preferir cero).** Toda la
  configuración nueva vive en la tabla `settings` (KV) existente
  (`SettingsRepository`, sin columnas). `EXPORT_SCHEMA_VERSION` sin cambios; los
  vectores siguen sin viajar en export/import.
- **Proceso local único.** Sin coordinación distribuida; el tope y la
  confirmación son por proceso (coherente con el modelo S142/S143).
- **500 líneas / dead-file / feature isolation** en frontend
  (`embedding-settings.tsx` hoy 390 líneas; al añadir controles + diálogo + aviso
  hay que extraer subcomponentes, ver §6). i18n en/es neutro/tuteo.
- **Límites compartidos en `shared/`.** Los rangos/valores por defecto viven en
  un módulo puro de `shared/` para que Zod (backend), el use case y la UI no
  diverjan.
- **Sin red en tests/eval.** Fake determinista (`deterministic-embedding`) y
  SQLite temporal para integración.
- **Sin bump/tag/release.** `CHANGELOG` bajo `[Unreleased]` en inglés al
  implementar; `package.json` raíz sigue en `1.60.0`.

### Opciones consideradas

| Grupo | Opción | Ventajas | Costes | ¿Elegida? |
| ----- | ------ | -------- | ------ | --------- |
| Clasificación | A. Error de dominio estructurado (`EmbeddingProviderError { kind, httpStatus }`) + adaptadores traducen SDK/fetch; clasificador puro en application | Sin acoplar a strings; el puerto documenta el contrato; los adaptadores ya conocen el SDK | Cambiar los dos adaptadores + `ProviderPort.embed` (doc); error nuevo en `domain/errors.ts` | **Sí** |
| Clasificación | B. Clasificar por `code`/`message`/`instanceof ProviderError` existente | Cero cambios en adaptadores | Frágil (strings, sin status HTTP); no distingue 429 de 400 en `openai-compatible` | No |
| Clasificación | C. Devolver un resultado tipado (`{ ok } \| { error: { kind } }`) en `EmbedResult` | Contrato explícito sin excepciones | Cambia el tipo de retorno del puerto; ripple en todos los consumidores y en S137 | No |
| Dónde vive la política | A. Política + clasificador compartidos en `MemoryEmbeddingService`, perfiles `reindex` vs `interactive` | Un solo lugar; eager/retrieval/reindex comparten el bucle; no duplica lógica | `embedTexts` gana opciones (`profile`/`shouldStop`) | **Sí** |
| Dónde vive la política | B. Retry solo en el reindex (use case) | No toca eager/retrieval | Duplica clasificación; eager/retrieval siguen sin recuperar blips; tres caminos distintos | No |
| Granularidad del retry | A. Por lote (retry de `adapter.embed(texts)` completo) | Los vectores vuelven alineados (1 por texto); sin bookkeeping parcial; eager/retrieval son lotes de 1 | Un lote fallido reenvía hasta 16 textos (acotado por `maxAttempts`) | **Sí** |
| Granularidad del retry | B. Por texto (split y re-embed individual) | Reenvío mínimo por fallo | Multiplica llamadas, desalinea índices de `vectors`, código mucho más complejo | No |
| Localidad | A. Por URL efectiva del target (instancia vs global vs `OLLAMA_BASE_URL`) + clasificación conservadora, **un único resolvedor** compartido | Fiable sin adivinar por nombre; cubre openai-compatible local y ollama remoto; sin tres copias | Resolver la URL efectiva + clasificador puro + cableado en container | **Sí** |
| Localidad | B. Por `provider`/`instance.kind` | Trivial | Falso: openai-compatible puede ser localhost/LAN/Tailscale; ollama puede ser remoto | No |
| Confirmación | A. Campo aditivo `confirmRemoteReindex?: boolean` en PUT + error 409 tipado con `details.pendingMemories` | Backend exige la confirmación (no solo UI); compatible con clientes (ausente → 409 solo al cambiar a remoto) | Error nuevo + `details` en el body de error | **Sí** |
| Confirmación | B. Solo aviso en UI (sin enforcement backend) | Cero backend | Un cliente API/script puede saltárselo; no cumple "exigida por backend" | No |
| Confirmación | C. Endpoint separado `/reindex` con `confirm` | Aislado | Doble camino de configuración; rompe el PUT actual que devuelve DTO | No |
| Tope de memorias | A. `settings` KV `embeddings_reindex_remote_limit`, solo targets remotos, estado honesto `completed` + `limitReached` | Sin migración; `EXPORT_SCHEMA_VERSION` intacto; el tope solo acota gasto remoto | El run remoto para en lotes y el usuario continúa pulsando «Reindexar» | **Sí** |
| Tope de memorias | B. Columnas en `memories`/tabla de progreso | Consultable | Migración nueva (viola "preferir cero"); el estado ya vive en `settings` | No |
| Tope de memorias | C. Aplicar también a targets locales | Uniforme | Sin justificación de coste/UX; local debe terminar | No |
| Tope exacto | A. **Truncar el último lote** a `limit - processed` (nunca supera el tope) | `indexed+failed ≤ limit` siempre; frontera de lote exacta | Cortar el bucle de conversaciones y el slice del lote | **Sí** |
| Tope exacto | B. Parar solo entre lotes (sin truncar) | Más simple | Con `BATCH_SIZE=16` y `limit=200` procesa 208 (contradice el criterio ≤ 200) | No |
| Estado al tope | A. `completed` + `missing` restante + flag `limitReached: boolean` | Honesto y compatible con el parser tolerante y rollback; el botón manual continúa | Un campo aditivo en `EmbeddingReindexStateDTO` | **Sí** |
| Estado al tope | B. Nuevo status `"limited"` | Semánticamente explícito | Rompe el set de statuses del parser/UI; más superficie | No |
| Ventana temporal | A. Diferir límite de llamadas/tiempo (solo tope de memorias/run) | Alcance acotado; el tope por run + confirmación ya contienen el gasto | Sin protección de ráfaga | **Sí** (deferida) |
| Perfil interactivo | A. `baseDelayMs=250` (backoff real) + `deadlineMs≈2000` | Es backoff de verdad; el deadline acota la espera, no la petición en vuelo | Una espera corta en eager/retrieval | **Sí** |
| Perfil interactivo | B. `baseDelayMs=0` (reintento inmediato) | Latencia mínima | No es backoff; retry-burst contra el proveedor | No |

**Descarte explícito de B/C (clasificación):** clasificar por `code`/`message`
es exactamente el "string frágil" que el slice prohíbe, y el código actual ya
aplana el status HTTP (`openai-compatible.adapter.ts:287-291`). Devolver un
resultado tipado (C) cambiaría el contrato `ProviderPort.embed` de S137 y todos
sus consumidores; el error estructurado (A) logra lo mismo sin tocar la firma.

**Descarte explícito de B (localidad):** el nombre de proveedor no implica
localidad. `ProviderRegistryImpl.createAdapter` usa `instance.url` para
openai-compatible (`provider-registry.ts:63-69`) pero **ignora** `instance.url`
en ollama y usa `OLLAMA_BASE_URL` (`:58-61`); un openai-compatible apuntando a
`http://localhost:1234/v1` es local, y un `OLLAMA_BASE_URL=https://…` es remoto.
Solo la URL efectiva es fiable.

**Descarte explícito de B/C (tope):** una migración (B) contradice "preferir
cero" y el estado ya es KV en `settings`; aplicarlo a local (C) no tiene coste
que acotar y degradaría la UX local.

**Descarte explícito de B (tope exacto):** con `BATCH_SIZE=16` (`:20`), parar
solo entre lotes procesa 208 con `limit=200`, rompiendo el criterio
`indexed+failed ≤ 200`. El truncado del último lote (A) lo cumple exactamente.

**Descarte explícito de B (estado al tope):** un status nuevo rompería el set
`idle|pending|running|completed|failed` del parser (`embedding-reindex-state.ts:13-15`)
y la UI; `completed` + `missing>0` + `limitReached:true` expresa "terminó su
presupuesto" sin romper rollback.

### Decisión

Decisiones confirmadas por el usuario (2026-12-19); son definitivas:

1. **Contrato de error estructurado (sin strings).** En `domain/errors.ts` se
   añade `EmbeddingProviderError extends DomainError` con
   `kind: "transient" | "invalid-response" | "permanent"` y
   `httpStatus: number | null`. Los adaptadores traducen sus errores en `embed`:
   - **Ollama** (`ollama.adapter.ts`): `AbortError`/timeout → `transient` (sin
     status); `response.status >= 500 || status === 429 || status === 408` →
     `transient` con `httpStatus`; resto 4xx → `permanent` con `httpStatus`;
     body no-JSON o `embeddings` ausente/forma inválida → `invalid-response`
     (no recuperable).
   - **OpenAI-compatible** (`openai-compatible.adapter.ts`): `OpenAI.RateLimitError`
     (429), `APIConnectionError`/`APIConnectionTimeoutError` → `transient`;
     `InternalServerError` (5xx) → `transient` con status; `BadRequestError`/
     `AuthenticationError`/`PermissionDeniedError`/`NotFoundError` (4xx) →
     `permanent`; vectores mal formados/mismatched → `invalid-response`.
   - `EmbeddingUnavailableError` (sin adaptador, instancia inexistente,
     `kind` no coincide, provider desconocido; `memory-embedding.service.ts:143-172`)
     queda **fuera** del retry: el clasificador lo trata como no recuperable
     (default seguro).
   El clasificador en application lee **solo** `instanceof EmbeddingProviderError`
   + `kind`/`httpStatus`; el default de cualquier error no reconocido es
   **no recuperable** (nunca reintentar por defecto).

2. **Política compartida en el servicio, con dos perfiles y default interactivo.**
   La clasificación y el bucle de reintentos viven en
   `application/services/embedding/` y los aplica `MemoryEmbeddingService.embedTexts`
   (único punto). Dos perfiles:
   - **`reindex` (segundo plano, política completa):** `maxAttempts` desde
     settings (default **3**), backoff exponencial `baseDelayMs=500`, factor 2,
     `maxDelayMs=5000`, jitter (determinista en tests), `retryOnTimeout: true`,
     sin deadline global (acotado por el timeout por intento del adaptador ×
     intentos y por el tope de memorias).
   - **`interactive` (eager `embedMemory` / retrieval `embedQuery`, presupuesto
     corto):** `maxAttempts = min(settings.maxAttempts, 2)`, `baseDelayMs=250`,
     `deadlineMs≈2000`, `retryOnTimeout: false`.
   - **Perfil por defecto = `interactive`** cuando `embedTexts` se llama sin
     `profile` (para no acelerar llamadas de chat por un olvido); el reindex pasa
     `profile: "reindex"` explícitamente desde `tryEmbed`.
   - El `deadlineMs` limita **la espera entre reintentos** del bucle (si el
     siguiente intento excedería el deadline, se abandona); **no** aborta la
     petición en vuelo del adaptador (esa sigue acotada por el `timeoutMs`
     existente: `timeoutMs = PROVIDER_TIMEOUT_MS`, 120 s por defecto, `env.ts:40`
     y `OpenAICompatibleAdapter` con `timeout`/`maxRetries:0`).
     `retryOnTimeout:false` significa que un `EmbeddingProviderError` de `kind:
     "transient"` con `httpStatus === null` (timeout/connection) **no** se
     reintenta en el perfil interactivo (sí en reindex); 429/5xx sí.
   - `embedTexts(input, { profile = "interactive", shouldStop? })` (aditivo);
     `shouldStop` se consulta **entre intentos**. El cableado: el reindex llama
     `embedTexts(..., { profile: "reindex", shouldStop })` desde
     `ReindexMemoryEmbeddingsUseCase.tryEmbed` (que hoy envuelve `embedTexts`
     en `:205-221`), propagando el mismo `shouldStop` que ya recibe de
     `execute(options)` (`:102`). El `finally`/cancel del scheduler
     (`memory-embedding-reindex.service.ts:137-181`) sigue intacto.
   - **Kill-switch desactivado ⇒ 1 intento.** `embeddings_retry_enabled="false"`
     equivale a `maxAttempts=1` (sin reintentos): comportamiento idéntico a
     S142/S143.
   - **Granularidad por lote.** El retry reintenta la llamada `adapter.embed(texts)`
     completa (lote de 16 en reindex, 1 en eager/retrieval) para no multiplicar
     llamadas y mantener `vectors` alineado 1:1 con `texts`; el coste extra de
     un reintento está acotado por `maxAttempts`. El tope (memorias) y los
     reintentos (llamadas) son conceptos **distintos**: el tope acota memorias
     procesadas, los reintentos acotan llamadas por lote.

3. **Efecto en contadores/estado.** Un reintento que triunfa cuenta `indexed`
   (no `failed`). Un fallo transitorio **no** persiste texto crudo (ya
   garantizado estructuralmente: el estado serializa solo claves del DTO,
   `embedding-reindex-state.ts:121-139`). **Sin contador aditivo persistido de
   reintentos**: solo logs seguros (`provider`, `model`, counts, `errorClass`,
   `code`, `httpStatus`, `kind`, `attempt`; nunca texto/título/descripción/
   vector/API key), coherente con la privacidad de S142/S143/S145. El `failed`
   existente sigue siendo "memorias cuyo lote falló definitivamente".

4. **Persistencia de los controles (PUT aditivo, sin tocar target).** El
   `ConfigureEmbeddingInput` gana dos campos opcionales, validados con Zod y
   clampados/normalizados en el use case; se guardan en `settings` **sin** tocar
   `embeddings_provider`/`*_model_*`/`embeddings_provider_instance_id`/
   `embeddings_dimension` ni `embeddings_reindex_state`, y **sin** disparar
   reindex ni confirmación:
   - `retry?: { enabled?: boolean; maxAttempts?: number }` → escribe
     `embeddings_retry_enabled` (`"true"|"false"`, default `true`) y
     `embeddings_retry_max_attempts` (`1..5`, default `3`).
   - `remoteReindexLimit?: number` → escribe `embeddings_reindex_remote_limit`
     (`1..10000`, default `200`).
   - **Si se omiten**, se conservan los valores actuales (el use case solo
     escribe las claves que vienen; no resetea). La detección de `changed` del
     target (provider/instancia/modelo, `:75-84`) **no** incluye estos campos,
     así que un PUT que solo cambia guardrails deja `dimension` y el estado de
     reindex intactos y no llama `onTargetChanged`/`onTargetCleared`.
   - **Límites compartidos en `shared/`** (módulo puro
     `packages/shared/src/lib/embedding-guardrails.ts`):
     `EMBEDDING_RETRY = { minMaxAttempts: 1, maxMaxAttempts: 5, defaultMaxAttempts: 3, enabledDefault: true }`
     y `EMBEDDING_REINDEX_REMOTE_LIMIT = { min: 1, max: 10000, default: 200 }`,
     más `clampEmbeddingMaxAttempts`/`clampRemoteReindexLimit` (enteros). Zod en
     la ruta importa esos límites; el use case re-clampa defensivamente.
   - **Lectura tolerante:** `resolveEmbeddingConfig`/`GetEmbeddingConfigUseCase`
     parsean las claves con `parseBool`/`parseBoundedInt` que ante valor
     corrupto/fuera de rango devuelven el **default** (y `clamp` si es entero
     fuera de rango), sin romper ni loguear el contenido.

5. **Localidad por URL efectiva — un único resolvedor.** En
   `application/services/embedding/embedding-target-locality.ts`:
   - `classifyEmbeddingTargetUrl(url: string | null | undefined): "local" | "remote"`
     (puro): **local** = loopback (`localhost`, `127.0.0.0/8`, `::1`, `[::]`),
     privadas RFC1918 (`10/8`, `172.16/12`, `192.168/16`), link-local
     (`169.254/16`, `fe80::/10`), Tailscale CGNAT `100.64.0.0/10`, hostnames
     `*.local`, `*.ts.net`, `*.tailscale*`; **remote** = todo lo demás (IPs
     públicas, hostnames públicos); **URL vacía/irresoluble → `remote`**
     (conservador).
   - `resolveEmbeddingTargetLocality(config): Promise<"local" | "remote" | null>`
     (null si `config` es null/incompleto): resuelve la URL efectiva — ollama →
     `ollamaBaseUrl` (env `OLLAMA_BASE_URL`); openai-compatible con instancia →
     `instance.url` (`ProviderInstanceRepository.findById`); openai-compatible
     sin instancia → `settings.get("provider_openai_compatible_url")` — y la
     clasifica.
   Este resolvedor se cablea **una vez** en `app-container.ts` (closure con
   `ollamaBaseUrl` + `settings` + `providerInstanceRepository`) y lo comparten
   `ConfigureEmbeddingUseCase`, `GetEmbeddingConfigUseCase` y el
   `ReindexMemoryEmbeddingsUseCase`/scheduler. **No tres copias.**

6. **Cableado de la política global y del tope en runtime (sin I/O por embed).**
   - `resolveEmbeddingConfig` (`embedding-config.ts:42-69`) lee **también**
     `embeddings_retry_enabled` y `embeddings_retry_max_attempts` y devuelve en
     `EmbeddingRuntimeConfig` un campo opcional
     `retry: { enabled: boolean; maxAttempts: number }` (con defaults). Así
     `MemoryEmbeddingService` obtiene la política **sin I/O extra por embed** (ya
     recibe `config`). **Impacto en fixtures/tests:** el campo es opcional con
     defaults, así que los literales existentes (`activeConfig` en
     `memory-embedding-reindex.service.test.ts:18-23`, `buildSettings`, el
     `embedding` de los fixtures del eval) **compilan sin cambios**; los tests que
     asertan la forma exacta de `resolveEmbeddingConfig` se ajustan para incluir
     `retry` (o asertan parcialmente con `toMatchObject`).
   - `EmbeddingRuntimeConfig` **no** añade el tope ni la localidad: el tope y la
     localidad los resuelve el `ReindexMemoryEmbeddingsUseCase` (vía un callback
     inyectado, espejo del `resolveConfig` existente): gana deps opcionales
     `resolveLocality?: () => Promise<"local"|"remote"|null>` y
     `resolveRemoteLimit?: () => Promise<number>` (el container las cablea con el
     resolvedor de §5 y `settings.get("embeddings_reindex_remote_limit")`).
     Alternativa documentada y descartada: meter tope/localidad en
     `EmbeddingRuntimeConfig` acoplaría el path de retrieval/eager a conceptos
     que solo el reindex usa.

7. **Aplicación exacta del tope (memorias, no llamadas).** En
   `ReindexMemoryEmbeddingsUseCase.execute`:
   - Si la localidad es `remote` y hay `limit`, el bucle lleva `processed =
     indexed + failed` y se detiene cuando `processed >= limit`. El **último
     lote se trunca** a `limit - processed` (nunca se supera el tope: con
     `limit=200` y lotes de 16, el último lote embebe 8 y `indexed+failed` queda
     exactamente ≤ 200). Se corta **también** el bucle exterior de
     conversaciones (`:75-174`) cuando se alcanza el tope.
   - `limitReached` se devuelve **true solo si el tope impidió procesar memorias
     pendientes**; si el run cabía justo o terminó todo, `false`.
   - **Filas stale:** una fila con `provider`/`model`/`dimension` válidos cuenta
     `indexed` por target en `countStatusGlobal` pero el retrieval la ignora por
     `text_hash`; si su texto cambió, es candidata a re-embed **y consume tope**
     (es una memoria a reprocesar). El tope acota memorias procesadas, no el
     resultado de `countStatusGlobal`.
   - **Manual y automático aplican el mismo tope** (una sola contabilidad por
     run); continuar es pulsar «Reindexar» (cada run procesa hasta el tope); **sin
     auto-resume** (`resumeOnStartup` solo reanuda `pending`/`running`, así que un
     `completed` con `limitReached` no relanza).
   - **No** aplica a eager/lazy/retrieval (1 memoria por guardado / 1 query por
     mensaje, acotados por `enabled` + timeout).

8. **Comunicación del tope al scheduler + estado.** `ReindexEmbeddingsResultDTO`
   gana un campo aditivo opcional `limitReached?: boolean`. El use case lo
   devuelve; el scheduler (`memory-embedding-reindex.service.ts:244-258`) lo
   copia al estado `completed` (`...(result.limitReached ? { limitReached: true } : {})`).
   - `EmbeddingReindexStateDTO` gana `limitReached?: boolean` (opcional,
     aditivo). **Serialización: solo cuando `true`** (se omite en
     idle/pending/running/failed y en `completed` sin tope), para no alterar el
     shape persistido de S142/S143 en los estados que no tocan el tope. **Parser
     tolerante:** ausente → `false`; presente debe ser booleano (estilo estricto
     del `coerceState` actual, `:53-107`); el resto de claves no cambia.
     **Round-trip:** `true` se emite y se relee `true`; `false` se omite y se
     relee `false`. **Rollback:** un lector antiguo ignora la clave extra (el
     `coerceState` devuelve un objeto con solo las claves conocidas) y ve un
     `completed` con `missing>0`, que ya soporta.

9. **Confirmación remota exigida por backend (contrato exacto).** En
   `domain/errors.ts`:
   ```ts
   export class RemoteReindexConfirmationRequiredError extends DomainError {
     constructor(public readonly pendingMemories: number) {
       super("REMOTE_REINDEX_CONFIRMATION_REQUIRED",
         "Switching to a remote embedding target requires confirmation.", 409)
       this.details = { pendingMemories }
     }
   }
   ```
   `DomainError` gana un campo opcional `details?: Record<string, unknown>`
   (aditivo, sin secretos; solo lo usa este error). En `error-handler.ts`, la
   rama `DomainErr` (`:136-146`) emite:
   ```ts
   { error: { code, message, ...(err.details ? { details: err.details } : {}) } }
   ```
   Forma exacta del body:
   `{ error: { code: "REMOTE_REINDEX_CONFIRMATION_REQUIRED", message, details: { pendingMemories: number } } }`.
   `ApiErrorBody` gana `details?: Record<string, unknown>` (opcional). El `message`
   es fijo y sin secretos.
   - **Solo se consulta el conteo en el camino que va a responder 409:**
     `ConfigureEmbeddingUseCase` resuelve localidad y, únicamente si
     `pendingTarget` existe **y** localidad `remote` **y** falta
     `confirmRemoteReindex`, llama `embeddingRepository.countStatusGlobal({ provider, model, dimension: null })` (→ `missing` = total de memorias) para
     rellenar `pendingMemories` y lanzar. En cada PUT normal **no** se ejecuta
     esa consulta.
   - Matriz de comportamiento: target sin cambios (mismo provider/instancia/
     modelo) → **no** reindexa, **no** pide confirmación (aunque sea remoto);
     cambio a **local** → reindexa sin confirmación; cambio a **remoto** →
     **409** salvo `confirmRemoteReindex: true`; desactivar (`provider: null`) →
     sin confirmación, deja idle. Compatibilidad: clientes legacy sin el flag
     reciben 409 solo al cambiar a un target remoto nuevo.

10. **DTO/API aditivos (tipos exactos, `shared/types/embedding.ts`).**
    - `EmbeddingConfigDTO` gana: `targetLocality: "local" | "remote" | null`
      (**null** si desactivado/incompleto), `retry: { enabled: boolean;
      maxAttempts: number }` (valores efectivos), `remoteReindexLimit: number`.
    - `ConfigureEmbeddingInput` gana `retry?: { enabled?: boolean; maxAttempts?: number }`
      y `remoteReindexLimit?: number` (y `confirmRemoteReindex?: boolean`, §9).
    - `ReindexEmbeddingsResultDTO` gana `limitReached?: boolean`; `EmbeddingReindexStateDTO`
      gana `limitReached?: boolean`.
    - `GetEmbeddingConfigUseCase` lee las claves nuevas y las expone; con
      embeddings **desactivado** (`provider: null`) devuelve `targetLocality:
      null`, `retry` y `remoteReindexLimit` con los valores persistidos (o sus
      defaults si faltan/están corruptos), para que la UI los muestre aunque no
      apliquen hasta activar.

11. **UI: extracción y uso de localidad (no heuristic por nombre).** Para no
    acercarse al límite de 500 líneas (`embedding-settings.tsx` hoy 390), se
    extrae en `components/provider/`:
    - `embedding-guardrails.tsx`: toggle `retry.enabled` + input `maxAttempts`
      (min/max de shared) + input `remoteReindexLimit` (min/max de shared);
      consume `config.retry`/`config.remoteReindexLimit` y construye el update
      `{ retry, remoteReindexLimit }`.
    - `embedding-remote-confirm-dialog.tsx`: diálogo accesible (`role=dialog`,
      `aria-labelledby`, foco) que se abre al recibir el 409, muestra
      `details.pendingMemories` y re-envía el PUT con `confirmRemoteReindex: true`.
    Ambos importados por `embedding-settings.tsx` (cumplen dead-file) y dentro de
    `components/provider/` (aislamiento de feature). i18n en/es neutro/tuteo.
    - Se **sustituye** el heuristic `isRemote = provider === "openai-compatible"`
      (`embedding-settings.tsx:190`) por `config.targetLocality === "remote"`
      para el aviso de privacidad y la confirmación; si `targetLocality` es
      `null` (desactivado) no hay aviso.
    - `EmbeddingReindexStatus` indica, cuando `reindex.limitReached`, el aviso
      «límite alcanzado; pulsa Reindexar para continuar» (además de `missing`),
      en `pending`/`running`/`completed` según corresponda.

### Fuera de alcance

- RAG sobre mensajes/lorebooks completos → **S147** (backlog S137).
- Ranking/reranking con LLM, memoria entre conversaciones, `sqlite-vec`/ANN/FTS5
  → backlog S137/PM.
- Tokenizer (S139), políticas de contexto (S138), overrides S144, NITs S145.
- Cambios de umbrales/pesos S136/S137 (`SEMANTIC_WEIGHT`, `SEMANTIC_THRESHOLD`,
  presupuesto, orden, motivos).
- **Ventana temporal de llamadas por tiempo** (rate-limit/ventana deslizante):
  **diferida** por decisión del usuario; el tope de memorias/run + la
  confirmación remota ya contienen el gasto por run, pero no una ráfaga de runs
  manuales. Queda en `PM-backlog.md` / `Deferred`.
- Rediseño de la UI de embeddings (solo se añaden los controles mínimos + la
  extracción de subcomponentes para cumplir el límite de 500 líneas).
- Reintentos de **generación** (chat/sumario/título): solo el camino de
  embeddings (`embed`). El `generate`/`generateStreaming` sigue sin reintentos.
- Dependencias nuevas, migración, bump/tag/release, cambios en
  `EXPORT_SCHEMA_VERSION`.

### Riesgos

- **Reintentar reenvía texto a un target remoto.** Mitigación: solo errores
  `transient` (red/timeout/429/5xx/408), `maxAttempts` acotado (3 por defecto),
  nunca ante 4xx/validación, cancelable entre intentos, y el kill-switch global
  `embeddings_retry_enabled` lo apaga (1 intento). El perfil interactivo no
  reintenta timeouts largos.
- **Cambio de contrato de `ProviderPort.embed` (errores).** Los adaptadores dejan
  de lanzar `ProviderError` genérico en `embed` y pasan a `EmbeddingProviderError`;
  cualquier consumidor que hiciera `instanceof ProviderError` sobre el camino de
  embeddings (hoy `embedTexts` se lo traga) no se ve afectado. El `generate`
  sigue igual. Riesgo bajo; cubierto por tests de adaptador.
- **Clasificador de localidad falso positivo/negativo.** Mitigación:
  conservador (desconocido → remoto), lista explícita de rangos/hostnames, y la
  confirmación/tope se exigen solo cuando el clasificador dice `remote`. Un
  `OLLAMA_BASE_URL` apuntando a un hostname privado por DNS interno que no
  coincida con los rangos se tratará como remoto (más cauteloso, nunca menos).
- **Tope que para un run remoto grande.** Mitigación: truncado exacto (nunca
  supera `limit`), estado `completed` + `missing` + `limitReached` honesto; el
  botón manual continúa; no hay auto-resume en bucle. La UI debe dejar claro
  "límite alcanzado" y que «Reindexar» continúa.
- **Compatibilidad del PUT con clientes legacy.** Un cambio a remoto sin
  `confirmRemoteReindex` ahora devuelve 409; es un cambio de contrato observable
  por API. Mitigación: es exactamente el requisito (enforcement backend), es
  aditivo (el flag es opcional), y la UI actualizada lo gestiona. Documentado en
  el CHANGELOG.
- **Determinismo de tests con backoff.** Mitigación: `sleep`/`random`/reloj
  inyectables o fake timers de Vitest; sin sleeps reales; jitter con PRNG
  inyectado para asserts exactos.
- **Regresión de retrieval/fallback.** Mitigación: el eval S137
  (`memory-vector-retrieval.eval.test.ts`) y el escenario target-change de S142
  siguen verdes sin cambios; el fallback léxico bit-igual se mantiene porque el
  retry fallido devuelve `null` igual que hoy.
- **Ampliar `ApiErrorBody` con `details`.** Aditivo y opcional; solo el error de
  confirmación lo usa. Riesgo bajo; el `formatApiError` del frontend sigue
  leyendo `error.code`/`error.message` sin romperse.

## Plan de eval

**¿Se requiere un eval de comportamiento nuevo? No.** Justificación y decisión:

- El slice **no cambia** la selección de memoria, el scoring, el presupuesto ni
  el prompt: los reintentos solo convierten un fallo transitorio en éxito
  (disponibilidad), y el tope/confirmación solo acotan **cuánto** se reindexa,
  no **qué** se recupera. Las métricas de calidad (recall, irrelevantes) no se
  ven alteradas.
- La **regresión de retrieval** queda cubierta por el eval existente
  (`pnpm --filter @workspace/backend eval`, hoy 7 archivos / 150 tests):
  `memory-vector-retrieval.eval.test.ts` (recall ≥ 0,8, irrelevantes ≤ 0,2,
  presupuesto, determinismo, fallback léxico bit-igual) debe seguir verde sin
  cambios de expectativas, y el escenario target-change de S142 también.
- La verificación del comportamiento nuevo es una **matriz de tests
  unitarios/integración deterministas** (sin red), no un eval:

  | Área | Fixture/escenario | Aserción |
  | ---- | ----------------- | -------- |
  | Clasificación | Errores `transient` (timeout, 429, 5xx, 408, connection) vs `permanent` (400/401/403/404/422, shape inválido) vs `invalid-response` | `isRetryableEmbeddingError` devuelve lo esperado; sin match de strings |
  | Retry reindex | `adapter.embed` falla 2 veces (transient) y triunfa a la 3ª | `embedTexts` llama N+1 veces, devuelve vectores; `indexed` cuenta el éxito |
  | Retry permanente | `embed` lanza `permanent` | Sin reintento, `null` inmediato |
  | Retry interactivo | timeout largo en eager/retrieval | No reintenta (`retryOnTimeout:false`), `null` y fallback léxico |
  | Deadline interactivo | 429 con `baseDelayMs=250` y deadline ~2s | Reintenta solo mientras el siguiente intento quepa en el deadline; no aborta la petición en vuelo |
  | Perfil por defecto | `embedTexts` sin `profile` | Usa `interactive`; el reindex pasa `reindex` explícito |
  | Kill-switch | `embeddings_retry_enabled=false` | 1 solo intento (comportamiento S142/S143) |
  | Cancelación | `shouldStop` true entre intentos | No reintenta más; el scheduler escribe idle/cancelled |
  | Backoff determinista | fake timers + `sleep`/`random` inyectados | delays exactos (base×2^n con jitter fijo); sin sleeps reales |
  | Persistencia guardrails | PUT con `retry`/`remoteReindexLimit` | Persiste en `settings`; `dimension`/`reindex_state`/target intactos; no dispara reindex ni confirmación; omitir campos conserva valores |
  | Validación/clamp | `maxAttempts=0/99`, `remoteReindexLimit=0/999999`, corrupto `"abc"` | Zod 400 (ruta) / clamp (use case); lectura tolerante → default |
  | Localidad | URLs localhost/127.x/10.x/192.168/100.64/`.local`/`.ts.net` vs pública/vacía | `classifyEmbeddingTargetUrl` → local/remote; vacía → remote; `resolveEmbeddingTargetLocality` resuelve instancia/global/env |
  | Confirmación | PUT a target remoto sin flag vs con `confirmRemoteReindex:true` | 409 + `details.pendingMemories` vs 200 + reindex `pending` |
  | Confirmación no cuenta | target sin cambios o local | No consulta `countStatusGlobal` (mock no llamado) |
  | Error body | 409 | `{ error: { code, message, details: { pendingMemories } } }`, sin secretos |
  | Tope exacto | reindex remoto con 500 memorias y `limit=200` | `indexed+failed === 200` (último lote truncado), `missing = 300`, `limitReached:true` |
  | Tope frontera | 200 memorias y `limit=200` | procesa 200, `missing=0`, `limitReached:false` (no impidió nada) |
  | Tope local | mismo run con target local | No aplica tope (corre completo) |
  | Tope stale | fila stale (text cambiado) | consume tope (se reprocesa) |
  | Comunicación scheduler | use case devuelve `limitReached:true` | estado `completed` persiste `limitReached:true`; `runNow` devuelve el flag |
  | Rollback DTO | estado JSON con/sin `limitReached` | serializa solo cuando true; parser: ausente → false; round-trip |
  | Regresión | S136/S137/S142/S143/S144/S145 eval y comportamiento (umbrales, fallback, single-flight) | verdes; solo fixtures/expectativas de DTO se actualizan aditivamente |

- **Fixtures:** fake determinista `deterministic-embedding` (sin red) extendido
  con un modo "falla N veces transient antes de triunfar" (inyectable), y
  SQLite temporal (`buildDatabase` + `runMigrations` + `DrizzleSettingsRepository`
  real) para la integración de confirmación/tope/persistencia (espejo de
  `drizzle-embedding-reindex.integration.test.ts` de S143).
- **Métricas:** número de intentos, delays de backoff, `indexed`/`failed`/
  `missing` finales, `limitReached`, `pendingMemories`, determinismo (dos
  ejecuciones iguales), y ausencia de texto/vector/clave en logs/estado
  (sentinel).
- **Baseline:** suites S142/S143/S145 verdes (backend 193 archivos / 1454 tests;
  frontend 101 / 564; eval 7 / 150) sin el código de S146.
- **Umbral:** cero regresiones en eval S137/S142 y suites existentes; los tests
  nuevos pasan con los asserts de la matriz (sin umbral de recall nuevo, porque
  el recall no cambia).

## Criterios de aceptación

- [x] `domain/errors.ts` expone `EmbeddingProviderError { kind, httpStatus }` y
      `RemoteReindexConfirmationRequiredError` (409,
      `REMOTE_REINDEX_CONFIRMATION_REQUIRED`, `details.pendingMemories`); `DomainError`
      gana `details?` opcional; `error-handler.ts` emite
      `{ error: { code, message, details? } }` sin secretos.
- [x] Los adaptadores `embed` (ollama y openai-compatible) traducen sus errores a
      `EmbeddingProviderError` con `kind`/`httpStatus` correctos (timeout/429/5xx/
      408/connection → transient; 4xx/forma inválida → permanent/
      invalid-response); sin regex/message matching en la clasificación.
- [x] `MemoryEmbeddingService.embedTexts` aplica la política compartida (perfiles
      `reindex` e `interactive`, default `interactive`, `baseDelayMs=250` y
      `deadlineMs≈2000` en interactivo) con `sleep`/`random` inyectables,
      `shouldStop` entre intentos, retry por lote (no por texto) y fallo final →
      `null` (fallback léxico intacto). Eager/retrieval no reintentan timeouts
      largos; el deadline no aborta la petición en vuelo. Kill-switch off = 1
      intento.
- [x] Un reintento que triunfa cuenta `indexed`; logs solo con `provider`/`model`/
      counts/`errorClass`/`code`/`httpStatus`/`kind`/`attempt` (nunca texto/
      título/descripción/vector/API key). Sin contador aditivo persistido.
- [x] `shared/src/lib/embedding-guardrails.ts` expone los límites/defaults
      (`EMBEDDING_RETRY`, `EMBEDDING_REINDEX_REMOTE_LIMIT`, clamps) y Zod/UI/use
      case los usan sin divergir.
- [x] PUT `/api/settings/embeddings` acepta `retry?: { enabled?, maxAttempts? }`,
      `remoteReindexLimit?` y `confirmRemoteReindex?` (Zod con límites de shared);
      persiste guardrails en `settings` sin tocar target/dimension/estado ni
      disparar reindex/confirmación; omitir campos conserva valores; lectura
      tolerante de corruptos/fuera de rango → default/clamp. El contrato S142/S143
      del PUT (pending al cambiar target) queda intacto.
- [x] `EmbeddingConfigDTO` gana (aditivo) `targetLocality: "local"|"remote"|null`,
      `retry: { enabled, maxAttempts }`, `remoteReindexLimit: number`;
      `EmbeddingReindexStateDTO` gana `limitReached?: boolean` (opcional, default
      false, rollback-compatible, serializa solo cuando true);
      `ConfigureEmbeddingInput` gana los tres campos nuevos;
      `ReindexEmbeddingsResultDTO` gana `limitReached?: boolean`. Sin secretos.
- [x] `resolveEmbeddingConfig` lee las claves de retry y expone
      `EmbeddingRuntimeConfig.retry` (opcional con defaults); `MemoryEmbeddingService`
      obtiene la política sin I/O extra por embed; los literales de fixtures/tests
      compilan sin cambios.
- [x] Un único resolvedor de localidad en `application/services/embedding/`
      (URL efectiva instancia/global/`OLLAMA_BASE_URL`), cableado una vez en
      `app-container.ts` y compartido por Configure/Get/reindex; clasificación
      conservadora (desconocido → remote); expuesto en DTO.
- [x] PUT a target remoto sin `confirmRemoteReindex` → 409 con
      `details.pendingMemories` (y `countStatusGlobal` solo en ese camino); con
      flag → 200 + reindex `pending`. Cambios a local y target sin cambios no
      piden confirmación ni consultan el conteo.
- [x] Tope de memorias por run para targets remotos con truncado exacto del
      último lote (`indexed+failed ≤ limit`); `limitReached:true` solo si el tope
      impidió procesar pendientes; `completed` + `missing` restante; sin
      auto-resume en bucle; manual y automático aplican el mismo tope; el botón
      manual continúa por lotes; single-flight/cancelación/`finally`/coalesce/
      resume intactos; el scheduler persiste `limitReached`.
- [x] UI: extracción de `embedding-guardrails.tsx` + `embedding-remote-confirm-dialog.tsx`
      en `components/provider/`; se sustituye `isRemote = provider ===
      "openai-compatible"` por `config.targetLocality`; diálogo accesible con
      `pendingMemories`; aviso «límite alcanzado; pulsa Reindexar para continuar»
      en `EmbeddingReindexStatus` cuando `limitReached`; i18n en/es tuteo; ≤500
      líneas; aislamiento de features; sin secretos.
- [x] Tests/evals deterministas sin red; `pnpm check`, tests backend/frontend,
      `pnpm build`, `pnpm audit --prod` y `pnpm eval` en verde; fallback léxico
      bit-igual (regresión S136/S137) y escenario target-change S142 sin cambios.
      Verificado también `git diff --check` y `git status` limpio en la auditoría
      de release (`docs/10-slices/S146-release.md`, READY WITH NOTES → MERGED en
      `472c6b9`).
- [x] `CHANGELOG` bajo `[Unreleased]` en inglés; sin bump de versión ni release
      (`1.60.0` intacta).

## Red tests

- **Comando:**
  `pnpm --filter @workspace/backend exec vitest run src/application/services/embedding-guardrails.test.ts src/application/services/embedding/embedding-target-locality.test.ts src/application/services/embedding/embedding-retry.test.ts src/domain/errors.test.ts src/application/services/embedding/memory-embedding.service.test.ts src/application/use-cases/memory/configure-embedding.use-case.test.ts src/application/use-cases/memory/get-embedding-config.use-case.test.ts src/application/use-cases/memory/reindex-memory-embeddings.use-case.test.ts src/application/services/embedding/memory-embedding-reindex.service.test.ts src/application/services/embedding/embedding-reindex-state.test.ts src/infrastructure/adapters/secondary/providers/ollama-embedding.test.ts src/infrastructure/adapters/secondary/providers/openai-compatible-embedding.test.ts src/infrastructure/adapters/primary/middlewares/error-handler.test.ts src/infrastructure/adapters/primary/routes/settings-embedding.routes.test.ts src/infrastructure/adapters/secondary/drizzle/repositories/drizzle-embedding-guardrails.integration.test.ts`
  · `pnpm --filter @workspace/frontend exec vitest run src/lib/api/client.test.ts src/components/provider/embedding-guardrails.test.tsx src/components/provider/embedding-remote-confirm-dialog.test.tsx src/components/provider/embedding-settings.test.tsx`
  · `pnpm --filter @workspace/backend eval`
- **Fallo esperado:** funcionalidad S146 ausente (guardrails/reintentos/localidad/confirmación/tope/UI). Módulos y símbolos nuevos no existen (`embedding-guardrails`, `embedding-retry`, `embedding-target-locality`, `EmbeddingProviderError`, `RemoteReindexConfirmationRequiredError`, componentes UI) y el comportamiento actual no cumple los contratos (fallos runtime en retry, tope, 409, persistencia, logs y `details`). Sin errores de sintaxis ni mocks no definidos. El eval S137/S142 debe seguir verde como regresión.
- **Salida relevante:**
  - Backend: **15 archivos fallidos — 84 failed | 90 passed (174 tests)**.
    - `embedding-guardrails.test.ts`: falta `@workspace/shared/lib/embedding-guardrails`.
    - `embedding-retry.test.ts` / `embedding-target-locality.test.ts`: faltan `./embedding-retry` y `./embedding-target-locality`.
    - `errors.test.ts`: `EmbeddingProviderError is not exported from domain/errors`; falta `RemoteReindexConfirmationRequiredError`.
    - `memory-embedding.service.test.ts`: `embedCalls` es 1 donde se esperan 3/5/2; `sleep` no se llama; fallan deadline, kill-switch, perfiles y logs seguros (`PRV1`).
    - `reindex-memory-embeddings.use-case.test.ts`: `indexed:500` en vez de `200` con tope remoto; falta `limitReached:false` en frontera exacta; stale no consume tope; no se pasa `{ profile:"reindex", shouldStop }`.
    - `memory-embedding-reindex.service.test.ts`: el scheduler no persiste `limitReached:true` en `completed`.
    - `configure-embedding` / `get-embedding-config`: no persisten guardrails ni clampan; el PUT remoto resuelve en vez de rechazar 409; `Get` no devuelve `targetLocality`/`retry`/`remoteReindexLimit`.
    - Adaptadores Ollama/OpenAI: lanzan `ProviderError` genérico; el test de vectores mismatched no captura error.
    - `settings-embedding.routes` / `error-handler`: PUT acepta payloads inválidos con 200 y no reenvía los campos nuevos; falta el body 409 con `details.pendingMemories`.
    - `drizzle-embedding-guardrails.integration.test.ts`: PUT remoto resuelve en vez de 409; GET no incluye los campos nuevos.
  - Frontend: **4 archivos fallidos — 5 failed | 29 passed (34 tests)**.
    - `embedding-guardrails.test.tsx`: falta el componente `./embedding-guardrails`.
    - `embedding-settings.test.tsx`: no aparecen el aviso de privacidad por `targetLocality` ni el aviso de límite alcanzado en `es`.
    - `embedding-remote-confirm-dialog.test.tsx`: no se encuentra `role="dialog"` tras el 409.
    - `client.test.ts`: `ApiClientError.details` es `undefined` en vez de `{ pendingMemories: 12 }`.
  - Eval de regresión: **7 archivos / 150 tests pasados** (S136/S137/S142 verdes, sin cambios).

## Decisiones

Implementación fiel al RFC aprobado; decisiones y detalles no obvios observados
en el diff:

- **Errores de dominio y body 409.** `EmbeddingProviderError` (`kind:
  "transient" | "invalid-response" | "permanent"`, `httpStatus: number | null`,
  `code: "EMBEDDING_PROVIDER_ERROR"`, status 502) traduce fallos del proveedor;
  `RemoteReindexConfirmationRequiredError` fija code
  `REMOTE_REINDEX_CONFIRMATION_REQUIRED` y status 409 con
  `details = { pendingMemories }`. `DomainError.details` es opcional y
  `error-handler` solo emite `details` cuando está presente, manteniendo el
  shape previo del resto de errores. El `message` del 409 es fijo y sin
  secretos.
- **Clasificación de errores por adaptador (sin strings).**
  - Ollama: cualquier fallo de `fetchWithTimeout` (incluido `AbortError`) →
    `transient` con `httpStatus: null`; `!response.ok` → `transient` para 408,
    429 y `>= 500`, `permanent` con status para el resto de 4xx; body no-JSON,
    `embeddings` ausente o vector inválido → `invalid-response`. Los vectores se
    validan (array no vacío de números finitos) antes de normalizar.
  - OpenAI-compatible: `translateEmbeddingError` inspecciona `instanceof` de
    las clases del SDK (`APIConnectionTimeoutError`/`APIConnectionError` →
    `transient` sin status; `RateLimitError` → `transient` con `status ?? 429`;
    `InternalServerError` → `transient`; `BadRequestError`/`AuthenticationError`/
    `PermissionDeniedError`/`NotFoundError` → `permanent`), cae a clasificar por
    `status` (408/429/5xx `transient`, resto `permanent`) y, si no hay status ni
    clase reconocida, `permanent` por defecto. Los payloads con `data`
    no-array, longitud distinta a `texts` o vectores inválidos →
    `invalid-response`. `embed` re-lanza tal cual un `EmbeddingProviderError`
    ya lanzado dentro del `try`.
  - El clasificador (`isRetryableEmbeddingError`) solo acepta `instanceof
    EmbeddingProviderError && kind === "transient"`; cualquier error no
    reconocido o `EmbeddingUnavailableError` no se reintenta. El perfil
    interactivo excluye además `transient` con `httpStatus === null`
    (`retryOnTimeout: false`).
- **Perfiles, backoff, jitter y deadline.** `EMBEDDING_RETRY_PROFILES`:
  `reindex` (`baseDelayMs: 500`, `maxDelayMs: 5000`, `deadlineMs: null`,
  `retryOnTimeout: true`) e `interactive` (`baseDelayMs: 250`, `maxDelayMs:
  5000`, `deadlineMs: 2000`, `retryOnTimeout: false`). `embedTexts` recibe
  opciones aditivas `{ profile = "interactive", shouldStop? }`; `maxAttempts`
  efectivo es `!enabled ⇒ 1`, `interactive ⇒ min(configured, 2)`, `reindex ⇒
  configured`. El delay es `min(maxDelayMs, round(min(maxDelayMs,
  base × 2^(n-1)) × (0.5 + random())))`, de modo que `random()=0.5` da el
  exponencial puro y tests inyectan `sleep`/`random` sin timers reales. El
  deadline solo decide si el **siguiente** intento (espera + arranque) cabe
  (`Date.now() + delay > startedAt + deadlineMs`), no aborta la petición en
  vuelo; `shouldStop` se consulta antes de reintentar y también después de
  `await sleep(delay)`. La validación de la respuesta (`parseEmbedResult`)
  convierte vectores ausentes/mismatched/no finitos o dimensión ≤ 0/desalineada
  en `EmbeddingProviderError("invalid-response", …, null)` dentro del mismo
  bucle, por lo que tampoco se reintentan.
- **Logs seguros.** `logFailedAttempt` emite `logger.warn` con `provider`,
  `model`, `attempt`, `maxAttempts` y, para `EmbeddingProviderError`,
  `errorClass`/`code`/`kind`/`httpStatus`; para otros errores solo `errorClass`.
  El éxito tras reintento hace `logger.debug` con `provider`/`model`/`attempt`/
  `maxAttempts`. Nunca se loguea mensaje, texto, título, descripción, vector ni
  API key; no hay contador persistido de reintentos. `MemoryEmbeddingServiceDeps`
  gana `logger?`, `sleep?` y `random?` opcionales; el container cablea el
  `logger` y deja `sleep`/`random` por defecto en producción.
- **Localidad conservadora y resolvedor único.**
  `resolveEmbeddingTargetLocality` resuelve la URL efectiva (`ollamaBaseUrl`
  para Ollama; `instance.url` vía `providerInstanceRepository.findById` para
  OpenAI-compatible con instancia; setting `provider_openai_compatible_url` si
  no hay instancia) y `classifyEmbeddingTargetUrl` devuelve `local` para
  loopback (`localhost`/`*.localhost`, `127/8`, `::1`, `::`), RFC1918
  (`10/8`, `172.16/12`, `192.168/16`), link-local (`169.254/16`, `fe80::/10`,
  incluidas IPv4-mapped), CGNAT Tailscale `100.64.0.0/10`, `*.local`, `*.ts.net`
  y cualquier label que contenga `tailscale`. Todo lo demás, vacío, nulo,
  irresoluble o con instancia no encontrada (resolvedor → `null`) se trata como
  `remote`/desconocido (`Configure` no exige confirmación cuando la localidad es
  `null`; el tope solo se aplica con `"remote"`). El resolvedor se crea una sola
  vez en `app-container.ts` con el mismo `ollamaBaseUrl`/repositorio de
  instancias/`settings` que usan los adaptadores reales y se comparte con
  Configure, Get y Reindex.
- **Claves de settings y lectura tolerante.** Nuevas claves KV:
  `embeddings_retry_enabled` (`"true"|"false"`, default `true`),
  `embeddings_retry_max_attempts` (`1..5`, default `3`) y
  `embeddings_reindex_remote_limit` (`1..10000`, default `200`); sin columnas
  ni migración. `parseEmbeddingRetryEnabled` normaliza trim/lowercase y cae al
  default ante cualquier otro valor; los enteros se parsean solo si cumplen
  `/^-?\d+$/` y se clampan con `clampEmbeddingMaxAttempts`/
  `clampRemoteReindexLimit` (default si no son enteros). `readEmbeddingRetryConfig`
  alimenta tanto `resolveEmbeddingConfig` (que añade `retry?` a
  `EmbeddingRuntimeConfig`, con defaults si el literal no lo trae) como
  `GetEmbeddingConfigUseCase` (que expone `targetLocality`, `retry` y
  `remoteReindexLimit`; con embeddings desactivados/incompletos devuelve
  `targetLocality: null` y los valores persistidos/default). Los límites y
  clamps viven en `packages/shared/src/lib/embedding-guardrails.ts`; el Zod de
  la ruta usa `min`/`max` enteros y rechaza con 400, el use case re-clampa de
  forma defensiva y la UI usa los mismos `min`/`max` y clampa al cambiar.
- **PUT aditivo que solo toca guardrails.** `ConfigureEmbeddingUseCase` solo
  escribe las claves presentes en el input (`retry.enabled`,
  `retry.maxAttempts`, `remoteReindexLimit`); si se omiten, no las toca. Los
  campos de target (`provider`, `providerInstanceId`, `modelOllama`,
  `modelOpenAICompatible`) solo se escriben si `targetFieldsDiffer` respecto a
  lo persistido; así un PUT que solo cambia guardrails no altera
  `dimension`/estado y no llama `onTargetChanged`/`onTargetCleared`.
  `changed` y `pendingTarget` siguen basados solo en provider/instancia/modelo
  activo (contrato `pending` S142/S143 intacto). `setMany` ni se llama si no
  hay claves que escribir.
- **Confirmación backend (orden y coste).** Solo cuando existe `pendingTarget`
  y `!confirmRemoteReindex` se invoca `resolveLocality`; si devuelve `"remote"`,
  se consulta `countStatusGlobal({ provider, model, dimension: null })` y se
  lanza el 409 con `details.pendingMemories = status.missing`. Con
  `confirmRemoteReindex: true`, target local, target sin cambios o
  desactivación no se llama al conteo. Si no hay `embeddingRepository`
  inyectado en un test, el conteo cae a `{ indexed: 0, missing: 0 }` para no
  romper la construcción del error.
- **Tope exacto del lote y `limitReached` honesto.** El
  `ReindexMemoryEmbeddingsUseCase` resuelve localidad una vez y, solo si es
  `"remote"` y hay `resolveRemoteLimit`, clampa el límite. El bucle por
  conversación usa un cursor con `processed = result.indexed + result.failed`;
  si `processed >= remoteLimit` marca `limitReached = true` y corta también el
  bucle exterior evitando conversaciones restantes; si no, trunca el lote a
  `min(BATCH_SIZE, remainingCandidates, remoteLimit - processed)`, de modo que
  `indexed + failed ≤ limit` siempre y un lote fallido también consume tope
  (`result.failed += batch.length`). Al final `result.limitReached` se asigna
  solo si se aplicó tope (`remoteLimit !== null`); es `false` cuando el run
  terminó todo justo en el límite o antes, y `true` cuando el tope dejó
  pendientes. El use case pasa `{ profile: "reindex", shouldStop }` a
  `embedTexts`; `limitReached` se propaga al scheduler, que lo persiste solo en
  el estado `completed` (`...(result.limitReached ? { limitReached: true } : {})`).
  `EmbeddingReindexStateDTO`/`ReindexEmbeddingsResultDTO` ganan `limitReached?`
  aditivo; `serializeEmbeddingReindexState` solo emite `limitReached: true` y el
  parser `coerceState` acepta ausente → `false`, exige booleano si está
  presente (no-booleano → estado inválido → idle) y conserva solo claves
  conocidas (rollback-compatible).
- **Frontend: `ApiClientError.details` y flujo 409.** `ApiClientError` y
  `ApiError` ganan `details?: Record<string, unknown>`; `apiRequest` y los tres
  `upload*` propagan `err?.details` de forma aditiva. `EmbeddingSettings`
  construye el input con `retry`/`remoteReindexLimit` y, al recibir
  `ApiClientError` con `code === "REMOTE_REINDEX_CONFIRMATION_REQUIRED"`, abre
  el diálogo con `details.pendingMemories` (fallback `0` si no es número) y
  reenvía el mismo input añadiendo `confirmRemoteReindex: true`; el resto de
  errores sigue por `saveError`. Se sustituye el heuristic
  `provider === "openai-compatible"` por `config?.targetLocality === "remote"`
  para el aviso de privacidad.
- **Extracción UI y tamaño final.** Se crean
  `components/provider/embedding-guardrails.tsx` (127 líneas; toggle de retry,
  input de `maxAttempts` y de `remoteReindexLimit`, con clamp en el cambio y
  `useId` para labels accesibles) y `embedding-remote-confirm-dialog.tsx` (84
  líneas; `role="dialog"`, `aria-modal`, `aria-labelledby`/`describedby`, foco
  inicial, `Escape` para cancelar, botones deshabilitados mientras confirma).
  `EmbeddingReindexStatus` (62 líneas) muestra el aviso de límite alcanzado
  cuando `reindex.limitReached === true`. `embedding-settings.tsx` queda en 467
  líneas (≤500); i18n en/es con tuteo y el test que verifica el uso del
  diccionario en lugar de copy hardcodeado. Los componentes nuevos viven dentro
  de `components/provider/` y son importados por la pantalla (dead-file y
  feature isolation OK; `pnpm check:arch` 7/7).
- **Sin migración, dependencias ni cambios de umbral.** La configuración nueva
  vive en `settings`; no hay tablas/columnas ni dependencias nuevas,
  `EXPORT_SCHEMA_VERSION` sigue en 1, la versión raíz sigue en `1.60.0` y no se
  tocan `SEMANTIC_WEIGHT`, `SEMANTIC_THRESHOLD`, presupuesto, orden, motivos ni
  tokenizer. El contrato de error de `ProviderPort.embed` queda documentado en
  la JSDoc del puerto sin cambiar la firma.

## Verificación

- **Red tests (previos a la implementación):** backend 15 archivos fallidos —
  84 failed | 90 passed (174 tests); frontend 4 archivos fallidos — 5 failed |
  29 passed (34 tests); eval de regresión 7 archivos / 150 tests verdes. Detalle
  en `## Red tests`.
- **`pnpm check`:** arquitectura **7/7**; typecheck **5/5** (0 errores, 2 hints
  preexistentes en archivos ajenos); lint **5/5**.
- **`pnpm check:arch`:** **7/7**.
- **`pnpm --filter @workspace/backend test`:** **198 archivos / 1559 tests
  passed**.
- **`pnpm --filter @workspace/frontend exec vitest run`:** **103 archivos / 575
  tests passed**.
- **`pnpm --filter @workspace/backend eval`:** **7 archivos / 150 tests passed**
  (paridad S136/S137/S142).
- **`pnpm build`:** **4/4 tareas** correctas (website cache hit con `Saved release
  1.59.0`; sin archivos sucios).
- **`pnpm audit --prod`:** `No known vulnerabilities found`.
- **`git diff --check`:** sin salida, exit 0.
- **Release dry-run:** no aplica (sin cambios de `package.json`, lockfile,
  dependencias, módulos nativos ni packaging); auditoría completa en
  `docs/10-slices/S146-release.md` (READY WITH NOTES → MERGED en `472c6b9`).
- **Prueba manual:** ninguna sesión de navegador registrada.

## Review

- **Estado:** PASS WITH NOTES
- **Informe:** `docs/10-slices/S146-review.md`
- **Bloqueantes resueltos:** ninguno (0 BLOCKER, 0 MAJOR). Notas no bloqueantes: el
  CHANGELOG `[Unreleased]` quedó pendiente para la etapa docs (resuelto en este
  mismo cambio), tres huecos de cobertura no críticos y un NIT de clasificación
  conservadora se recogen en `## Deferred`.

## Deferred

Notas y NITs no bloqueantes del review (`docs/10-slices/S146-review.md`); no
bloquean el slice ni su merge:

- **Hueco de cobertura — lote fallido consumiendo el tope remoto**
  (`reindex-memory-embeddings.use-case.test.ts`): el código es correcto
  (`result.failed += batch.length` y `processed = indexed + failed`), pero no
  hay un test que combine `resolveRemoteLimit` con un lote que devuelve `null`.
  Añadir en el futuro un caso `locality: "remote", remoteLimit: 16` con
  `embedTexts.mockResolvedValueOnce(null)`.
- **Hueco de cobertura — `shouldStop` activado durante el `sleep`**
  (`memory-embedding.service.test.ts`): el código consulta `shouldStop` tras
  `await sleep(delay)` (`memory-embedding.service.ts:137`), pero el test actual
  usa una bandera ya `true` desde el inicio; falta un caso que la active durante
  la espera.
- **Hueco de cobertura — lectura corrupta de `remoteReindexLimit`**:
  `parseEmbeddingRemoteReindexLimit` no tiene un test específico de lectura
  tolerante (sí lo tiene `maxAttempts` vía `resolveEmbeddingConfig`), aunque el
  código cae al default 200 y clampa.
- **NIT — `classifyEmbeddingTargetUrl` con hostname alfabético sin esquema**
  (`embedding-target-locality.ts:15-27`): `new URL("localhost:11434")` no lanza
  y deja `hostname` vacío, por lo que entradas sin esquema como
  `localhost:11434` se clasifican como `remote`. Es conservador (nunca menos
  cauteloso) y en la práctica no alcanzable (las URLs configuradas son
  completas y el adaptador Ollama fallaría igual). Mejora futura opcional:
  intentar `http://` antes cuando no hay `://`.
- **Ventana temporal de llamadas por tiempo (rate-limit/ventana deslizante):**
  diferida por decisión del usuario en el RFC (`## Fuera de alcance`); el tope
  de memorias por run + la confirmación remota contienen el gasto por run, pero
  no una ráfaga de runs manuales.

## Commits

1. `4f6b911` `docs(slice): add S146 RFC`
2. `3938ed5` `docs(slice): approve S146 RFC`
3. `f3b1976` `docs(slice): add S146 test plan`
4. `95d0ae0` `test(backend): add S146 red tests for embedding guardrails`
5. `3d1e9eb` `test(frontend): add S146 red tests for embedding guardrails`
6. `a6beb79` `docs(slice): record S146 red tests`
7. `99e024b` `feat(shared): add embedding guardrail types and i18n`
8. `e8d2eee` `feat(backend): add embedding retries and remote reindex guardrails`
9. `f62af79` `feat(frontend): add embedding guardrail controls and remote confirmation`
10. `463b216` `docs(slice): add S146 review report`
11. `516c5c0` `docs(slice): update S146 docs, changelog and PR body`
12. `01b4d53` `docs(slice): record S146 release readiness`
13. `472c6b9` `feat(embeddings): add reindex retries and remote cost guardrails (#195)` (squash merge en `master`)
14. `1207597` `docs(slice): mark S146 complete after merge (#196)`

PR **#195** merged vía squash merge en `472c6b9` (`master` limpio; rama
`feat/S146-embedding-guardrails` borrada). Checks de CI `Checks` verdes antes
del merge. Sin bump de versión, tag ni release (`1.60.0` intacta); la entrada
queda bajo `[Unreleased]`. El cierre documental se integró mediante el PR
**#196** (`docs(slice): mark S146 complete after merge`), mergeado vía squash en
`master` como `1207597`.
