# S145 — Limpieza de NITs de S144/S143

**Estado:** Completado
**Inicio:** 2026-12-19
**Fin:** 2026-12-19

> `Draft` → `Aprobado` → `En progreso` → `Completado`.
> Solo el usuario cambia `Draft` a `Aprobado`.

## Descripción

S145 cierra la deuda cosmética y los nits no bloqueantes que dejaron las
reviews de S144 (`S144-review.md`) y S143 (`S143-review.md`, segunda review):
consistencia de constantes (`80` → `DEFAULT_COMPACTION_THRESHOLD`), comentarios
de contratos intencionalmente permisivos o con footguns, el manejo explícito de
no-finitos en `clampContextOverride`, la extracción del estado del panel de
settings para alejarse del límite de 500 líneas, el formato JSON estable de las
migraciones (incluido el newline final de `meta/_journal.json`) y el colapso del
coalesce diferido del reindex (residual documentado en `S143-progress.md`
`## Deferred`). Es un slice `chore`/deuda: sin bump de versión, sin release y,
salvo el colapso del coalesce (inalcanzable por HTTP), sin cambio de
comportamiento observable.

## RFC

### Problema

Siete hallazgos no bloqueantes de las reviews, con evidencia de archivo/línea:

1. **S144 NIT #3 — literales `80` en `import-character`.**
   `packages/backend/src/application/use-cases/character/import-character.use-case.ts:378`
   (`settings.compactionThreshold ?? 80`) y `:382` (`rawCompactionThreshold !== 80`)
   usan el literal `80` donde el resto del código usa `DEFAULT_COMPACTION_THRESHOLD`
   (p. ej. `apply-settings-template.use-case.ts:204` y `:212`). El mismo literal
   equivalente existe en
   `drizzle-conversation.repository.ts:49` (`row.compactionThreshold ?? 80`),
   `:237` (`values.compactionThreshold = 80`, rama `explicit === false`) y `:249`
   (`threshold !== 80 ? 1 : 0`, derivación legacy). Consistencia cosmética; sin
   efecto funcional.

2. **S144 NIT #4 — `ExportSettingsSchema` permisivo a propósito.**
   `character.routes.ts:153-155` valida los tres overrides como
   `z.number().nullable().optional()` **sin** `.int()/.min()/.max()`. Ese schema
   lo usa `ApplySettingsTemplateSchema` (ruta `POST
   /characters/:id/settings-imports`), no `ImportCharacterSchema` (que es
   `z.looseObject`). La permisividad es intencional: el apply clampa vía
   `apply-settings-template.use-case.ts` (`toSettingsUpdate` → `clampContextOverride`)
   y la entidad sin abortar, así que un template con un override fuera de rango
   o float **no** debe responder 400 (a diferencia del PATCH de settings, input
   directo de usuario). La asimetría no está explicada en el código.

3. **S144 NIT #5 — `NaN` en `clampContextOverride`.**
   `packages/shared/src/lib/context-policy.ts:100-102`:
   `if (!Number.isFinite(value)) return value === +Infinity ? max : min`. Un
   `NaN` defensivo (o `-Infinity`) cae a `min` (0 = desactivar sección) en
   silencio. Inalcanzable hoy (Zod `.int()` en el PATCH, JSON sin `NaN`,
   guards `!== null` en shared/entidad), pero es un contrato no documentado y no
   pineado.

4. **S144 NIT #6 — `settings-panel.tsx` en 496/500 líneas.**
   `packages/frontend/src/components/conversation/settings-panel.tsx` tiene 496
   líneas (la review citó 496/500), rozando el límite de `pnpm check:arch`
   (500 líneas). No hay aritmética duplicada (usa `resolveContextBudget`/
   `getContextPolicy` compartidos, líneas 125-126), pero el archivo no tiene
   margen para crecer.

5. **S144 NIT #7 — newline final de `meta/_journal.json` y formato JSON de las
   migraciones.**
   `packages/backend/src/infrastructure/database/migrations/meta/_journal.json`
   termina sin `\n` (artefacto de `drizzle-kit generate`). Además, el script
   `format` del backend excluye JSON (`prettier --write "**/*.{ts,tsx}"`), de
   modo que los 25 JSON de `meta/` no están formateados de forma estable.

6. **S143 residual — double-run / zero-overwrite en el coalesce diferido.**
   `memory-embedding-reindex.service.ts:147-170` (`runLoop`): un segundo
   `schedule()` (o `resumeOnStartup`) que llega durante la espera del
   `setImmediate` preserva `rerunRequested`; el primer run diferido hace el
   reindex completo y el rerun es un no-op que sobrescribe `completed` con
   ceros (`{indexed: 0, missing: 0, failed: 0}`). Documentado como limitación
   teórica en `S143-progress.md` `## Deferred` y en la segunda review de
   `S143-review.md` ("MINOR — coalesced-defer path now double-runs and
   under-reports"). Inalcanzable por HTTP (un segundo PUT es otro macrotask;
   el `setImmediate` dispara antes); solo alcanzable con llamadas directas
   `service.schedule()`.

7. **S144 MINOR #1/#2 — contratos ya documentados, ¿falta algo en código?**
   - MINOR #1: `Conversation.create` (`conversation.entity.ts:84-90`)
     canonicaliza un umbral no-80 a `80/false` cuando el flag no se pasa. Es el
     invariante intencional y está documentado en `S144-progress.md`
     `## Decisiones`, pero **no** hay comentario en la entidad que avise del
     footgun a un llamador futuro.
   - MINOR #2: el export incluye `definition` al exportar solo conversaciones
     (`export-character.use-case.ts:78-81`). Ya tiene comentario
     ("Conversations need the character definition to be importable again"),
     así que **no** requiere cambio de código.

### Restricciones

- **Arquitectura de AGENTS.md.** Hexagonal (sin `infrastructure/` en
  `application/`/`domain/`, salvo la excepción `error-handler` documentada);
  `shared/` puro (sin React/Express/Drizzle/zod); límite de 500 líneas en
  `packages/frontend/src/**`; aislamiento de features (sin imports entre
  features, todo dentro de `components/conversation/`); sin archivos muertos
  (todo archivo nuevo debe ser importado); identificadores y comentarios en
  inglés; comentar con moderación (un comentario explica el *porqué*, nunca
  narra el JSX).
- **Sin release/bump/tag.** No se toca el `version` raíz (sigue en `1.59.0`),
  no se crea tag ni release. El cambio de `packages/backend/package.json` es
  solo de script `format` (sin versión ni dependencias) y activa la regla de
  release-readiness: aprobación + dry-run de release en la rama (ver `## Riesgos`).
