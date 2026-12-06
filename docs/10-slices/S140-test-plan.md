# S140 — Test plan (hardening tokenizer, resumen y calibración)

**Estado:** En progreso
**Rama:** `chore/S140-hardening` · **Base:** `master`
**Contrato de referencia:** `S140-progress.md` (RFC aprobado + «Decisiones confirmadas por el usuario (2026-12-06)») · formato de `S139-test-plan.md`

> Contratos cerrados (no reabrir): `CleanStreamOutput.content?`; ratios S138 **no** cambian; `TokenCalibrationPort`
> con `getLastUsage`/`recordUsage` requeridos (el puerto sigue opcional en los use cases); `chatEngine` requerido
> en send/continue/regenerate (borra el fallback de S129); `splitIntoChunks` exp+binaria con **0 diffs** y regla de
> mensaje único; 404 de OpenAI-compatible cachea `false` **solo tras reintento exitoso**; `ContextTokenEstimate.toolTokens`
> requerido (legacy emite `0`); `GenerateSummaryDeps`; `rawEstimatedInputTokens` sale de `ContextManifestDTO` y vive en
> `CompiledContext`/`PreparedChatContext`. No hay cambio de cifras ni de selección de producción.

## Matriz (un test por criterio + negativos)

| ID | Criterio | Archivo | Test | Red porque (hoy) | Tipo |
|----|----------|---------|------|------------------|------|
| S140-M2 | `content?: string`, sin cast | `src/lib/memory-proposal-extractor.test.ts` | **type test:** `const usageOnly: CleanStreamOutput = { usage: { promptTokens: 1, completionTokens: 1 } }` (compila solo con `content?`); runtime: extender `S139-WRAP-1` → stream con **solo** chunk `usage` da `toStrictEqual([{usage}])` (sin key `content`) | la asignación positiva es error hoy (falta `content`); el pin runtime ya pasa hoy | typecheck + pin |
| S140-M3 | sin `sr-only`; aria-label | `frontend/.../context-usage-badge.test.tsx` (editar `S139-UI-2`) | `getByLabelText(/^Estimated context/)` **y** `queryByText(/exact value depends on the model tokenizer/i)` → `toBeNull()` | el `queryByText` hoy encuentra el `sr-only` (`:116-118`) → `toBeNull()` falla | runtime |
| S140-M5 | nombre/comentario cl100k | `gpt-tokenizer-counter.test.ts:85` | renombrar a «gpt-3.5-turbo uses `countChatCompletionTokens` and stays deterministic» + comentario | solo rename; **sin red** (no inventar aserción) | rename |
| S140-M6 | golden `o200k_harmony` | `gpt-tokenizer-counter.test.ts` (añadir) | `S140-HARMONY-1`: `bound("gpt-oss-20b").info.family === "o200k_harmony"`; `countText` 2/6/7/7/9/8/9/2/2/5; `countPrompt` chat=31, tool=292 | test nuevo; verde si harmony ya cuenta 31/292, rojo si diverge (ver Riesgos) | runtime (pin golden) |
| S140-N1 | métodos de calibración requeridos | `token-usage-calibration-cache.test.ts` + `gpt-tokenizer-counter.test.ts` + `test-utils/tokenizer.ts` | `@ts-expect-error` sobre `const bad: TokenCalibrationPort = { getRatio, record }` (sin `getLastUsage`/`recordUsage`); fakes añaden ambos | «Unused '@ts-expect-error' directive» (métodos hoy opcionales) | typecheck |
| S140-N2 | `chatEngine` requerido | `send/continue/regenerate-reply.use-case.test.ts` | `@ts-expect-error` sobre `new SendMessageUseCase(…17 args)` (omite `chatEngine`, 18.º); en continue/regenerate sobre `…16 args` (omite `chatEngine`, 17.º); tests que streamean construyen un `ChatEngine` real (helper), early-return un stub | arity/typecheck: el `@ts-expect-error` queda sin uso hoy (el param es opcional) → «Unused directive»; tras requerirlo, la omisión es error y la directiva se satisface | typecheck |
| S140-N3-EQ | equivalencia 0 diffs | `generate-summary.use-case.test.ts` | `splitIntoChunks(...) toEqual localGreedy(...)` (copia local del greedy `:460-501`) × {contador exacto, legacy} × {budget 512/2064/4000} × corpus (corto, ~2k latin, CJK, emoji, código) + mensaje único sobredimensionado (chunk de 1, incluido igual) | import red: `splitIntoChunks` no exportado (se importa **solo tras exportarlo el implementer**, ver helper) | runtime |
| S140-N3-PERF | O(n log n) de trabajo acumulado | `generate-summary.use-case.test.ts` | 200 mensajes, presupuesto alto (todo cabe en prefijos crecientes) + contador **instrumentado**; `sum(prefijo.length)` de todas las llamadas a `countPrompt` < `4*n*ceil(log2 n)` (unidades de mensaje) | greedy hoy: `countPrompt` 1×/mensaje pero sobre prefijos de long 1..n → `sum ≈ n²/2 ≈ 20k`; el exp+binaria lo deja en O(n log n) → supera el bound | runtime |
| S140-N4-A | 404 en ambos → flag `true` | `openai-compatible.adapter.test.ts` | client 404 en intento 1 (con `stream_options`) y en reintento (sin él): `rejects PROVIDER_CONNECTION_FAILED`; **2.ª** `generateStreaming` vuelve a enviar `stream_options` | hoy el `catch` (`:335`) cachea `false`; la 2.ª llamada **omite** `stream_options` → falla | runtime |
| S140-N4-B | 404 solo en el 1.º → flag `false` | `openai-compatible.adapter.test.ts` | 404 en intento 1, éxito en reintento: flag `false`; siguiente llamada **sin** `stream_options` | verde hoy (no-regresión; pin de «solo tras éxito») | runtime (pin) |
| S140-N7 | `toolTokens` requerido, legacy `0` | `packages/shared/src/lib/token-estimate.ts` (type test en backend o un `.test.ts` que importa el tipo shared) + `context-compiler.service.test.ts` | `estimateContextTokens({...}).toolTokens === 0`; `@ts-expect-error` sobre `const e: ContextTokenEstimate = {…sin toolTokens}`; `get-prompt-context` sin contador usa `manifest.toolTokens` | `.toolTokens` hoy `undefined` (no `0`); «Unused '@ts-expect-error' directive» (campo hoy opcional) | typecheck (shared + backend) + runtime |
| S140-N8 | `GenerateSummaryDeps` | `generate-summary.use-case.test.ts` + `context-policy.eval.test.ts` + `app-container` | `new GenerateSummaryUseCase(…, { playerCharacterRepository?, retrieval?, tokenCounter? })`; `@ts-expect-error` sobre el 13.º arg posicional | import red (`GenerateSummaryDeps` no existe); arity posicional roto | typecheck |
| S140-N9 | raw fuera del DTO | `chat-engine.service.test.ts` + `send/continue/regenerate.use-case.test.ts` + `chat-engine-usage-harness.ts` | **type test:** `@ts-expect-error` sobre `manifest.rawEstimatedInputTokens` (acceso válido hoy → directiva sin uso; tras la retirada, el acceso es error → verde). **runtime (independiente):** `prepareContext` devuelve `rawEstimatedInputTokens`; `manifest` **sin** `rawEstimatedInputTokens`; use cases graban `prepared.rawEstimatedInputTokens ?? manifest.estimatedInputTokens` (S139-CAL-2 sigue = raw, no √R) | typecheck: «Unused '@ts-expect-error' directive»; runtime: `prepared.rawEstimatedInputTokens` hoy `undefined` y `manifest` lo tiene | typecheck + runtime |
| S140-CAL | eval políticas tokenizer real | `evals/context-policy-tokenizer.eval.test.ts` (nuevo) | fixtures 8k S138 + `countText` real o200k inyectado en `selectMemoriesForPrompt`: fast 10 < balanced 21 < deep 32; tokens 459/932/1405 ≤ 480/960/1440; orden estable (prefijos); ratios intactos | **pin, no red:** hoy el archivo no existe (la suite no lo encuentra); una vez escrito debe quedar **verde de inmediato** (producción ya da 10/21/32). No fabricar un fallo | eval (pin) |

