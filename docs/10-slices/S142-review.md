# S142 — Review

**Estado:** PASS WITH NOTES
**Revisor:** slice-reviewer
**Fecha:** 2026-12-06

## Veredicto: PASS WITH NOTES

No encontré bloqueantes. El slice cumple el contrato del RFC (agregación en una consulta, single-flight + estado persistido + reanudación, guard por `text_hash` en eager y reindex, DTO aditivo, privacidad estructural, frontend con polling acotado). Hay un hallazgo **MAJOR** de privacidad de logs (con un test que da confianza falsa) y varios MINOR/NIT. Detalles abajo.

## Hallazgos

### MAJOR

**M1 — El camino de excepción loguea el error crudo (message + stack), no solo `errorClass`, y el test de privacidad es vacuo.**
`packages/backend/src/application/services/embedding/memory-embedding-reindex.service.ts:227-235`

```ts
this.deps.logger.error(
  "Memory embedding reindex failed",
  error as Error,
  { provider, model, errorClass: error instanceof Error ? error.name : "Error" },
)
```

El puerto `Logger.error(message, error?, context?)` mapea en `PinoLoggerAdapter.error` (`pino-logger.adapter.ts:37-39`) a `this.pino.error({ ...context, err: error }, message)`. Pino serializa `err` con su serializer estándar, que incluye **`message` y `stack`** del error. Es decir, el mensaje crudo del error **sí** llega al fichero de log, pese a que el RFC/aceptación exige "logs… solo provider/model/counts/duración/**error class**" y "nunca texto de memoria/vector/clave".

Además, el test que pretende blindar esto es vacuo. `memory-embedding-reindex.service.test.ts:507-535` lanza `new Error(`${SENTINEL} exploded`)` y aserta:

```ts
expect(JSON.stringify(logger.error.mock.calls)).not.toContain(SENTINEL)
```

`JSON.stringify` sobre una instancia de `Error` devuelve `{}` (tanto `message` como `stack` son propiedades **no enumerables**), así que la aserción pasa siempre, aunque el objeto error realmente contiene el sentinel y pino lo volcaría. El test da una falsa sensación de cobertura.

*Alcance real hoy:* el único camino que llega a ese `catch` son errores de BD (better-sqlite3) y errores inesperados — `embedTexts` se traga todos los errores del proveedor (`memory-embedding.service.ts:72-76`) y `tryEmbed` los de `embedTexts` (`reindex-memory-embeddings.use-case.ts:211-220`), así que un mensaje de proveedor con texto de memoria **no** llega a este `catch`. Por tanto el riesgo de exfiltración concreta es bajo; pero la invariante de privacidad está rota de facto y el test no la verifica.

*Arreglo sugerido:* loguear solo la clase/nombre, sin pasar el objeto error:

```ts
this.deps.logger.error("Memory embedding reindex failed", undefined, {
  provider: target.provider,
  model: target.model,
  errorClass: error instanceof Error ? error.name : "Error",
})
```

(y corregir el test para asertar sobre `logger.error.mock.calls[0]?.[1]?.message`/`?.stack`, o inyectar un error cuyo `message` enumerable se serialice, de modo que el guard realmente falle si se filtra el mensaje).

### MINOR

**M2 — POST `/embeddings/reindex` con embeddings desactivados ahora devuelve `{0,0,0}` en vez de `{indexed:0, missing:total, failed:0}` (regresión de contrato S137).**
`memory-embedding-reindex.service.ts:150-153` (y `EMPTY_RESULT` en :29-33)

`runNow()` → `executeRun()` resuelve config y, si es `null`, devuelve `EMPTY_RESULT = {indexed:0, missing:0, failed:0}` **sin llamar al use case**. En S137 la ruta llamaba `reindexMemoryEmbeddings.execute()` directamente, que con config nula devuelve `{indexed:0, missing:total, failed:0}` (`reindex-memory-embeddings.use-case.ts:56-65`, y testeado en `reindex-memory-embeddings.use-case.test.ts:469-472`). El scheduler corta antes y deja el ramal `!config` del use case **inalcanzable** vía producción (el use case solo lo usa el scheduler, que ya lo intercepta).