- **Sin dependencias nuevas, sin migraciones ni cambios de esquema, sin
  `EXPORT_SCHEMA_VERSION`.** El formato de los JSON de `meta/` no altera la
  semántica de las migraciones ni los snapshots.
- **Sin cambios en contratos públicos DTO ni hardening de validación.** El
  `ExportSettingsSchema` sigue permisivo (NIT #4 solo comenta + test de no-400);
  el PATCH sigue validando rango (no se toca); el contrato de
  `Conversation.create` no cambia.
- **No reabrir funcionalidad S144** (overrides / umbral 80 explícito) **ni
  deuda cerrada S143** (M3/N1/N2/N3/N4/NN1) **ni S142, ni embeddings/tokenizer/
  RAG/reranking/memoria entre conversaciones.**
- **Sin red en tests.** Todo determinista (fake `deterministic-embedding`,
  SQLite temporal cuando haga falta); el scheduler no usa `setTimeout`/`sleep`.
- **Formato JSON acotado.** Formatear SOLO los JSON del backend; **no** ejecutar
  el `format` completo (el árbol TS/TSX del backend está driftado respecto a
  Prettier, ~420 archivos) ni formatear JSON de otros paquetes/raíz.
- **Paridad.** Los refactors (#3, #4, #5, #6, #7, MINOR #1/#2) no cambian
  comportamiento: `pnpm check`, tests backend/frontend y `pnpm eval` deben
  quedar en verde con los mismos números que hoy (193 archivos / 1451 tests
  backend, 101 / 564 frontend, eval 7 / 150).

### Opciones consideradas

| Ítem | Opción | Ventajas | Costes | ¿Elegida? |
| ---- | ------ | -------- | ------ | --------- |
| #3 | **A. Sustituir todos los literales `80` de producción por `DEFAULT_COMPACTION_THRESHOLD`** (import-character ×2 y drizzle-repo ×3) | Una única fuente de verdad para el "default legado"; elimina la clase de bug "olvidé actualizar un 80" | Diff cosmético en 2 archivos; import adicional del símbolo | **Sí** |
| #3 | B. Solo `import-character` (alcance literal del NIT) | Diff mínimo | Deja el mismo literal en `drizzle-conversation.repository.ts` (mismo concepto) | No |
| #4 | **A. Comentario breve en `ExportSettingsSchema` + test de ruta (obligatorio) en `character-settings-imports.routes.test.ts`** | Documenta la asimetría; pine el "no 400" que es la razón de ser | Un comentario + un test de ruta | **Sí** |
| #4 | B. Solo comentario, sin test | Mínimo | El contrato queda sin prueba directa a nivel de ruta | No |
| #4 | C. Endurecer el schema (añadir `.int().min().max()`) | Simetría con el PATCH | Cambia el contrato (el apply empezaría a devolver 400); fuera de alcance explícito | No |
| #5 | **A. Hacer explícito el manejo de no-finitos (NaN/−Inf → min, +Inf → max) + comentario + tests unitarios, SIN cambio de comportamiento** | Contrato deliberado y pineado; cero riesgo de regresión; NaN inalcanzable en prod | Solo verbosidad del helper y 3 asserts | **Sí** |
| #5 | B. `NaN` → `max` | "No desactivar por sorpresa" | Igual de arbitrario; un NaN silencioso a 8192 tokens es peor (derroche) | No |
| #5 | C. `NaN` → throw | Falla ruidoso | Rompe el contrato defensivo ("nunca bloquear"); mayor blast radius | No |
| #5 | D. Devolver `null`/sentinel para "sin override" | Semánticamente limpio | Cambia el tipo de retorno y todos los consumidores; fuera del alcance de un NIT | No |
| #6 (panel) | **A. Extraer hook `use-model-settings.ts`** (estado + derivados + buildUpdate del modelo), dejando el JSX y el reset-confirm en el panel | Espejo de `use-historia-settings.ts`; sin JSX nuevo; sin props nuevas entre componentes; margen ~70 líneas | Un archivo nuevo (importado por settings-panel → cumple dead-file) | **Sí** |
| #6 (panel) | B. Extraer componente `model-settings-dialog.tsx` autocontenido | Más margen (~110 líneas) | Nuevo componente + compartir `ActionsFooter` + reset-confirm; más superficie de cambio | No |
| #6 (panel) | C. No tocar y documentar "rozando el límite" | Cero | Deja el archivo a 4 líneas del fallo de `check:arch` | No |
| #7 | A. Documentar como artefacto generado (no editar) | Cero diff | No es un fix; el artefacto sigue sin mantener | No |
| #7 | B. Añadir el `\n` a mano una vez | Diff mínimo hoy | Inestable (reintroducido por `db:generate`); sin formatter que lo mantenga | No |
| #7 | **C. Extender `format` del backend a JSON y formatear SOLO los JSON** | Fix estable y automático; la salida de `drizzle-kit generate` queda formateada | ~6967 líneas de diff en 25 snapshots; requiere no tocar el TS/TSX driftado; dry-run de release por cambio de package.json | **Sí** |
| S143 coalesce | **A. Colapsar el coalesce diferido en UN run** (limpiar también `rerunRequested` tras el defer cuando `!cancelled`) + red test | Elimina el double-run/zero-overwrite; no toca invariantes (single-flight, `finally`, cancel, rerun-durante-loop); baja riesgo | Cambio pequeño en `runLoop` + ajuste de 2 tests (M3b, coalesce) | **Sí** |
| S143 coalesce | B. Dejar documentado como limitación teórica | Cero código | Deja un bug real (aunque inalcanzable por HTTP) de estado `completed` con ceros | No |

**Descarte explícito de #4C:** endurecer `ExportSettingsSchema` cambiaría el
contrato público (un template con override fuera de rango empezaría a devolver
400) y contradice la decisión S144 de "clamp sin abortar". Fuera de alcance.

**Descarte explícito de #5B/C/D:** ver tabla. El helper es un *clamp defensivo*
puro que siempre devuelve un número en `[min,max]`; cambiar el tipo o lanzar
rompería el contrato "nunca bloquear el chat" y ampliaría el blast radius
(consumidores: entidad, `drizzle-conversation.repository`, `update-conversation-settings`,
`apply-settings-template`, `import-character`, `resolveContextBudget`). El
mapeo determinista actual es el correcto; solo falta hacerlo explícito y
pinearlo.

**Descarte explícito de #7A/B:** documentar (A) no es un fix y deja el artefacto
sin mantener; añadir el `\n` a mano (B) es inestable (reintroducido por
`drizzle-kit generate` y sin formatter que lo mantenga). Se elige C con el matiz
crítico de formatear SOLO los JSON (no el árbol TS/TSX, que está driftado y
queda fuera de alcance).

### Decisión

Decisiones confirmadas por el usuario (2026-12-19); son definitivas, sin
optionalidad:

1. **#3 — constantes.** Sustituir los 5 literales `80` de producción que
   denotan `DEFAULT_COMPACTION_THRESHOLD` por la constante: `import-character.use-case.ts:378,382`
   y `drizzle-conversation.repository.ts:49,237,249`. Añadir
   `DEFAULT_COMPACTION_THRESHOLD` a los imports de `@workspace/shared/lib/compaction`
   de ambos archivos. Los tests/evals conservan sus literales `80` (pinean el
   contrato S138/S144 con valores concretos).
2. **#4 — comentario + test de ruta (obligatorio).** Añadir un comentario breve
   en inglés sobre `ExportSettingsSchema` (líneas 153-155) y un test de ruta en
   `character-settings-imports.routes.test.ts` que envía un
   `standaloneSettings` con `memoryOverride: 99999` (fuera de rango) y
   `summaryOutputOverride: 4096.7` (float) y aserta **200 (no 400)** y que
   `applySettingsTemplate.execute` recibe los settings (el schema es permisivo).
   El clamp ya está pineado por `apply-settings-template.use-case.test.ts:512-532`.
   Sin hardening.
3. **#5 — no-finitos explícitos, SIN cambio de comportamiento.** Reescribir
   `clampContextOverride` para separar `NaN`, `+Infinity` y `-Infinity` de forma
   explícita con un comentario que documenta el contrato:
   `NaN → min`, `+Infinity → max`, `-Infinity → min`, y el resto `Math.round` +
   clamp. Resultado bit-igual al actual. Añadir 3 asserts en
   `context-overrides.test.ts` (NaN → 0, `+Infinity` → max, `-Infinity` → 0).
   Sin red test (no hay cambio de comportamiento).
4. **#6 — extracción `use-model-settings.ts`.** Extraer del panel al hook el
   estado local del modelo, los derivados, `reset()` y un `buildUpdate()`
   (ver detalle). Objetivo: `settings-panel.tsx ≤ ~440` líneas.
5. **#7 — extender `format` del backend a JSON y formatear solo los JSON.**
   Cambiar `packages/backend/package.json` `format` a
   `prettier --write "**/*.{ts,tsx,json}"` y formatear únicamente los 25 JSON de
   `meta/` (ver detalle). No ejecutar el format completo ni tocar otros
   paquetes/raíz.
6. **S143 coalesce — FIX con red test.** Limpiar también `rerunRequested` junto
   a `stopRequested` en la rama `if (!this.cancelled)` tras el `setImmediate`,
   colapsando el coalesce diferido en UN run. Red test primero + ajuste de M3b
   y del test de coalesce.
7. **MINOR #1 — JSDoc en `Conversation.create`.** Documentar el invariante
   canónico (`explicit=false ⇒ threshold=80`). **MINOR #2 — sin cambio** (ya
   comentado).
8. **CHANGELOG — sin entrada `[Unreleased]`.** Todo es interno/cosmético; el
   coalesce es inalcanzable por HTTP (no visible para el usuario).
9. **Plan de eval — sin eval nuevo.** Ver `## Plan de eval`.

#### Decisión por ítem

##### 1. Literales `80` → `DEFAULT_COMPACTION_THRESHOLD` (#3)

- `import-character.use-case.ts`:
  - `settings.compactionThreshold ?? DEFAULT_COMPACTION_THRESHOLD` (línea 378).
  - `rawCompactionThreshold !== DEFAULT_COMPACTION_THRESHOLD` (línea 382).
  - Añadir `DEFAULT_COMPACTION_THRESHOLD` al import de
    `@workspace/shared/lib/compaction` (línea 17).
- `drizzle-conversation.repository.ts`:
  - `compactionThreshold: row.compactionThreshold ?? DEFAULT_COMPACTION_THRESHOLD`
    (línea 49, en `toConversation`).
  - `values.compactionThreshold = DEFAULT_COMPACTION_THRESHOLD` (línea 237,
    rama `explicit === false`).
  - `values.compactionThresholdExplicit = threshold !== DEFAULT_COMPACTION_THRESHOLD ? 1 : 0`
    (línea 249, derivación legacy).
  - Añadir `DEFAULT_COMPACTION_THRESHOLD` al import de
    `@workspace/shared/lib/compaction` (línea 14).
- **No** se tocan los literales `80` de tests/evals
  (`update-conversation-settings.use-case.test.ts:616`,
  `context-overrides.eval.test.ts:856`, `context-compaction.service.test.ts:608`,
  el comentario `context-policy.ts:298`) ni el `80` de `context-policy.ts:59`
  (dato de `CONTEXT_POLICIES.balanced.compaction`, no el "default legado").
- Sin cambio de comportamiento: `DEFAULT_COMPACTION_THRESHOLD === 80`.

##### 2. `ExportSettingsSchema` permisivo (#4) — comentario + test de ruta

Comentario (inglés, breve, encima de las líneas 153-155):

```ts
// Overrides are intentionally not range/integer-validated here (unlike the
// PATCH): the settings template clamps via the use case without failing, so an
// out-of-range or fractional override must not 400.
memoryOverride: z.number().nullable().optional(),
summaryOutputOverride: z.number().nullable().optional(),
summaryMemoryOverride: z.number().nullable().optional(),
```

Test **obligatorio** en
`packages/backend/src/infrastructure/adapters/primary/routes/character-settings-imports.routes.test.ts`
(archivo existente, mockea `applySettingsTemplate.execute`): un nuevo `it`
que hace `POST /characters/char-1/settings-imports` con
`standaloneSettings: { memoryOverride: 99999, summaryOutputOverride: 4096.7 }`
y aserta `response.status === 200` (no 400) y que `execute` fue llamado con
esos settings intactos (el schema no rechaza ni reescribe; el clamp ocurre en
el use case, ya pineado en `apply-settings-template.use-case.test.ts:512-532`).
Sin hardening del schema.

##### 3. `clampContextOverride` no-finitos (#5) — SIN cambio de comportamiento

Propuesta (equivalente al código actual, solo explícita):

```ts
export const clampContextOverride = (
  section: ContextOverrideSection,
  value: number,
): number => {
  const { min, max } = CONTEXT_OVERRIDE_LIMITS[section]
  // Deterministic defensive mapping for non-finite inputs. NaN and -Infinity
  // clamp to min (0 = disable the section) rather than yielding a garbage token
  // count; +Infinity clamps to max. NaN is unreachable in practice (Zod .int()
  // on the PATCH, JSON has no NaN, and every caller guards null first).
  if (Number.isNaN(value) || value === Number.NEGATIVE_INFINITY) return min
  if (value === Number.POSITIVE_INFINITY) return max
  return Math.min(max, Math.max(min, Math.round(value)))
}
```

Tests (en `packages/backend/src/application/services/context-overrides.test.ts`,
describe existente `CONTEXT_OVERRIDE_LIMITS and clampContextOverride`):
`clampContextOverride("memory", Number.NaN) === 0`,
`clampContextOverride("memory", Number.POSITIVE_INFINITY) === 8192`,
`clampContextOverride("memory", Number.NEGATIVE_INFINITY) === 0`.

**Contrato resultante (documentado y pineado):** la función devuelve siempre un
entero en `[min,max]` para cualquier `number`, incluidos los no-finitos. No hay
red test (resultado bit-igual).

##### 4. Extracción de `settings-panel.tsx` (#6)

Archivo nuevo `packages/frontend/src/components/conversation/use-model-settings.ts`
(espejo de `use-historia-settings.ts`). API propuesta:

```ts
export function useModelSettings(current: ConversationDetail): {
  modelUpdate: ModelUpdate
  setModelUpdate: (u: ModelUpdate) => void
  temperature: number
  setTemperature: (v: number) => void
  maxTokens: number
  setMaxTokens: (v: number) => void
  topP: number
  setTopP: (v: number) => void
  frequencyPenalty: number
  setFrequencyPenalty: (v: number) => void
  presencePenalty: number
  setPresencePenalty: (v: number) => void
  stopSequences: string
  setStopSequences: (v: string) => void
  isDefaults: boolean
  hasChanges: boolean
  reset: () => void
  buildUpdate: () => { settings: ConversationSettingsUpdate; blocked: boolean }
}
```

Qué se mueve:
- Estado (líneas 109-121 del panel): `modelUpdate`, `temperature`, `maxTokens`,
  `topP`, `frequencyPenalty`, `presencePenalty`, `stopSequences`.
- Derivados (138-141 `isModeloDefaults`, 143-154 `modeloHasChanges`).
- `resetModeloValues` (172-179) → `reset()`.
- Cuerpo de `handleSaveModelo` (221-253): cálculo del diff
  (`clampOutputTokens`, `modelChanged`, `nextWorkingWindow`, etc.) → `buildUpdate()`
  devuelve `settings` y `blocked = (window !== null && nextMaxTokens >= window)`.
  El `toast.error` del caso bloqueado y el `persistSettings` se quedan en el
  panel.

Qué se queda en el panel: el JSX de los cuatro diálogos, `ActionsFooter`,
`handleModeloReset`/`doReset`/el reset-confirm compartido, `handleSaveModelo`
(reducido a `const { settings, blocked } = modelo.buildUpdate(); if (blocked) { toast.error(...); return } await persistSettings(settings)`), y las líneas 125-126
(`policyPlan`/`policyCompactionThreshold`) que siguen usando `resolveContextBudget`/
`getContextPolicy` como única fuente.

Resultado esperado: `settings-panel.tsx` baja de 496 a **≤ ~440** líneas (margen
~60 sobre el límite). Sin cambio de comportamiento; `settings-panel.test.tsx`
sigue verde sin tocar.

**Nota:** `use-model-settings.ts` es importado por `settings-panel.tsx` (cumple
el dead-file check) y vive dentro de `components/conversation/` (cumple
aislamiento de features; no importa de otras features). No importa
`lib/stores/**`/`lib/api/**`/`components/**` de otras features. Como es un hook
de feature, vive en `components/conversation/` (no en `lib/hooks/`, que es solo
para hooks genéricos agnósticos).

##### 5. Newline final de `_journal.json` y formato JSON de migraciones (#7)

- **Script `format`:** cambiar `packages/backend/package.json` de
  `"format": "prettier --write \"**/*.{ts,tsx}\""` a
  `"format": "prettier --write \"**/*.{ts,tsx,json}\""`. Solo backend (donde
  vive el journal/snapshots de Drizzle); **no** se tocan otros paquetes ni el
  glob raíz.
- **Formatear SOLO los JSON, nunca el format completo.** El árbol TS/TSX del
  backend está driftado respecto a Prettier (`pnpm exec prettier --check
  "packages/backend/**/*.{ts,tsx}"` reporta ~420 archivos); ejecutar
  `pnpm --filter @workspace/backend format` reescribiría esos 420 archivos
  ajenos a la slice. Formatear únicamente los JSON:
  `pnpm --filter @workspace/backend exec prettier --write "**/*.json"` (o, más
  acotado, `src/infrastructure/database/migrations/meta/*.json`).
- **Alcance.** El backend tiene 27 JSON: `package.json` y `tsconfig.json` ya
  están limpios; **25** bajo `src/infrastructure/database/migrations/meta/`
  (24 snapshots + `_journal.json`) cambian (~6967 líneas de diff por reformateo
  de snapshots — colapso de arrays de un elemento, indentado, etc. — más el
  newline final del journal). Verificar el conteo antes de commitear.
- **Aceptación del formato:** (1) semántica JSON idéntica (comparar
  `JSON.stringify(JSON.parse(nuevo))` contra el viejo; solo cambian
  whitespace/newline); (2) tests de migración/snapshot en verde; (3) validez de
  snapshot de Drizzle preservada; (4)
  `pnpm --filter @workspace/backend exec prettier --check "**/*.json"` pasa;
  (5) ningún archivo TS/TSX cambia por este formato.
- **Resultado estable:** tras esto, la salida de `drizzle-kit generate` queda
  formateada (fix estable), aun con el drift TS/TSX preexistente (que se
  documenta como fuera de alcance).

##### 6. Colapso del coalesce diferido del reindex (S143 residual) — FIX

Cambio en `memory-embedding-reindex.service.ts:156-159`:

```ts
// A coalesced schedule must neither abort nor repeat the run that has not
// started yet: the deferred run already reads the latest config, so a rerun
// queued during the wait is redundant. Keep a pending cancel stop request.
if (!this.cancelled) {
  this.stopRequested = false
  this.rerunRequested = false
}
```

Razonamiento de invariantes (probado contra los tests existentes):

- **Single-flight** (`activeRun` prometido en el mismo tick, `finally` limpia
  una sola vía): intacto; el colapso no crea ni solapa runs (`maxActive` sigue 1).
- **Cancel durante el defer:** `cancel()` pone `cancelled = true`; la rama
  `!this.cancelled` se salta, `stopRequested` queda `true` y el primer
  `executeRun` corta con `shouldStop() === true` y escribe idle. Sin cambio.
- **Rerun durante un loop YA corriendo** (segundo `schedule()` tras haber pasado
  el defer): es un camino distinto (la rama `!this.cancelled` ya se ejecutó
  antes); `rerunRequested` se fija después y el `do/while` hace el segundo run.
  Sin cambio.
- **`runNow()`/`whenIdle()`** comparten `activeRun`; con el colapso, `runNow()`
  resuelve al resultado del único run (antes resolvía al del rerun). Cambio
  observable solo en el escenario coalesce-durante-defer (inalcanzable por HTTP).
- **M3/N1/N2/N3/N4/NN1** no se tocan: `pending` determinista, `interrupted`,
  polling 4 min, GET silencioso, `finally`, manual-desactivado intactos.

Ajustes de tests en `memory-embedding-reindex.service.test.ts`:

- **Red test nuevo** (falla antes del fix): "collapses a coalesced schedule
  during the defer into a single run". Doble `service.schedule()` antes de
  drenar el check phase, primer run devuelve `result({ indexed: 4, missing: 2 })`,
  asertar `execute` llamado **1** vez y `readState()` → `completed` con
  `indexed: 4, missing: 2` (hoy: 2 llamadas y `completed` con `indexed: 0`
  por el zero-overwrite).
- **M3b** ("assigns activeRun in the same tick and shares the deferred run",
  líneas 201-256): `expect(execute).toHaveBeenCalledTimes(1)` final (hoy 2),
  `await expect(manual).resolves.toEqual(result())` (hoy `result({ indexed: 3 })`),
  y quitar el segundo `mockImplementationOnce` (quedaría sin uso).
- **Coalesce** ("coalesces two schedule calls…", líneas 258-294): renombrar a
  "collapses two schedule calls during the defer into a single flight" y
  `expect(execute).toHaveBeenCalledTimes(1)` (hoy 2).

##### 7. MINOR #1/#2

- **MINOR #1:** JSDoc breve en `conversation.entity.ts` sobre `create` (o sobre
  las líneas 84-90) documentando el invariante canónico: omitir
  `compactionThresholdExplicit` equivale a `false` y canonicaliza un umbral
  no-80 a `80/false`; los llamadores deben pasar el flag para preservar un
  valor explícito. Sin cambio de comportamiento.
