# S145 — PR body

**Estado:** MERGED — squash commit 5b00383 (PR #188), 2026-12-19.

**Título sugerido:** `chore(cleanup): close S144/S143 review nits`

## Summary

Closes the non-blocking cosmetic debt and NITs left by the S144 and S143
reviews: replaces the five remaining production `80` literals with
`DEFAULT_COMPACTION_THRESHOLD`, documents the intentionally permissive
`ExportSettingsSchema` and the canonical `Conversation.create` contract, makes
the `clampContextOverride` non-finite mapping explicit (bit-identical behavior),
extracts `use-model-settings.ts` from `settings-panel.tsx` (496 → 416 lines,
away from the 500-line limit), extends the backend `format` script to JSON and
formats the 25 migration `meta/` JSON files, and collapses the coalesced
deferred reindex path into a single run.

This is an internal/debt slice: there is no observable behavior change in
production except the coalesced reindex double-run/zero-overwrite fix, which is
unreachable through HTTP (a second PUT is a separate macrotask; the deferred
`setImmediate` runs first). Per the approved RFC there is **no CHANGELOG entry**,
no version bump (root stays `1.59.0`), no tag/release, no new dependencies, no
migration/schema change and `EXPORT_SCHEMA_VERSION` stays at 1.

Contract: `docs/10-slices/S145-progress.md`. Review:
`docs/10-slices/S145-review.md`. PR body: `docs/10-slices/S145-pr-body.md`.

## What changed

### Production

- **Constants (#3):** `DEFAULT_COMPACTION_THRESHOLD` replaces the five
  production `80` literals in `import-character.use-case.ts` (2) and
  `drizzle-conversation.repository.ts` (3); imports updated. Test/eval literals
  are unchanged.
- **Contracts (#4, MINOR #1/#2):** English comment on `ExportSettingsSchema`
  explaining why overrides are not range/integer-validated (the settings
  template clamps without aborting; unlike the PATCH, out-of-range/fractional
  overrides must not 400); JSDoc on `Conversation.create` documenting the
  canonical invariant (`explicit=false ⇒ threshold=80/false`). MINOR #2 is left
  untouched (already commented).
- **`clampContextOverride` (#5):** explicit deterministic mapping for
  non-finites (`NaN` / `-Infinity` → `min`, `+Infinity` → `max`), finite values
  `Math.round` + clamp. Result is bit-identical to the previous helper.
- **Frontend (#6):** extracted `components/conversation/use-model-settings.ts`
  (154 lines) holding model state, derived values, `reset()` and
  `buildUpdate()`. `settings-panel.tsx` drops from 496 to 416 lines. The JSX,
  `persistSettings` and reset-confirm remain in the panel; `resolveContextBudget`
  / `getContextPolicy` remain the single source of budget arithmetic.
- **Backend format (#7):** `packages/backend/package.json` `format` is now
  `prettier --write "**/*.{ts,tsx,json}"`. Only the 25 migration `meta/` JSON
  files (24 snapshots + `_journal.json`) were formatted; `_journal.json` gains
  its trailing newline. No TS/TSX files and no other-package/root JSON were
  touched.
- **Reindex coalesce (S143 residual):** clearing `rerunRequested` together with
  `stopRequested` in the `if (!this.cancelled)` branch after the defer collapses
  a coalesced `schedule()` during the `setImmediate` wait into a single run, so
  `completed` keeps the real counts instead of being overwritten with zeros.
  Single-flight, cancel-during-defer, rerun-during-loop, `finally`,
  `resumeOnStartup`/`whenIdle` and the M3/N1/N2/N3/N4/NN1 behavior are
  unchanged; `runNow()` now resolves the result of the single run.

### Tests

- New red test for the coalesced defer (fails before the fix with 2 calls and
  `indexed: 0`; passes with 1 call and the real counts); M3b and the coalesce
  test updated to a single call, with the unused second `mockImplementationOnce`
  removed.
- New route test in `character-settings-imports.routes.test.ts` posting
  `memoryOverride: 99999` and `summaryOutputOverride: 4096.7`, asserting 200
  (not 400) and that `execute` receives the settings intact. No schema
  hardening.
- Three regression asserts in `context-overrides.test.ts` pinning the
  non-finite mapping (`NaN` → 0, `+Infinity` → max, `-Infinity` → 0).
- Frontend `settings-panel.test.tsx` is unmodified and green.

### Docs

- Updated `docs/10-slices/S145-progress.md` (status, decisions, verification,
  review, deferred, commits), added `docs/10-slices/S145-review.md`,
  `docs/10-slices/S145-release.md` and this PR body. `CHANGELOG.md` is
  intentionally untouched (no `[Unreleased]` entry per the RFC decision).

## Contract and behavior notes

- `ExportSettingsSchema` remains intentionally permissive; the settings-import
  route still returns 200 for out-of-range/fractional overrides and the clamp
  happens in `apply-settings-template`. No public DTO changes.
- `clampContextOverride` returns an integer in `[min, max]` for any `number`,
  including non-finites; behavior is unchanged.
- JSON reformatting is whitespace-only: semantic comparison of all 25 files
  against the base commit shows 0 semantic diffs. Migrations/schema and
  `EXPORT_SCHEMA_VERSION` are unchanged.
- **Out of scope:** running the full `pnpm --filter @workspace/backend format`
  would reformat ~420 pre-existing TS/TSX files drifted from Prettier. Do not
  run it as part of this PR; only the JSON files were formatted.
- The `packages/backend/package.json` script change (no version or dependency
  change) triggers the release-readiness rule. Local release checks passed (see
  `docs/10-slices/S145-release.md`, CERRADO — MERGED); the release dry-run on
  the branch passed: run `50523010426` **success** with `publish=false` (publish
  skipped) and all five targets passed.
- Review NIT #1 is recorded in `S145-progress.md` `Decisiones`: `buildUpdate()`
  returns `blocked: { maxTokens, window } | null` instead of the RFC's proposed
  boolean, a beneficial deviation that keeps the toast in the panel without
  duplicated arithmetic.

## Tests and verification

- Red test before fix: embedding reindex service test 3 failed / 24 passed
  (M3b, new coalesce test, adjusted coalesce test; 2 calls, manual `indexed: 0`).
- Targeted after fix: 3 files / 46 tests passed.
- `pnpm --filter @workspace/backend test`: 193 files / 1454 tests passed.
- `pnpm --filter @workspace/frontend exec vitest run`: 101 files / 564 tests
  passed.
- `pnpm --filter @workspace/backend eval`: 7 files / 150 tests passed (parity
  with S144).
- `pnpm check`: architecture 7/7; typecheck 5/5 (0 errors, 2 pre-existing hints
  in unrelated files); lint 5/5.
- `git diff --check`: clean.
- JSON semantic comparison vs HEAD for all 25 files: 0 semantic diffs;
  `_journal.json` ends with a newline.
- `pnpm build`: PASS (4/4 tasks; no tracked files dirtied; `release.json`
  unchanged).
- `pnpm audit --prod`: PASS (`No known vulnerabilities found`).
- `pnpm --filter @workspace/backend exec prettier --check "**/*.json"`: PASS
  (27 backend JSON files).
- Release audit: `docs/10-slices/S145-release.md` — CERRADO — MERGED (local,
  dry-run and CI PASS; squash merge `5b00383`).
- PR #188: `https://github.com/TheFallen0000/roleplay-manager/pull/188`
  (`chore(cleanup): close S144/S143 review nits`).
- Release dry-run on the branch: run `50523010426`
  (`https://github.com/TheFallen0000/roleplay-manager/actions/runs/50523010426`)
  **success** with `publish=false` (publish skipped); all five targets
  `win-x64`/`linux-x64`/`linux-arm64`/`mac-arm64`/`mac-x64` passed and Quality
  gates + backend/frontend tests passed.
- CI `Checks` on PR #188 (final): run `50523761697`
  (`https://github.com/TheFallen0000/roleplay-manager/actions/runs/50523761697`)
  **success** (~1m58s) on final pre-merge commit `9079541` (quality gates,
  production dependency audit, backend tests, backend evals, frontend tests and
  build). Initial run `50523017431` passed (~2m5s) on `6dc5d35` as earlier
  context.
- Merged: PR #188 squash-merged on 2026-12-19T18:37:39Z as commit `5b00383`
  (`chore(cleanup): close S144/S143 review nits (#188)`); branch
  `chore/S145-nits` deleted locally and remotely; local `master` clean at
  `5b00383`. No bump/tag/release/publish; no dependency/migration/
  `EXPORT_SCHEMA_VERSION`/CHANGELOG changes.
- No manual browser session is recorded.

## Review

**PASS** (`docs/10-slices/S145-review.md`, reviewer `slice-reviewer`,
2026-12-19). No blockers, majors or minors. NIT #1 (`buildUpdate` return type)
is recorded in `S145-progress.md` `Decisiones`; NIT #2 (comment wording) is kept
as approved in the RFC and noted in `Deferred`; NIT #3 is a pre-existing
`context-policy.ts:300-302` comment inconsistency left for a future cleanup.
Full backend TS/TSX formatting is out of scope (pre-existing ~420-file Prettier
drift).

## Checklist

- [x] `pnpm check` passes locally (architecture, typecheck, lint).
- [x] Backend, frontend and eval suites pass with parity.
- [x] Red test added for the coalesced reindex defer; route and clamp tests
      added for #4/#5.
- [x] Docs updated (`S145-progress.md`, `S145-review.md`, `S145-release.md`,
      `S145-pr-body.md`); `CHANGELOG.md` intentionally untouched per the RFC
      decision.
- [x] Commits use the conventional style.
- [x] No version bump, new dependency, migration/schema change,
      `EXPORT_SCHEMA_VERSION` change, public DTO change or schema hardening.
- [x] `pnpm build` (4/4) and `pnpm audit --prod` (clean), plus
      `prettier --check "**/*.json"`; see `docs/10-slices/S145-release.md`
      (CERRADO — MERGED).
- [x] Release dry-run on branch (run `50523010426`, five targets passed,
      `publish=false`).
- [x] Human approval for push and release dry-run.
- [x] CI `Checks` green on final commit (run `50523761697` on `9079541`;
      initial run `50523017431` passed on `6dc5d35`).
- [x] Squash merge of PR #188 into `master` as `5b00383` and branch deletion
      (local and remote).