## Fixtures / helpers (no duplicar)

- **Reutilizar:** `createFakeBoundTokenCounter`/`createFakeTokenCounter`/`createLegacyBoundTokenCounter`/
  `FakeTokenCalibrationPort` (`test-utils/tokenizer.ts`); `buildUsageChatEngine` (`test-utils/chat-engine-usage-harness.ts`);
  `createMock`/`vi.mock("openai")` (`openai-compatible.adapter.test.ts`); `buildMessageRepo(count, contentLength)` +
  `capturedContexts` (`generate-summary.use-case.test.ts`); `contextPolicyFixtures`/`makeMemories` (`evals/fixtures/context-policy.ts`);
  `referenceChat` + `buildProposeMemoryChangesTool()` (`gpt-tokenizer-counter.test.ts`).
- **Actualizar `FakeTokenCalibrationPort`:** añadir `recordUsage(conversationId, usage)` (hoy falta; N1 lo exige).
- **Nuevo `instrumentedBoundCounter(base)`:** envuelve un `BoundTokenCounter`; en cada `countPrompt` acumula el
  **trabajo** (`messages.length` del prefijo, o `sum(countText)` si se prefiere unidades de token) y delega; para
  N3-PERF (sin wall-clock, mide suma de trabajo acumulado, **no** nº de llamadas).