- **MINOR #2:** sin cambio (ya comentado en `export-character.use-case.ts:78`).

### Fuera de alcance

- Release/version bump/tag (salvo el dry-run de release que exige el cambio de
  script, sin publicar); sin entrada `[Unreleased]` en CHANGELOG.
- Endurecer `ExportSettingsSchema` (añadir `.int()/.min()/.max()`) — cambiaría
  el contrato del settings-import (400).
- Cambiar el tipo de retorno o el contrato de `clampContextOverride` (throw /
  `null` / sentinel).
- Extraer el diálogo completo de Modelo como componente (opción B descartada).
- Ampliar el glob de `format` de otros paquetes o del raíz; formatear los ~420
  archivos TS/TSX driftados del backend (drift preexistente, se documenta).
- Reintentos/backoff, límite de coste/ventana (S142/S143 Deferred), RAG,
  reranking, memoria entre conversaciones, tokenizer (S139), catálogo de modelos.
- Reabrir M3/N1/N2/N3/N4/NN1 (S143) ni la funcionalidad S144 (overrides / 80
  explícito).

### Riesgos

- **Cambio de `packages/backend/package.json` (script `format`).** Aunque no
  cambia versión ni dependencias, activa la regla de release-readiness del
  slice-workflow: en la etapa de release hay que **pedir aprobación** y ejecutar
  el dry-run `gh workflow run release.yml --repo TheFallen0000/roleplay-manager
  --ref chore/S145-nits -f publish=false` (y `gh run watch <run-id>`), esperando
  los cinco targets. El **push de la rama** necesario para el dry-run es una
  puerta humana.