La UI deshabilita el botón con `!config.enabled` (`embedding-settings.tsx:364`), así que el impacto de usuario es nulo; pero es un cambio de contrato observable por un cliente API y contradice "sin regresiones de S136/S137". No hay test que cubra el POST desactivado.

*Arreglo sugerido:* o bien documentar explícitamente que el scheduler devuelve `{0,0,0}` con embeddings desactivados (y eliminar/consolidar el ramal `!config` muerto del use case), o bien hacer que `executeRun` delegue en el use case también para el caso nulo y preserve `missing: total`.

**M3 — El PUT devuelve `pending` por un intercalado de microtasks frágil y no pineado por ningún test de integración.**
`configure-embedding.use-case.ts:119-120` + `settings-embedding.routes.ts:52-54`

Rastro: `execute()` hace `await setMany(pending)` y luego `onTargetChanged()` → `schedule()` (fire-and-forget). El scheduler, en `executeRun`, hace `await resolveConfig()` (que a su vez `await settings.getMany`) **antes** de escribir `running` (`writeState(startedState)`). El GET de la ruta (`getEmbeddingConfig.execute()`) ejecuta su `SELECT` de `settings.getMany` un microtask **antes** de que el scheduler escriba `running` (porque `resolveEmbeddingConfig` introduce un `await` intermedio). Con better-sqlite3 síncrono esto es determinista: la respuesta sale `pending`, cumpliendo el contrato.

Riesgo: la garantía depende de (1) que `resolveEmbeddingConfig` sea async, (2) que `executeRun` escriba `running` solo después de `await resolveConfig()`, y (3) que Drizzle/better-sqlite3 ejecute síncrono en el `await`. Un refactor que inlinee `resolveConfig` o un driver async podría invertir el orden y devolver `running`. El test de ruta (`settings-embedding.routes.test.ts:93-118`) mockea `getEmbeddingConfig`/`configureEmbedding` por completo, así que **nada** verifica la ordenación real.

*Arreglo sugerido:* (a) aceptar `running` como transición inmediata válida (la UI ya trata `pending` y `running` igual en el polling), o (b) hacer explícito que el primer write del scheduler ocurra tras el response (p. ej. `setImmediate`/`queueMicrotask` en `schedule()`) y añadir un test de integración con los repos reales. No son necesarios timers "frágiles": un `setImmediate` es determinista.

**M4 — Comentario obsoleto en el test del frontend.**
`packages/frontend/src/components/provider/embedding-settings.test.tsx:75-79`

El comentario dice "S142 extends `EmbeddingConfigDTO` with a required `reindex` field. The shared type does not have it yet", pero `EmbeddingConfigDTO` **ya** tiene `reindex: EmbeddingReindexStateDTO` (`shared/src/types/embedding.ts:70`). La intersección `EmbeddingConfigDTO & { reindex: ReindexFixture }` funciona por identidad estructural, pero el comentario es falso y confunde. Actualizar/eliminar el comentario.

### NIT

**N1 — `resumeOnStartup` etiqueta `interrupted` también a un estado `pending` que nunca arrancó.** `memory-embedding-reindex.service.ts:110` pasa `startLoop("interrupted")` tanto para `pending` como para `running`; `pending` implica "encolado pero no iniciado", para lo cual `interrupted` es impreciso. Sin impacto funcional (se limpia al terminar).

**N2 — Tope de polling 4 min vs "p. ej. 5 min".** `use-embedding-reindex-polling.ts:8` usa `4 * 60 * 1000`. El RFC decía "p. ej. 5 min" y el test plan "~5 min"; 4 min está dentro del rango "ejemplo", y el test exige 4 (`embedding-settings.test.tsx:409`). Aceptable; solo anotar la desviación.

**N3 — `getEmbeddingConfig` parsea JSON corrupto en silencio (sin warn).** `get-embedding-config.use-case.ts:53-55` usa `parseEmbeddingReindexState` (idle silencioso). El warn "sin volcar contenido" solo ocurre en `resumeOnStartup` (`memory-embedding-reindex.service.ts:89-93`). El RFC dice "se loguea un warn" al parsear inválido; añadirlo al GET generaría ruido por petición, así que es una decisión razonable, pero vale documentarla.