- **Nuevo `makeStubChatEngine()`** (early-return) y **`buildRealChatEngine(deps)`** (streaming: generalizar
  `buildUsageChatEngine` sin `usage` fijo) para N2.
- **N3:** `splitIntoChunks` es módulo-privado hoy; el implementer lo exporta (o añade un re-export de test) con el
  comentario «exported for tests» para que el test lo importe. La **copia local del greedy** vive en el test (no
  importa el helper de producción). Alternativa si se rechaza el export: comparar vía `capturedContexts` de
  `GenerateSummaryUseCase.execute`, pero se prefiere el export (determinista y sin ruido de provider).
- **M6:** golden `gpt-oss-20b` hardcodeado (corpus/chat/tool de S139): 2/6/7/7/9/8/9/2/2/5 · 31 · 292.

## Red commands

```sh
# tipo (N1/N2/N7/N8/N9 + M2)
pnpm --filter @workspace/backend typecheck   # «Unused '@ts-expect-error'» (N1/N2/N7/N9); «GenerateSummaryDeps not found» (N8);
                                             # arity constructor send/continue/regenerate (N2); legacy emitter missing toolTokens (N7);
                                             # M2: assignment de {usage} sin content es error hoy (content requerido)
pnpm --filter @workspace/shared typecheck    # N7 (ContextTokenEstimate.toolTokens en shared) + N9 (retirada de rawEstimatedInputTokens del DTO)
pnpm --filter @workspace/frontend typecheck  # N9 (DTO público)

# runtime
pnpm --filter @workspace/frontend exec vitest run context-usage-badge   # M3: queryByText encuentra el sr-only -> toBeNull() falla
pnpm --filter @workspace/backend exec vitest run generate-summary       # N3-EQ: import red (splitIntoChunks no exportado); N3-PERF: sum(prefijos) greedy ~20k > bound
pnpm --filter @workspace/backend exec vitest run openai-compatible      # N4-A: 2.ª llamada omite stream_options -> falla
pnpm --filter @workspace/backend exec vitest run context-compiler       # N7: toolTokens undefined, esperado 0
pnpm --filter @workspace/backend exec vitest run chat-engine            # N9: prepared.rawEstimatedInputTokens undefined / manifest lo tiene
pnpm --filter @workspace/backend eval                                   # S140-CAL: archivo ausente (no lo encuentra); al escribirlo, verde de inmediato (pin)
```

## Green commands (tras implementación)