- **Reformateo de 25 snapshots (~6967 líneas).** Mitigación: verificar la
  equivalencia semántica (parsed JSON idéntico), correr los tests de migración/
  snapshot y `prettier --check` solo sobre JSON, y confirmar que ningún TS/TSX
  cambia. Un diff tan grande puede oscurecer el review; si el revisor lo
  considera excesivo, se puede acotar a `src/infrastructure/database/migrations/meta/*.json`
  (que ya es todo el alcance relevante) y confirmar que `package.json`/
  `tsconfig.json` no se tocan.
- **Colapso del coalesce (#6).** Es un cambio de comportamiento (real, aunque
  HTTP-inalcanzable) sobre un camino ya revisado en S143; depende del
  razonamiento "el run diferido ya lee la config más reciente, luego el rerun
  es redundante". El revisor debe validarlo adversariamente.
- **Drift TS/TSX del backend.** Si alguien ejecuta `pnpm --filter @workspace/backend
  format` (con el nuevo glob) reformatearía ~420 archivos ajenos. Documentar en
  la PR que el formato completo está fuera de alcance y que solo se formatean
  los JSON.

## Plan de eval

**¿Se requiere eval? No.** Justificación:

- **#5 (`context-policy.ts`)** toca contexto, pero solo el manejo de entradas
  no-finitas **inalcanzables** (NaN/±Infinity) y es una reescritura
  bit-igual del helper; no cambia la aritmética de presupuesto, el plan ni el
  prompt. La paridad de contexto ya está pineada por el eval actual
  (`pnpm --filter @workspace/backend eval`, **7 archivos / 150 tests**) y por
  `context-overrides.test.ts`/`context-policy.test.ts`. No se añade baseline ni
  umbral: los 150 tests de eval y los tests unitarios de overrides deben quedar
  **verdes sin cambios de expectativas**.
