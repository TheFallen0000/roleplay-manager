# S140 — PR body

**Título sugerido:** `feat(context): harden tokenizer, summary and calibration contracts`

## Summary

Hardening slice that closes the non-blocking notes left by the S139 review
(M2–M6, N1–N9) without adding features or changing production numbers. It
tightens the context/tokenizer contracts so they stop lying (optional `content`,
optional `toolTokens`, optional calibration methods, fragile summary
constructor), replaces the quadratic summary chunking with an equivalent
sub-quadratic search, fixes the OpenAI-compatible 404 capability cache, removes a
test-only DOM node, drops an internal calibration field from the public context
manifest, and pins the S138 policy ratios with a tokenizer-backed eval.

Chunk boundaries, token budgets, memory selection and the `fast`/`balanced`/
`deep` ratios are unchanged.

Contract: `docs/10-slices/S140-progress.md`. Test plan:
`docs/10-slices/S140-test-plan.md`. Review: `docs/10-slices/S140-review.md`.

## What changed

### Types and contracts

- **M2**: `CleanStreamOutput.content` is now optional and the
  `as unknown as CleanStreamOutput` cast on the usage-only chunk is gone; the
  consumer keeps its `content !== undefined` guard.
- **N7**: `ContextTokenEstimate.toolTokens` is required and the legacy
  `estimateContextTokens` emits `0`; `get-prompt-context` preserves the manifest
  fallback (`counter ? tokenEstimate.toolTokens : manifest?.toolTokens`).
- **N1**: `TokenCalibrationPort.getLastUsage`/`recordUsage` are required, so a
  partial implementation no longer loses them silently; the port itself remains
  optional in the use cases.
- **N8**: the optional tail of `GenerateSummaryUseCase` is grouped as
  `GenerateSummaryDeps` (`playerCharacterRepository?`, `retrieval?`,
  `tokenCounter?`), removing the fragile 13th positional argument.

### Backend

- **N2**: `chatEngine` is required in send/continue/regenerate and the duplicated
  `ChatEngine`/`ContextCompiler` fallback is deleted; the container remains the
  only wiring point. Arity is preserved and the now-unread constructor deps are
  deferred (see the slice doc).
- **N3**: `splitIntoChunks` uses exponential + binary search over accumulated
  prefix costs instead of recomputing `countPrompt` on a growing array. The
  equivalence test compares against a local copy of the greedy reference (exact,
  legacy and no-counter counters) with zero diffs; accumulated work drops from
  ~20,100 to ~1,780 (bound 6,400) while boundaries and budget stay identical.
- **N4**: `includeUsageSupported = false` is only cached after the retry without
  `stream_options` succeeds; a double 404 propagates
  `PROVIDER_CONNECTION_FAILED` and keeps the capability.
- **N9**: `rawEstimatedInputTokens` moves out of `ContextManifestDTO` into
  `CompiledContext` and `PreparedChatContext`; `prepareContext` forwards it and
  the use cases read
  `prepared.rawEstimatedInputTokens ?? prepared.manifest.estimatedInputTokens`.
- **S138**: ratios untouched; the new `S140-CAL` eval pins `fast`/`balanced`/
  `deep` at 10/21/32 memories (459/932/1405 tokens) inside 480/960/1440.

### Frontend and tests

- **M3**: the hidden `sr-only` node in the context usage badge is removed; the
  test asserts the existing `aria-label` instead of a tooltip-only string.
- **N7** updates one frontend test expectation to include the legacy
  `toolTokens: 0`.
- **M5/M6**: the cl100k test name/comment is corrected and
  `S140-HARMONY-1` adds golden `countText`/`countPrompt` values for
  `gpt-oss-20b` (`o200k_harmony`).

## Public API note

`rawEstimatedInputTokens` is removed from the public `ContextManifestDTO` returned
by `GET /api/conversations/{id}/context` and carried in the preview/SSE
manifest. It was an internal calibration field added in S139 without a changelog
promise; the raw denominator is still used internally (via `CompiledContext` →
`PreparedChatContext`) so calibration keeps converging to `R`, not `√R`.
`tokenizer`, `toolTokens` and `lastUsage` are unchanged.

## Tests and verification

- `pnpm check`: pass (`check:arch` 7/7, typecheck 5/5, lint 5/5).
- Backend tests: 188 files / 1335 tests pass.
- Frontend tests: 99 files / 534 tests pass.
- Backend eval: 6 files / 123 tests pass, including the new tokenizer-backed
  S140-CAL policy eval.
- `pnpm build`: 4/4 tasks pass.
- `pnpm audit --prod`: no known vulnerabilities.
- `git diff --check`: clean.
- Release dry-run: not applicable (no dependency, lockfile, native module or
  packaging change).
- Manual test: not recorded; the UI change is a removal covered by the component
  test.

## Notes and pending gate

- Review is **PASS WITH NOTES**, no blockers or majors. Note 1 (stale
  `docs/13-api-contract.md`) is fixed in the docs stage; note 2 (N3 no-counter
  coverage) was fixed in `cfb21e0`; note 3 (N2 unused constructor deps) is
  deferred by user decision; nits 4–5 are accepted/documented.
- No version bump, migration, export/import change or new dependency. The
  changelog entry stays under `[Unreleased]`.
- Branch `chore/S140-hardening` (base `b30b69c`). The slice is code-complete but
  **not pushed, opened or merged**; push/PR/merge is a pending human gate.

## Checklist

- [x] `pnpm check` passes locally (architecture, typecheck, lint).
- [x] Backend, frontend and eval suites pass; `pnpm build` and
      `pnpm audit --prod` are clean.
- [x] Tests and eval fixtures added/updated for M2, M3, N1–N4, N7–N9 and S140-CAL.
- [x] Docs updated (`S140-progress.md`, `S140-test-plan.md`, `S140-review.md`,
      `S140-pr-body.md`, `docs/13-api-contract.md`, `CHANGELOG.md`).
- [x] Commits use the conventional style.
- [x] No version bump, migration or export/import change.
- [ ] Push, open the PR and merge after approval and a green CI.