```sh
pnpm --filter @workspace/backend test
pnpm --filter @workspace/frontend exec vitest run
pnpm --filter @workspace/backend eval          # S140-CAL + no-regresión S138/S139 (122/122)
pnpm --filter @workspace/backend typecheck
pnpm --filter @workspace/shared typecheck
pnpm --filter @workspace/frontend typecheck
pnpm check:arch && pnpm check && pnpm build
```

## No se prueba (intencionalmente)

- **Red real / Ollama real / wall-clock:** todo offline; el perf de N3 mide **trabajo acumulado** (`sum` de longitudes
  de prefijo o unidades `countText`), no ms ni nº de llamadas a `countPrompt`.
- **M5** es un rename sin comportamiento: no añadir aserción que lo haga «rojo» artificialmente.
- **Ratios fast/balanced/deep:** no se recalibran; el eval S140-CAL solo fija la evidencia (pin).
- **Calibración persistida / tokenizers open-weight / RAG / coste:** fuera de alcance.
- **UI via Playwright:** M3 se cubre con test de componente (jsdom).

## Riesgos / ambigüedades (el autor NO debe adivinar)

1. **M2 no tiene delta runtime real** (el cast no añade `content` en runtime). Su evidencia roja es **typecheck** (la
   asignación positiva `{ usage }` sin `content` es error hoy y compila tras `content?`); el pin runtime
   (`toStrictEqual` sin key `content`) ya pasa hoy. No fabricar un fallo runtime inexistente.
2. **M6 / S140-CAL son pins, no rojos.** Si el autor los escribe y quedan verdes desde el día 1, es correcto: son
   evidencia de no-regresión. Verificar los golden 31/292 de `gpt-oss-20b` **una vez** contra `gpt-tokenizer@4.1.2`;
   si `gpt-oss-20b` no exporta `countChatCompletionTokens`, el contador cae a `encodeChat`+tools y puede divergir de 292 →
   registrar el valor real y decidir, **no regenerar el golden desde el counter**. El eval S140-CAL debe quedar verde de
   inmediato (producción ya da 10/21/32); no convertirlo en un fallo fabricado.
3. **N3:** la copia local del greedy es la referencia; si el autor la «mejora» (dedupe, otro coste), el test deja de
   comparar contra hoy. Mantener `cost = (counter ? countText : estimateTextTokens) + 2` y la regla
   `current.length === 0` (mensaje único incluido aunque exceda). El perf mide trabajo acumulado sobre los **prefijos**
   (no nº de llamadas): el greedy hace `countPrompt` 1×/mensaje sobre prefijos de long 1..n → `sum ≈ n²/2`, que es lo
   que el bound debe capturar.
4. **N2:** los tests de streaming (send/continue/regenerate) hoy dependen del fallback que se borra; deben recibir un
   `ChatEngine` **real** (no stub) o se rompen en runtime. El early-return sí puede usar stub. **Arity exacto:** send =
   17 requeridos + `chatEngine` (18.º) + `tokenCalibration?` (19.º); continue/regenerate = 16 requeridos + `chatEngine`
   (17.º) + `tokenCalibration?` (18.º). El `@ts-expect-error` omite **solo** `chatEngine` (no `tokenCalibration`).
5. **N4:** observar el flag a través de las llamadas capturadas por `createMock` (presencia de `stream_options`), no
   mediante un getter; la 2.ª `generateStreaming` revela el estado cacheado.
6. **N9:** el red-before es **typecheck** (`@ts-expect-error` sobre `manifest.rawEstimatedInputTokens`, hoy acceso válido →
   directiva sin uso). El chequeo **runtime** es independiente: mantener `S139-CAL-3`/`S139-CAL-2` verdes (el denominador
   raw sigue convergiendo a R, no √R); actualizar `chat-engine-usage-harness.ts` para emitir `rawEstimatedInputTokens` en
   `PreparedChatContext` y `estimatedInputTokens` calibrado en el manifiesto, con ambos valores **distintos** para que el
   aserto distinga el campo leído.
7. **Determinismo:** sin `Date.now()`/sleeps en asertos; `recordUsage` usa el reloj inyectado de `FakeTokenCalibrationPort`.
