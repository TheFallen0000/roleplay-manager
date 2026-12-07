# S141 — Review

**Estado:** PASS
**Revisor:** slice-reviewer
**Fecha:** 2026-12-06

## Hallazgos

### Veredicto

**PASS.** No blockers and no majors. The refactor is mechanical and faithful to the approved RFC (D1-B, D2-A, D3-A, D4-A).

### Verificado

- **D1/D4 — typed, independent deps objects.** All three use cases now declare and `export` their own interface with no shared base, and each constructor is `constructor(private readonly deps: XDeps) {}`:
  - `send-message.use-case.ts:68-75` `SendMessageDeps` (7 keys) → reads confirmed at `:83,90,97,104,118,125,135,148,150,161,175,177,178,193,197,206`.
  - `continue-conversation.use-case.ts:56-62` `ContinueConversationDeps` (5 keys) → reads at `:70,77,84,91,109,119,132,134,145,159,161,173`.
  - `regenerate-reply.use-case.ts:55-60` `RegenerateReplyDeps` (4 keys) → reads at `:68,75,90,100,113,115,126,130,132,144`.
  - Declared deps match the real reads exactly; no dead dep remains; no positional parameters survive; all `this.` references are `this.deps.*` (grep confirmed, no stray `this.<dep>`); the 12/13/14 dead imports were removed (grep for the removed identifiers returns zero matches in the use-case files).
- **D2 — `tokenCalibration` optional.** `tokenCalibration?` in all three interfaces; the guard `if (reply.usage && this.deps.tokenCalibration)` preserved in all three (`send:148`, `continue:132`, `regenerate:113`); container still injects it (`app-container.ts:633,640,648`); `TokenCalibrationPort` and S140 N1 required *methods* untouched (token ports not in the diff).
- **D3 — probe fix.** `generate-summary.use-case.ts:536-538` now uses `const exhausted = good + step > remaining; let low = good; let high = exhausted ? remaining : good + step - 1`. Traced against the old `bad = Math.min(remaining, good + step) + 1; high = bad - 1`:
  - Exhausted branch (`good + step > remaining`): old `high = min(remaining, …) = remaining`, new `high = remaining` — identical.
  - Failed-probe branch (`good + step ≤ remaining`, loop exited on `fits == false`): old `high = good + step` (re-probes the known-failing endpoint), new `high = good + step - 1` (excludes it). By the documented monotonicity, the maximal fitting prefix is `≤ good + step - 1`, so the final `low` is identical; only the redundant `countPrompt` call is dropped.
  - Single-message rule (`remaining === 1 || !fits(start, start+1)`), additive check (`cumulative` diff), exact `countPrompt` check, and `low = good` start are all unchanged (`:500-512,519-523`).
  - `S141-N3-PROBE` trace: fixture produces `lengths = [1,2]` after the fix (old code `[1,2,2]`), chunk result `[[m0],[m1]]` — asserted exactly, matches the red/green evidence in the test plan and is not over-coupled beyond the documented minimal count.
- **Container.** `app-container.ts:626-649` — the three sites pass the right keys; `send`/`continue` keep `messageHistoryRepository: messageRepository`; `regenerate` omits it. No reordering or lost dep; the container remains the sole production wiring point (routes import only `import type`).
- **Tests.** Helpers build via the deps objects (`build*UseCaseWithEngine` keep their positional *engine-wiring* signature for `buildRealChatEngine`, as the RFC requires, and only the use-case object changed). T1 (`satisfies XDeps` + `new XUseCase(deps)`), T2 (`@ts-expect-error` on the object missing `chatEngine`), T3 (`tokenCalibration` omitted from the `satisfies` literal), T4 (`@ts-expect-error` on excess property `characterRepository`) are present in all three test files. S140 positional probes and the `*BaseArgs` type aliases are removed. No `it(...)` behavior assertion was deleted or weakened; `S139-CAL-2` and `S140-N3-EQ`/`S140-N3-PERF` remain untouched.
- **Scope/architecture.** No changes to `context-policy.ts` (S138), tokenizer contracts (S139), RAG/embeddings, frontend, `package.json`/`pnpm-lock.yaml`, version, or CHANGELOG. Hexagonal purity preserved — the new deps interfaces reference only `domain/` ports plus `ChatEngine`/`DecayConversationMemoryUseCase` (application), no `infrastructure/` imports.
- **Commit hygiene.** All six commits are conventional; the diff touches only the 11 expected files (2 docs + 3 use cases + 3 test files + `generate-summary` pair + `app-container.ts`); branch is `chore/S141-constructor-cleanup` on top of `9a62e01` (master), no master rewrite.
- **Test-count consistency.** Only one new runtime test (`S141-N3-PROBE`); the T1–T4 contract helpers are type-only (never invoked, referenced via `void fn`), so 1336 → 1337 is consistent.

### Minor

- *(none)*

### Nits

1. **Test-plan risk-5 slightly understates the D3 fix** (`docs/10-slices/S141-test-plan.md:119-123`). It claims the fix is "no-op en nº de llamadas" for `step ≥ 2`. That is true for the *first* binary `mid` (still `good + ceil(step/2)`), but when the maximal fitting prefix is exactly `good + step - 1`, the old code also performed one redundant terminal probe of `good + step` before terminating, which the new code now avoids. Correctness is unaffected (S140-N3-EQ 0-diffs covers it), so this is a documentation nuance only — the fix is strictly at-least-as-good as described.
2. **`assert*DepsContract` helpers are type-only by design** (`send-message.use-case.test.ts:1555-1573`, `continue-conversation.use-case.test.ts:548-565`, `regenerate-reply.use-case.test.ts:555-572`). They are referenced via `void fn` and never executed, so T1/T3/T4 are compile-time-only. This is intentional and consistent with the existing `void sendMessageUseCaseWithoutChatEngine` pattern, but it means a future drift where a dep is declared yet no longer *read* would only be caught by `check:arch`/review, not by these probes. Informational; no action required.