**N4 — La race de `finishRun` no es real en el event loop (verificado, no es bug).** `startLoop` fija `activeRun = run` y engancha `finishRun` con `.then()`. Entre el retorno de `runLoop` (que resuelve `run`) y la ejecución de `finishRun` no hay frontera de macrotask: `schedule()` solo se invoca desde handlers HTTP/arranque (macrotasks), que no pueden intercalarse en el drenaje de microtasks. Por tanto un `schedule()` no puede "perderse" en esa ventana. Si se quiere blindaje explícito, mover `activeRun = null` a un `finally` dentro de `runLoop`, pero no es necesario.

## Verificado sin hallazgos

- **Agregación SQL (`countByScope`)**: `drizzle-memory-embedding.repository.ts:150-187` hace **una** consulta; `dimension:null` → `count(*)` (todas missing); con dimensión, `LEFT JOIN` 1:1 (índice único sobre `memory_id`) + `SUM CASE` sin fan-out; `coalesce(sum,0)` para el caso todo-NULL; 0 memorias → `{0,0}`. El test global (`drizzle-memory-embedding.repository.test.ts:260-300`) verifica `{indexed:3, missing:4}` multi-conversación sin doble conteo. Correcto.
- **`countStatus` de 2 a 1 consulta** y `GetEmbeddingConfigUseCase` ya sin `ConversationRepository` (constructor `settings, providerInstanceRepository, embeddingRepository`; `countStatusGlobal` una vez — `get-embedding-config.use-case.test.ts:144`).
- **Race eager** (`memory-embedding.service.ts:108-115`): relee `findById` y descarta si `textHash` cambió o se borró; `textHash` excluye `actor` deliberadamente. **Race reindex**: `findByIds` una vez por lote (no N+1, testeado `toHaveBeenCalledTimes(batches)`), superseded/deleted hacen `continue` sin sumar `failed`.
- **Superseded no suma `failed`**: confirmado en `reindex-memory-embeddings.use-case.ts:142-149`.
- **DTO exacto** `EmbeddingReindexStateDTO` (`shared/src/types/embedding.ts:40-50`); `serializeEmbeddingReindexState` emite solo las claves documentadas (sin texto/vector/clave); parse tolerante → idle.
- **`completed` vs `failed` vs `missing`**: `provider-unavailable` con `failed=N` → `completed`; excepción → `failed` + `unknown`; `missing` solo en `completed` (null en running/pending/failed/idle).
- **Frontend**: estados pending/running/completed/failed, contadores, polling con tope + cleanup (`vi.getTimerCount()===0` al desmontar), botón manual deshabilitado + spinner mientras corre, i18n en/es desde diccionario, tamaño (`embedding-settings.tsx` 390 líneas < 500) y aislamiento de feature respetados (`pnpm check` 5/5).
- **Sin migración/dependencias/lockfile**, `EXPORT_SCHEMA_VERSION` intacto, vectores fuera de export/import; fallback léxico bit-igual a S136 verificado por eval (`staleB).toEqual(lexical)` en `memory-vector-retrieval.eval.test.ts:408`).
- **`resumeOnStartup`** sin gate `packaged` (`index.ts:135-141`), solo actúa en pending/running, target activo sobre el persistido, desactivado → idle, corrupto → idle + warn sin volcar contenido.

## Cobertura (gaps de test)

| Gap | ¿Crítico? |
| --- | --- |
| PUT devuelve `pending` real (la ruta mockea todo; nada pine la ordenación microtasks) | No — comportamiento hoy correcto, pero frágil (M3) |
| POST `/embeddings/reindex` con embeddings desactivados (`{0,0,0}`) | No — minor de contrato (M2) |
| Race `finishRun` (schedule tras último check) | No — no es una race real en el event loop (N4) |
| Fuga de `message`/`stack` del error en logs | **Sí — el test es vacuo (M1)**, es el único gap que considero crítico en forma, no en impacto |
| `whenIdle` con rerun pendiente explícito | Cubierto implícitamente (coalesce test `:159`, runNow-rerun `:270`) |
| `resumeOnStartup` concurrente con PUT inmediato | No — ventana muy estrecha y autocoherente (rerun redundante, no corrupción) |