- **#6 (coalesce del reindex)** toca el scheduler de embeddings, no la calidad
  del retrieval ni el prompt. No hay métrica de recall/contradicciones en juego;
  el contrato (transiciones de estado, single-flight, cancel) ya está pineado
  por `memory-embedding-reindex.service.test.ts` con el fake determinista sin
  red. El red test nuevo es unitario, no un eval.
- **#7 (formato JSON)** no afecta al eval ni a la lógica: solo whitespace/newline
  en artefactos de migración (semántica idéntica). No toca fixtures de eval.
- **#3/#4/MINOR** son comentarios/refactor cosmético sin cambio de
  comportamiento.

**Verificación de paridad (sin baseline nuevo):** tras implementar, ejecutar
`pnpm --filter @workspace/backend eval` y confirmar **7 archivos / 150 tests**
verdes (mismos números que S144), y
`pnpm --filter @workspace/frontend exec vitest run` → 101 archivos / 564 tests,
`pnpm --filter @workspace/backend test` → 193 archivos / 1451 tests (el número
puede variar en ±1 por el red test nuevo y los asserts de no-finitos; se
registra el delta exacto en `## Verificación`).

## Criterios de aceptación

- [x] #3: `import-character.use-case.ts` y `drizzle-conversation.repository.ts`
      usan `DEFAULT_COMPACTION_THRESHOLD` (cero literales `80` de producción en
      esos dos archivos); imports actualizados; sin cambio de comportamiento.
