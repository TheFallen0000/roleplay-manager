# S144 — Review

**Estado:** PASS WITH NOTES
**Revisor:** slice-reviewer
**Fecha:** 2026-12-19

## Hallazgos

No encontré **BLOCKER** ni **MAJOR**. La implementación cumple el contrato del RFC (overrides absolutos, precedencia/reset/0, clamp determinista `summaryOutput`→`memory` con `memory + summaryOutput + outputReserve ≤ window`, ventana `null`, `summaryMemory` fuera de la suma, paridad bit-igual sin overrides, `canonicalizeCompactionExplicit` con `explicit=false ⇒ 80`, PATCH legacy/flag/ambos/reset, export/import antiguo y nuevo, `EXPORT_SCHEMA_VERSION=1`, DTOs aditivos sin secretos). La migración es realmente aditiva (3 `ADD COLUMN` + 1 `ADD COLUMN` con backfill `!= 80 → 1`), el snapshot/journal son coherentes con el schema Drizzle, y la arquitectura hexagonal/shared se respeta (toda la aritmética vive en `shared/lib/context-policy.ts`; los servicios solo pasan `overrides`/flag y consumen el plan, sin re-derivar). Los tests y evals prueban el contrato de verdad (baselines en constantes, no tautológicos; los cambios en tests existentes *endurecen* la paridad, no la relajan — p. ej. `get-prompt-context.parity.test.ts` añade `toEqual` completo del `manifest.budget`/`compaction`).

### MINOR

1. **Entidad `Conversation.create` descarta un umbral no-80 cuando el flag no se pasa** — `conversation.entity.ts:85-90`. `canonicalizeCompactionExplicit(clamp(compactionThreshold ?? 80), compactionThresholdExplicit ?? false)` convierte `create({ compactionThreshold: 85 })` (sin flag) en `{80,false}`, perdiendo el 85. Es el invariante canónico intencional y es seguro en producción (todos los caminos — `toConversation`, `import`, `branch`, `apply-template` — pasan el flag), pero es un *footgun* que silencia el valor y forzó actualizar tests existentes (`context-compaction.service.test.ts`, `branch-conversation.use-case.test.ts`, fixture `context-assembly.eval.test.ts`). Conviene documentarlo en el doc como contrato de la entidad para que un futuro llamador no lo pise.

2. **El export incluye `definition` al exportar solo conversaciones** — `export-character.use-case.ts:78-81` (`if (selected.has("definition") || selected.has("conversations"))`). Cambio de comportamiento fuera del alcance estricto del RFC (que solo habla de los 4 campos). Es aditivo y probablemente correcto (una exportación de conversaciones sin definición no es re-importable), pero no está descrito en el RFC ni en "Decisiones"; documentar.

### NIT

3. **`import-character.use-case.ts:377-382` usa el literal `80`** en `rawCompactionThreshold !== 80` y `settings.compactionThreshold ?? 80`, en lugar de `DEFAULT_COMPACTION_THRESHOLD`, a diferencia del resto del código (apply-template sí lo usa). Consistencia cosmética; sin efecto funcional.

4. **`character.routes.ts:152-155` `ExportSettingsSchema` no valida rango/entero de los overrides** (`z.number().nullable().optional()`, sin `.int()`/`.min()`/`.max()`), a diferencia del PATCH en `conversation.routes.ts`. Es permisivo a propósito (el import clama vía entidad sin abortar), pero la asimetría merece un comentario de por qué el import no rechaza 400 como el PATCH.

5. **`clampContextOverride` mapea `NaN` → `min` (0)** — `context-policy.ts:100-102`. `NaN` cae en `!Number.isFinite` y, al no ser `+Infinity`, devuelve `min` (0 = "desactivar sección"). Inalcanzable en la práctica (Zod `.int()` + guards `!== null`), pero sorprendente; un `NaN` defensivo se convertiría en "sin memoria" silenciosamente.

6. **`settings-panel.tsx:125` recalcula el presupuesto de política en la UI** (`resolveContextBudget(...)` + `getContextPolicy(...)`). No viola la "única fuente de verdad" (usa la función compartida, no aritmética duplicada) y es coherente con el RFC §5 ("el valor por defecto se calcula del `contextPolicy` actual"), por lo que no es defecto; lo anoto porque la letra del criterio "la UI no recalcula presupuesto" queda matizada. Además el archivo queda en **496/500 líneas**, rozando el límite (`pnpm check:arch`), justo lo que el RFC quería evitar al crear el card aparte.

7. **`meta/_journal.json` pierde el salto de línea final** — cosmético (generado por `drizzle-kit generate`).

### Verificado (sin hallazgos)

- **Contrato del RFC**: overrides en tokens absolutos; precedencia `override > política > default`; `0` desactiva; reset a `null`; rangos `0–8192/0–4096/0–8192` compartidos y respetados en shared/use case/Zod; suma con orden determinista (primero `summaryOutput` contra `window − outputReserve − memoryRaw`, luego `memory` contra `window − outputReserve`) que nunca desborda; ventana `null` usa valor fijo clampado; `summaryMemory` fuera de la suma; paridad sin overrides bit-igual (incluida ventana neta 5735 → 688/573/688); `resolveEffectiveCompaction` con 80 explícito → `{80,60}` y sin flag → 70/90; `EXPORT_SCHEMA_VERSION` sigue en 1.
- **Migración 0024**: aditiva, sin rebuild/DROP; backfill correcto; snapshot/journal coherentes con `conversations.schema.ts`; test de migración espejo de 0023 y `migration-0020.test.ts` actualizado a 0025.
- **Arquitectura**: shared puro; hexagonal sin infra en application/domain (salvo la excepción documentada); servicios consumen el plan sin re-derivar; contratos S136/S137/S139/S143 no tocados.
- **UI/i18n/a11y**: card con toggle/reset por campo, `aria-invalid`/`aria-describedby`, `aria-live="polite"` + `role="status"` para warnings, `tabular-nums`, labels asociados; en/es neutro (tuteo), diccionarios tipados; aislamiento de feature respetado.
- **Tests/eval**: cubren cada criterio de aceptación con aserciones concretas (no tautológicas); paridad con baseline en constantes; round-trip export/import/branch/plantilla; reset canónico `80/false` releído con regla S138; recall/irrelevantes S136/S137 intactos; los tests existentes modificados no relajan paridad/seguridad.
- **Regresión**: conversaciones existentes (backfill), exports antiguos (derivación de flag), clientes legacy del PATCH (`85→explícito`, `80→política`), canonicalización en entidad/use case/import/plantilla; sin N+1 nuevo (las columnas viajan en la fila `conversations`, sin queries extra).