## Riesgos residuales / deuda (candidatos a `Deferred`)

- Reintentos automáticos con backoff por proveedor (ya en el Deferred del RFC).
- Consolidar el ramal `!config` muerto del use case vs el short-circuit del scheduler (M2) para eliminar las dos semánticas de `missing`.
- El warn de JSON corrupto solo se emite en resume, no en GET (N3).
- La garantía `pending` en el PUT descansa en el intercalado de microtasks; considerar `setImmediate` + test de integración (M3).

**Conclusión:** ningún bloqueante. Recomiendo resolver **M1** (privacidad de logs + test vacuo) antes de mergear, y documentar o corregir **M2** (contrato del POST desactivado). El resto puede quedar en `Deferred`.

## Segunda review (fixes, 2026-12-06)

**Estado:** PASS WITH NOTES
**Revisor:** slice-reviewer
**Diff revisado:** `36bff3b..751dd65` (+ `ccbd3a6`)

### Confirmación

- **M1 — RESUELTO.** `memory-embedding-reindex.service.ts:234-242` llama
  `logger.error("Memory embedding reindex failed", undefined, { provider,
  model, errorClass })`. El `PinoLoggerAdapter` no añade la clave `err` cuando
  el error es `undefined`, así que pino no serializa `message`/`stack`. El test
  ahora aserta `logger.error.mock.calls[0]?.[1]` `undefined`, además de
  `errorClass` y el sentinel.
- **M2 — RESUELTO.** `runNow()` arranca con `manual = true`;
  `startLoop`/`runLoop`/`executeRun` propagan el flag. Con config nula y
  `manual`, `executeRun` escribe `idle` y delega en
  `this.deps.reindex.execute()`, restaurando el contrato S137
  `{indexed:0, missing:total, failed:0}`. `schedule()`/`resumeOnStartup()`
  siguen sin ejecutar con embeddings desactivados. Test añadido
  `runNow preserves the manual result when embeddings are disabled`.
- **M4 — RESUELTO.** Comentario obsoleto del fixture de frontend corregido.

### Hallazgo nuevo (resuelto)

**MN1 — Desactivar embeddings no cancelaba un run en vuelo.**
`configure-embedding.use-case.ts:113-120` +
`memory-embedding-reindex.service.ts:191`. Un run ya iniciado podía terminar y
escribir `completed` sobre el `idle` de la desactivación, y seguir enviando
texto durante la cola. Tocaba la invariante de privacidad "desactivar deja de
enviar" del RFC.

**Resolución (`6fd1fa4`):**
- `ConfigureEmbeddingOptions` gana `onTargetCleared`; se invoca cuando
  `disabledTarget` (provider nulo o modelo activo vacío) y no hay pending.
- `MemoryEmbeddingReindexService.cancel()` marca `cancelled`, pide `stop` y
  escribe `idle`; `shouldStop` lo ve entre lotes.
- `executeRun` escribe `idle` (no `completed`/`failed`) si el run fue cancelado;
  `runLoop` no encadena rerun tras un cancel.
- El container conecta `onTargetCleared: () => memoryEmbeddingReindex.cancel()`.
- Tests: `cancels an in-flight run and leaves the state idle` +
  `onTargetCleared` en configure. Backend 1389 tests, frontend 20, eval 124,
  `pnpm check` 5/5.

### Deuda persistente

M3 (garantía `pending` del PUT por microtasks, sin test de integración),
N1 (`interrupted` también en `pending`), N2 (tope de polling 4 min vs "p. ej.
5 min"), N3 (JSON corrupto silencioso en GET, warn solo en resume), N4 (race de
`finishRun` no real) y NN1 (camino manual-desactivado fuera del `try/catch`,
sin regresión frente a S137). Quedan documentados en `Deferred`.