- [x] #4: comentario en inglés en `ExportSettingsSchema` explicando la
      permisividad intencional; test de ruta en
      `character-settings-imports.routes.test.ts` que envía `memoryOverride:
      99999` + `summaryOutputOverride: 4096.7` y aserta 200 (no 400) y que
      `execute` recibe los settings; sin endurecer el schema.
- [x] #5: `clampContextOverride` con manejo explícito de `NaN`/`±Infinity` +
      comentario; 3 asserts en `context-overrides.test.ts`; resultado bit-igual
      al actual (sin red test).
- [x] #6: `use-model-settings.ts` extraído; `settings-panel.tsx` ≤ ~440 líneas
      (final: 416); sin aritmética duplicada (`resolveContextBudget`/
      `getContextPolicy` siguen siendo la única fuente); `settings-panel.test.tsx`
      verde sin editar; `check:arch` verde (500 líneas + dead-file + feature
      isolation).
- [x] #7: `packages/backend/package.json` `format` incluye JSON; solo los 25
      JSON de `meta/` reformateados (semántica idéntica: 0 diffs semánticos,
      `_journal.json` con newline final); ningún TS/TSX ni JSON de otros
      paquetes cambia; `pnpm --filter @workspace/backend exec prettier --check
      "**/*.json"` pasa; tests de migración/snapshot en verde; sin
      migración/esquema nuevos.
- [x] S143 coalesce: red test falla antes del fix y pasa después; M3b y coalesce
      ajustados a UN run; `completed` conserva los conteos reales del primer run
      (sin zero-overwrite); cancel/runNow/resumeOnStartup/whenIdle y
      rerun-durante-loop intactos; M3/N1/N2/N3/N4/NN1 sin tocar.
- [x] MINOR #1: JSDoc del invariante canónico en `Conversation.create`; MINOR #2
      sin cambio.
- [x] Sin bump de versión, sin dependencias, sin `EXPORT_SCHEMA_VERSION`, sin
      cambios de DTO públicos ni hardening. (Verificado: versión raíz sigue en
      `1.59.0`, sin dependencias/migraciones/`EXPORT_SCHEMA_VERSION`/DTO. La
      aprobación humana y el dry-run de release por el cambio de script `format`
      se rastrean por separado; ver `## Riesgos` y `S145-release.md`.)
- [x] `pnpm check` (arch 7/7, typecheck 5/5, lint 5/5), tests backend/frontend,
      `pnpm build` (4/4), `pnpm audit --prod` y `git diff --check` en verde.
      (`pnpm build`: 4/4 tareas, sin archivos versionados sucios, `release.json`
      sin cambios; `pnpm audit --prod`: `No known vulnerabilities found`;
      `prettier --check "**/*.json"` PASS; resto verificado en
      `## Verificación` y `docs/10-slices/S145-release.md`.)
- [x] CHANGELOG: sin entrada `[Unreleased]` (ver `## Decisión`).
- [x] Dry-run de release en la rama (cambio de script en
      `packages/backend/package.json`): run `50523010426` **success** con
      `publish=false` (publish skipped); cinco targets
      `win-x64/linux-x64/linux-arm64/mac-arm64/mac-x64` pasaron.
- [x] CI `Checks` verde en el commit final: run `50523761697` **success**
      (~1m58s) sobre `9079541` (incluye quality gates, audit de dependencias de
      producción, tests de backend, evals de backend, tests de frontend y build).
      Run inicial `50523017431` en `6dc5d35` como contexto previo.
- [x] Merge: PR #188 merged vía **squash merge** en `5b00383`
      (`chore(cleanup): close S144/S143 review nits (#188)`) el 2026-12-19; rama
      `chore/S145-nits` borrada en local y remoto; `master` local limpio en
      `5b00383`.

## Red tests

Solo #6 (coalesce) cambia comportamiento. Ejecutado el 2026-12-19:

- **Comando:**
  `pnpm --filter @workspace/backend exec vitest run src/application/services/embedding/memory-embedding-reindex.service.test.ts`
- **Resultado:** **3 failed | 24 passed (27)**, exit 1.
  - `collapses a coalesced schedule during the defer into a single run`
    falla: `expected "vi.fn()" to be called 1 times, but got 2 times` (hoy hay
    rerun y `readState()` acabaría en `completed` con `indexed: 0`).
  - `collapses two schedule calls during the defer into a single flight`
    falla: `expected "vi.fn()" to be called 1 times, but got 2 times`.
  - `assigns activeRun in the same tick and shares the deferred run` (M3b)
    falla: `manual` resuelve con `indexed: 0` en vez del resultado del primer
    run (`indexed: 2`).
- **Salida relevante:**
  ```text
  FAIL ... > assigns activeRun in the same tick and shares the deferred run
  AssertionError: expected { indexed: 0, missing: 0, failed: 0 } to deeply equal { indexed: 2, missing: 0, failed: 0 }
  FAIL ... > collapses a coalesced schedule during the defer into a single run
  AssertionError: expected "vi.fn()" to be called 1 times, but got 2 times
  FAIL ... > collapses two schedule calls during the defer into a single flight
  AssertionError: expected "vi.fn()" to be called 1 times, but got 2 times
  Tests  3 failed | 24 passed (27)
  ```

