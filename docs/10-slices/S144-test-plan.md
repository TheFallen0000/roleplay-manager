# S144 — Plan de tests (overrides por sección + umbral 80 explícito)

Matriz mínima: **un test por criterio de aceptación + negativos clave**. Un test por
caso de contrato, no suites exhaustivas. Fixtures deterministas (sin red). Los tests
de `shared/` viven en backend (`application/services/`), igual que
`context-policy.test.ts` hoy, porque `shared/` no tiene runner.

## 1. Shared puro — `context-policy.ts`

**Archivo:** `packages/backend/src/application/services/context-overrides.test.ts` (nuevo; importa `@workspace/shared/lib/context-policy`). No tocar `context-policy.test.ts` (es el baseline S138).

- `CONTEXT_OVERRIDE_LIMITS`: `memory {0,8192}`, `summaryOutput {0,4096}`, `summaryMemory {0,8192}`.
- `clampContextOverride`: por sección — `9999→max`, `-5→0`, `0→0` (desactiva), en-rango idéntico; `summaryOutput` 5000→4096.
- `resolveContextBudget({..., overrides})`:
  - override presente > política (valor exacto); `null` = política (idéntico a sin override).
  - `0` desactiva sección; plan `overrides.<sec>.applied === 0` y `clipped === false`.
  - clamp por ventana: override grande + ventana pequeña ⇒ `memory + summaryOutput + outputReserve ≤ window`, orden determinista (primero summaryOutput), `clipped: true` solo en recortadas.
  - `contextWindow: null` ⇒ override usado como valor fijo (clampado a [min,max]), `window: null`, sin error.
  - **Paridad exacta sin overrides**: `resolveContextBudget` con/sin `overrides: undefined` es `toEqual` al plan actual (incluye round para memory, floor para summaryOutput: ventana 5735 ⇒ memory 688, summaryOutput 573).
- `hasExplicitCompactionThreshold`: `(80,true)→true`, `(80,false)→false`, `(85,false)→false`, `(null,true)→false`.
- `canonicalizeCompactionExplicit`: `(85,false)→{threshold:80,explicit:false}`, `(85,true)→{85,true}`, `(80,true)→{80,true}`.
- `resolveEffectiveCompaction({..., compactionThresholdExplicit})`:
  - fast/deep + `80` explícito → `{80,60}` (target = `resolveCompactionTarget(80)`).
  - fast + `80` no explícito → `{70,50}`; deep → `{90,70}`; balanced → `{80,60}` (paridad).

## 2. Migración `0024` aditiva

**Archivo:** `packages/backend/src/infrastructure/database/migrations/migration-0024.test.ts` (espejo de `migration-0023.test.ts`, SQLite temporal + `runMigrations`).

- Registra `idx 24`, SQL `0024_*.sql` + `meta/0024_snapshot.json`.
- `PRAGMA table_info`: `memory_override`/`summary_output_override`/`summary_memory_override` nullable; `compaction_threshold_explicit` `notnull:1` `dflt_value: 0`.
- Backfill: seed filas con `compaction_threshold=80` ⇒ flag `0`; `=85` ⇒ flag `1`; overrides `NULL`.
- No rebuild: la columna `compaction_threshold` y los índices existentes siguen presentes.

## 3. Persistencia / DTO / use case / ruta

- **Entidad** (`conversation.entity.test.ts`): `create` normaliza overrides (`?? null`, clamp) y flag (`?? false`); **canonicalización** `explicit=false ⇒ threshold=80`, `explicit=true` conserva valor clampado (incluido 80).
- **Use case** (`update-conversation-settings.use-case.test.ts`): persiste y devuelve los 4 campos; canonicaliza al guardar. Semántica PATCH del par umbral/flag:
  - solo `compactionThreshold` (cliente legacy): `85 ⇒ explicit=true`, `80 ⇒ explicit=false` (canonical 80);
  - solo `compactionThresholdExplicit`: `true` conserva umbral actual, `false ⇒ threshold=80`;
  - ambos: manda el flag; **reset** = `explicit:false` ⇒ par `{80,false}`.
- **Ruta** (`conversation-settings.routes.test.ts`): Zod acepta los 4 campos; **400** con `memoryOverride:8193`, `summaryOutputOverride:4097`, `summaryMemoryOverride:8193`, valores no enteros; `null` aceptado (reset), ausente = no cambio.
- **DTO aditivos** (typecheck): `ConversationDetail` y `ConversationSettingsUpdate` ganan los 4 campos; sin secretos (números/booleanos). No filtra a otras conversaciones (assert por `id` en repo mock).

## 4. Servicios / consumidores

- `context-compaction.service.test.ts`: `80` explícito gana en fast/deep (`needsCompaction` usa umbral 80); `summaryOutputOverride` alimenta `summaryBudget`; paridad sin overrides (plan actual).
- `context-compiler.service.test.ts`: `manifest.budget.overrides` (requested/applied/clipped) y `manifest.compaction.explicit` poblados.
- `memory-retrieval.service.test.ts`: `resolveMemoryBudget` usa `memoryOverride` (presente), `null` ⇒ política.
- `generate-summary.use-case.test.ts`: `summaryOutputOverride`/`summaryMemoryOverride` respetados; el plan es la única fuente (no re-derivar).
- `get-prompt-context.parity.test.ts`: sin overrides el manifiesto es bit-igual al baseline S138.

## 5. Export / import / branch / plantilla

- `export-character.use-case.test.ts`: round-trip conserva los 4 campos; **export nuevo emite** `compactionThresholdExplicit`; `EXPORT_SCHEMA_VERSION === 1`.
- `import-character.use-case.test.ts`: export v1 sin flag ⇒ `explicit = (threshold != 80)`, overrides `null`; canonicaliza (`80/false`, `85/true`).
- `branch-conversation.use-case.test.ts`: la rama copia los 4 campos del origen.
- `apply-settings-template.use-case.test.ts`: `toSettingsUpdate` mapea/normaliza los 4; flag ausente derivado del valor; override inválido clampado **sin abortar** el apply.

## 6. Frontend

- `context-overrides-card.test.tsx` (nuevo): toggle "usar política"/manual, reset por campo, labels asociados (`getByLabelText`), `aria-live="polite"` en warning, `aria-describedby` ante fuera de rango, aviso de recorte/ventana desconocida; **no recalcula** (renderiza props efectivas).
- `use-historia-settings.test.ts` (nuevo): diff/reset/envía solo campos cambiados; manda `null` al resetear override y `false` al resetear flag.
- `settings-panel.test.tsx`: integra la card nueva + `CompactionSettingsCard` con modo política/manual.
- `context-manifest-view.test.tsx`: el desglose distingue cap "política" vs "manual" y si se recortó.
- i18n en/es: cubierto por typecheck (diccionarios tipados); smoke que renderiza `en` y `es` sin fallar.

## Comandos exactos

```sh
pnpm --filter @workspace/backend exec vitest run src/application/services/context-overrides.test.ts
pnpm --filter @workspace/backend exec vitest run src/infrastructure/database/migrations/migration-0024.test.ts
pnpm --filter @workspace/backend exec vitest run src/application/use-cases/conversation/update-conversation-settings.use-case.test.ts src/infrastructure/adapters/primary/routes/conversation-settings.routes.test.ts
pnpm --filter @workspace/backend test                     # suite completa backend
pnpm --filter @workspace/backend eval                      # evals
pnpm --filter @workspace/frontend exec vitest run src/components/conversation/context-overrides-card.test.tsx
pnpm --filter @workspace/frontend exec vitest run          # suite frontend
pnpm check && pnpm build && pnpm audit --prod
```

## Eval

**Archivo:** `packages/backend/evals/context-overrides.eval.test.ts` (nuevo) + ampliar
`evals/fixtures/context-policy.ts` (factory `makePolicyConversation` gana `overrides`/`compactionThresholdExplicit`).
**Reutiliza:** `contextPolicyFixtures`/`memoryRetrievalFixtures` (paridad y recall S136/S137),
`makeMemories`/`makeMessage`. **Crea:** fixtures de overrides (ventana 4k/8k/32k/`null`, 0–60 memorias,
override en-rango/desbordante/`0`, `80` explícito en fast/deep).

Escenarios (umbral entre paréntesis):
1. Paridad sin overrides → plan/manifiesto/selección bit-igual a S138 (0 diffs).
2. Overrides aplicados exactos, `clipped:false` (valor == override).
3. Recorte ventana pequeña → `clipped:true`, `memory + summaryOutput + outputReserve ≤ window` (nunca overflow).
4. Ventana `null` → overrides usados como valor fijo, sin error.
5. Precedencia/reset: override > política; `null` ⇒ mismo plan que sin override.
6. `80` explícito en fast/deep → umbral 80, target 60; no explícito → 70/90.
7. Round-trip export/import/branch/plantilla sin pérdida; export antiguo `80`⇒política, `85`⇒explícito.
8. Reset ⇒ par canónico `80/false`; re-leído con regla S138 se interpreta "usar política".
Métricas: recall ≥ 0.8 / irrelevantes ≤ 0.2 (S136/S137, sin overrides), determinismo (2 ejecuciones iguales).

## Riesgos / ambigüedades (no adivinar)

- **Redondeo de `clampContextOverride`** para no-enteros: el RFC dice "integer clamp" sin precisar `round` vs `floor`. Confirmar con el implementador/reviewer antes de fijar la aserción (propuesta: `Math.round`, como `clampCompactionThreshold`). No escribir el test sin resolverlo.
- **Zod `.nullable().optional()`**: distinguir `null` (reset) de campo ausente (no cambio) en el mock de `updateSettings`; no confundir con `undefined`.
- **Solo `compactionThresholdExplicit:true`** sobre una conversación con `threshold=80` ya guardado ⇒ debe quedar `{80,true}` (explícito), no re-derivarse.
- **Paridad**: el baseline debe escribirse en constantes (como `baselineMemoryBudget` del eval actual), nunca llamar a la función bajo test.
- **Flaky/jsdom**: las aserciones de UI usan `getByRole`/`userEvent` (sin timers ni `waitFor` innecesario); `aria-live` se afirma vía `role="status"`. Evitar animaciones.
- **Migración**: usa SQLite temporal real (determinista); no asumir orden de columnas.

## Intencionalmente NO testado

- RAG/reranking, tokenizer real por proveedor (S139), embeddings/reindexado (S143), ranking S136/S137: fuera de alcance, sin cambios.
- Catálogo/modelos, selección automática de modelo, release/version bump.
- Suite exhaustiva de todas las combinaciones política×ventana×override (la paridad + clamp + ventana null ya fijan el contrato).