Los tests de #4 y #5 son de regresión (pasan en verde ya, no hay cambio de
comportamiento):

- `pnpm --filter @workspace/backend exec vitest run src/infrastructure/adapters/primary/routes/character-settings-imports.routes.test.ts src/application/services/context-overrides.test.ts`
  → **2 files / 19 tests passed**, exit 0.

Los refactors (#3, #4, #5, #6-panel, #7, MINOR #1/#2) no tienen red test:
descansan en los tests existentes (ver `## Plan de eval`) más el test de ruta
de #4 y los asserts de regresión de #5.

## Decisiones

Decisiones implementadas y su justificación (todas dentro del RFC aprobado):

- **#3 — constantes (`DEFAULT_COMPACTION_THRESHOLD`).** Sustituidos los 5
  literales `80` de producción: `import-character.use-case.ts` (2) y
  `drizzle-conversation.repository.ts` (3), añadiendo el import de
  `@workspace/shared/lib/compaction` en ambos. Los literales `80` de
  tests/evals se mantienen intactos (pinean el contrato con valores concretos).
  Cero literales `80` de producción restantes en esos dos archivos.
- **#4 — comentario + test de ruta.** Comentario breve en inglés sobre
  `ExportSettingsSchema` (`character.routes.ts:153-155`) explicando que los
  overrides no se validan por rango/entero a propósito (el template de settings
  clampa en el use case sin abortar; a diferencia del PATCH, un override fuera de
  rango o float no debe dar 400). Test obligatorio en
  `character-settings-imports.routes.test.ts`: `POST
  /characters/char-1/settings-imports` con `memoryOverride: 99999` y
  `summaryOutputOverride: 4096.7`, asertando 200 (no 400) y que `execute` recibe
  los settings intactos. `ExportSettingsSchema` es el schema que usa la ruta de
  settings template (`ApplySettingsTemplateSchema`); el clamp está pineado en
  `apply-settings-template.use-case.test.ts` (no se endurece el schema).
- **#5 — `clampContextOverride` no-finitos.** Mapeo explícito y documentado:
  `NaN` y `-Infinity` → `min`, `+Infinity` → `max`, finitos → `Math.round` +
  clamp; resultado bit-idéntico al anterior. 3 asserts de regresión en
  `context-overrides.test.ts` (`NaN` → 0, `+Infinity` → max, `-Infinity` → 0).
  Sin red test (no hay cambio de comportamiento).
- **#6 — extracción `use-model-settings.ts`.** Extraídos estado, derivados,
  `reset()` y `buildUpdate()`; el JSX, `persistSettings` y el reset-confirm se
  quedan en el panel. **Desviación intencional respecto a la API propuesta en el
  RFC (review NIT #1):** `buildUpdate()` devuelve `{ settings:
  ConversationSettingsUpdate; blocked: { maxTokens: number; window: number } |
  null }` en lugar de `blocked: boolean`, para que el `toast.error` siga en el
  panel con `{ maxTokens, window }` sin duplicar la aritmética que vive en el
  hook. Resultado: `use-model-settings.ts` 154 líneas, `settings-panel.tsx` 416
  líneas (desde 496; margen amplio bajo el límite de 500).
  `settings-panel.test.tsx` sin cambios y en verde; `resolveContextBudget`/
  `getContextPolicy` siguen siendo la única fuente.
- **#7 — formato JSON de migraciones.** `packages/backend/package.json`
  `format` pasa a `prettier --write "**/*.{ts,tsx,json}"`. Solo se formatean los
  25 JSON de `src/infrastructure/database/migrations/meta/` (24 snapshots +
  `_journal.json`): comparación semántica contra HEAD (JSON parseado) con **0
  diffs semánticos**; `_journal.json` gana únicamente el newline final. Diff
  total del slice: 37 archivos, 1122 inserciones / 2736 eliminaciones. Ningún
  TS/TSX se reformatea: el drift preexistente de Prettier en el backend (~420
  archivos TS/TSX) queda explícitamente fuera de alcance; no ejecutar
  `pnpm --filter @workspace/backend format` completo (el PR lo anota). El cambio
  de script en `package.json` exige aprobación humana del push y dry-run de
  release en la etapa de release.
- **S143 coalesce — colapso en un único run.** En `runLoop`, tras la espera del
  `setImmediate`, la rama `if (!this.cancelled)` limpia también
  `rerunRequested` (junto a `stopRequested`): el run diferido ya lee la config
  más reciente, así que un rerun encolado durante la espera es redundante. Un
  `schedule()` durante el defer colapsa en un solo run y `completed` conserva
  los conteos reales (sin zero-overwrite); `runNow()` resuelve el resultado del
  único run. Single-flight, `cancel()` durante el defer, rerun durante un loop
  ya en marcha, `resumeOnStartup()`/`whenIdle()`/`finally` y M3/N1/N2/N3/N4/NN1
  quedan intactos. Ajustes de tests: nuevo red test, M3b a 1 llamada +
  `resolves.toEqual(result())` + eliminación del segundo
  `mockImplementationOnce`, y test de coalesce renombrado a single flight con 1
  llamada.
- **MINOR #1/#2.** MINOR #1: JSDoc en `Conversation.create` documenta el
  invariante canónico (omitir `compactionThresholdExplicit` equivale a `false` y
  canonicaliza un umbral no-80 a `80/false`; pasar el flag para preservar un
  valor explícito). MINOR #2: sin cambio, ya estaba comentado.
- **Revisión — NIT #2.** El comentario de `context-policy.ts` mantiene la
  redacción "every caller guards null first" aprobada en el RFC (ligeramente
  imprecisa, inofensiva); sin cambio.
- **CHANGELOG — sin entrada `[Unreleased]`.** Decisión explícita del RFC: todo
  es interno/cosmético y el fix del coalesce es inalcanzable por HTTP (no hay
  comportamiento observable para el usuario). Sin bump de versión (raíz en
  `1.59.0`), sin tag/release, sin dependencias, sin migración/esquema nuevos y
  `EXPORT_SCHEMA_VERSION` sigue en 1.
- **Eval — no requerido.** Justificado en `## Plan de eval`; paridad confirmada
  con los mismos 7 archivos / 150 tests que S144.

## Verificación

- **Red test (antes del fix):** `pnpm --filter @workspace/backend exec vitest
  run src/application/services/embedding/memory-embedding-reindex.service.test.ts`
  → **3 failed | 24 passed (27)**, exit 1 (M3b, nuevo test de coalesce y test de
  coalesce ajustado; `execute` llamado 2 veces; manual `indexed: 0` en vez de 2).
  Ver detalle en `## Red tests`.
- **Tests dirigidos (después del fix):** embedding service + route test de #4 +
  `context-overrides.test.ts` → **3 files / 46 tests passed**.
- **`pnpm --filter @workspace/backend test`:** **193 files / 1454 tests passed**
  (delta +3 respecto a los 1451 de S144).
- **`pnpm --filter @workspace/frontend exec vitest run`:** **101 files / 564
  tests passed** (igual que S144; `settings-panel.test.tsx` sin editar).
- **`pnpm --filter @workspace/backend eval`:** **7 files / 150 tests passed**
  (paridad con S144).
- **`pnpm check`:** arquitectura **7/7**; typecheck **5/5** (0 errores, 2 hints
  preexistentes en archivos ajenos); lint **5/5**.
- **`git diff --check`:** limpio.
- **Formato JSON:** comparación semántica vs HEAD de los 25 JSON de `meta/` →
  **0 diffs semánticos**; `_journal.json` con newline final; ningún TS/TSX
  reformateado.
- **Tamaños:** `settings-panel.tsx` 416 líneas; `use-model-settings.ts` 154
  líneas.
- **`pnpm build`:** PASS (4/4 tareas; sin archivos versionados sucios;
  `release.json` sin cambios).
- **`pnpm audit --prod`:** PASS (`No known vulnerabilities found`).
- **`pnpm --filter @workspace/backend exec prettier --check "**/*.json"`:** PASS
  (27 JSON del backend).
- **Auditoría de release:** `docs/10-slices/S145-release.md` — **CERRADO —
  MERGED** (local, dry-run y CI PASS; squash merge `5b00383`).
- **Push y PR:** rama `chore/S145-nits` pusheada a origin; PR **#188** abierto
  (`https://github.com/TheFallen0000/roleplay-manager/pull/188`, título
  `chore(cleanup): close S144/S143 review nits`).
- **Dry-run de release en la rama:** run **`50523010426`** (`https://github.com/TheFallen0000/roleplay-manager/actions/runs/50523010426`)
  **success** con `publish=false` (publish skipped); los cinco targets
  `win-x64/linux-x64/linux-arm64/mac-arm64/mac-x64` pasaron y Quality gates +
  backend/frontend tests pasaron.
- **CI `Checks` del PR #188 (final):** run **`50523761697`**
  (`https://github.com/TheFallen0000/roleplay-manager/actions/runs/50523761697`)
  **success** (~1m58s) sobre el commit final pre-merge `9079541`: job `Checks`
  en verde (quality gates, audit de dependencias de producción, tests de backend,
  evals de backend, tests de frontend y build). Contexto previo: run inicial
  `50523017431` success (~2m5s) en `6dc5d35`.
- **Squash merge y cierre:** PR **#188** merged vía **squash merge** el
  2026-12-19T18:37:39Z en el commit **`5b00383`**
  (`5b003835005b9c088ecd2dd40d551b5f82c716a4`, título
  `chore(cleanup): close S144/S143 review nits (#188)`); rama `chore/S145-nits`
  borrada en local y remoto; `master` local limpio en `5b00383`. Sin
  bump/tag/release/publish; sin cambios de dependencias/migraciones/
  `EXPORT_SCHEMA_VERSION`/CHANGELOG.
- **Prueba manual:** ninguna sesión de navegador registrada.

## Review

- **Estado:** PASS
- **Informe:** `docs/10-slices/S145-review.md`
- **Bloqueantes resueltos:** ninguno (0 BLOCKER, 0 MAJOR, 0 MINOR). NITs: #1
  documentado en `## Decisiones` como desviación intencional del tipo de retorno
  de `buildUpdate`; #2 redacción aprobada en RFC, sin cambio; #3 preexistente y
  fuera de alcance, anotado en `## Deferred`.

## Deferred

- **NIT #3 (review) — preexistente, fuera de alcance.** El comentario de
  `context-policy.ts:300-302` describe `canonicalizeCompactionExplicit` como
  “legacy 80/true shape” mientras la JSDoc de `Conversation.create` dice
  correctamente `80/false` (el código devuelve `explicit: false`). Limpieza
  futura; no se toca en S145.
- **Drift preexistente de Prettier en TS/TSX del backend (~420 archivos).**
  Ejecutar `pnpm --filter @workspace/backend format` completo reescribiría esos
  archivos ajenos; fuera de alcance. En S145 solo se formatearon los 25 JSON de
  `meta/`. Nota para el PR: no ejecutar el format completo del backend.
- **NIT #2 (review) — redacción del comentario.** “every caller guards null
  first” es ligeramente imprecisa (el parámetro es `number`); se mantiene tal
  cual la redacción aprobada en el RFC, sin cambio.
- **Cierre completado.** Checks locales (`pnpm build`, `pnpm audit --prod`,
  `prettier --check "**/*.json"` y resto; ver `docs/10-slices/S145-release.md`),
  dry-run de release en la rama (run `50523010426`, cinco targets) y CI `Checks`
  final (run `50523761697` sobre `9079541`) completados en verde; PR #188 merged
  vía squash merge en `5b00383` y rama borrada. Slice cerrado; sin
  bump/tag/release/publish.

## Commits

1. `609cf2b` `test(backend): add S145 red and contract tests`
2. `8e6e763` `fix(backend): collapse coalesced reindex defer into a single run`
3. `310d03a` `refactor(backend): use default compaction constant for legacy 80`
4. `4c7617c` `docs(backend): document settings import and conversation canonical contracts`
5. `48a9601` `refactor(shared): make clampContextOverride non-finite mapping explicit`
6. `e03aa47` `chore(backend): format migration JSON in backend format script`
7. `705e759` `refactor(frontend): extract use-model-settings from settings panel`
8. `cd4d5bb` `docs(slice): add S145 docs, review and PR body`
9. `9079541` `docs(slice): record S145 dry-run and CI results`
10. `5b00383` `chore(cleanup): close S144/S143 review nits (#188)` (squash merge en `master`)
11. `d0f3612` `docs(slice): mark S145 complete after merge (#189)`

PR **#188** merged vía squash merge en `5b00383` (`master` limpio; rama
`chore/S145-nits` borrada). Este cierre documental se integró mediante el PR
**#189** (`https://github.com/TheFallen0000/roleplay-manager/pull/189`,
`docs/S145-closeout`; squash merge en `master` como `d0f3612`,
`docs(slice): mark S145 complete after merge (#189)`).
