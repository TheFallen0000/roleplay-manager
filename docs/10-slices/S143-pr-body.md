# S143 — PR body

**Título sugerido:** `fix(embeddings): harden embedding reindex scheduling and resume`

## Summary

Closes the operational debt deferred by S142 on the embedding reindex scheduler
and state handling. Saving a new embedding target now reports `pending`
deterministically until the deferred background run starts, resuming a persisted
`pending` state no longer marks it `interrupted`, `activeRun` is released on a
single `finally` path after success or failure, and the corrupt-state GET path
stays silent and side-effect free. The 4-minute polling cap is documented as
the canonical bound.

This is debt-hardening, not a retrieval change: the S136/S137 thresholds, the
lexical fallback and the per-conversation `countStatus` in the send manifest
are untouched. There is no migration, no new dependency, no
`package.json`/lockfile change, no `EXPORT_SCHEMA_VERSION` change, no version
bump and no release.

Contract: `docs/10-slices/S143-progress.md`. Test plan:
`docs/10-slices/S143-test-plan.md`. Review: `docs/10-slices/S143-review.md`.

## What changed

### Production

- `schedule()` defers the first reindex run with `setImmediate` (check phase,
  after the HTTP response flush) while assigning `activeRun` in the same tick,
  so `whenIdle()`, `runNow()` and coalesced schedules share the deferred run.
- Scheduled rerun semantics are preserved: flags reset before the defer wait,
  `stopRequested` is cleared after the wait when not cancelled, and a coalesced
  `schedule()` no longer aborts the first deferred run.
- `activeRun` cleanup moved to a `finally` block (single release path);
  `finishRun` is removed.
- `resumeOnStartup()` sets `errorCode: "interrupted"` only for a persisted
  `running` state; a persisted `pending` state resumes with `errorCode: null`.
- The manual-disabled (`!config`) path stays outside the scheduler `try/catch`
  with an explanatory comment; it keeps the S137 result contract and lets a
  real failure propagate as a 500.
- The GET path keeps tolerant parsing to `idle` without logging or mutating
  `settings`; the corrupt-state `warn` remains only in `resumeOnStartup`.

### Tests

- Scheduler tests cover deferred start (`setImmediate`), same-tick `activeRun`
  and coalescing, `shouldStop` on the first deferred run, `activeRun` release
  after success and throw, split `pending`/`running` resume error codes, the
  `finally` cleanup, and both manual-disabled contracts (result and rejection).
- Integration test with a real `DrizzleSettingsRepository` on a temporary
  SQLite database (migrations + real `resolveEmbeddingConfig`) and a gated fake
  `reindex.execute`, asserting the `pending` → `running` → `completed`
  transition order.
- GET corrupt-state test pins `idle` without calling `settings.set`/`setMany`.

### Docs

- Updated `S143-progress.md` (status, decisions, verification, review,
  deferred, commits), `S143-test-plan.md`, `S143-review.md`, this PR body and
  `CHANGELOG.md` under `[Unreleased]`.

## Contract and behavior notes

- Saving an embedding target responds with `reindex.status: "pending"`
  deterministically before the deferred run writes `running`.
- A resumed persisted `pending` run never reports `interrupted`; a resumed
  `running` run still reports `interrupted` until it completes.
- A corrupt persisted reindex state read through GET yields `idle` silently and
  does not mutate `settings`; the warning stays on startup resume.
- The polling cap is 4 minutes (240 s) and is documented as canonical.
- The coalesced-defer double-run/zero-overwrite path remains a theoretical
  limitation unreachable through HTTP (a second PUT is a separate macrotask)
  and is recorded in `S143-progress.md` `Deferred`.
- Retries with backoff and remote cost/window limits remain deferred to the
  backlog, as confirmed for this slice.
- No migration, no dependency/lockfile change, no version bump and no release;
  S136/S137 thresholds and `countStatus` per conversation are untouched.

## Tests and verification

- Targeted tests before implementation: 4 failed / 32 passed (M3a, M3b, N1b,
  M3c); after implementation: 36/36 passed.
- `pnpm --filter @workspace/backend test`: 191 files / 1395 tests passed.
- `pnpm --filter @workspace/frontend exec vitest run`: 99 files / 550 tests
  passed.
- `pnpm --filter @workspace/backend eval`: 6 files / 124 tests passed.
- `pnpm check`: architecture 7/7; typecheck and lint 5/5 packages passed.
- `pnpm build`: 4/4 tasks passed (backend, frontend, shared, website).
- `pnpm audit --prod`: `No known vulnerabilities found`.
- `git diff --check`: clean.
- Release audit: `docs/10-slices/S143-release.md` — READY WITH NOTES; release
  dry-run not applicable.
- Release dry-run: not applicable (no `package.json`/lockfile, packaging or
  native module changes).
- No manual browser session is recorded.

## Review

**PASS WITH NOTES** (`docs/10-slices/S143-review.md`, initial review and second
review of fixes). No blockers or majors. The two code/test MINORs were fixed
in `3f2ffb4`: a coalesced `schedule()` no longer aborts the first deferred run,
and NN1b now clarifies that the `schedule()` path with a null config never
invokes `reindex.execute`. The CHANGELOG MINOR is addressed by this docs stage.

Residual/deferred: the theoretical coalesced-defer double-run/zero-overwrite
limitation (not reachable via HTTP), acceptance of the integration test
filename NIT, retries/backoff and remote cost/window (backlog), and release
readiness/version bump outside this slice.

## Checklist

- [x] `pnpm check` passes locally (architecture, typecheck, lint).
- [x] Backend, frontend and eval suites pass.
- [x] Tests added for M3, N1, N3, N4 and NN1; N2 verifies the existing
      4-minute polling cap test.
- [x] Docs updated (`S143-progress.md`, `S143-test-plan.md`, `S143-review.md`,
      `S143-pr-body.md`, `CHANGELOG.md`).
- [x] Commits use the conventional style.
- [x] No version bump, migration, new dependency or lockfile change.
- [x] `pnpm build`, `pnpm audit --prod` and `git diff --check` pass as release
      checks (`S143-release.md`).
- [x] CI `Checks` green on PR #182 (2m36s); squash merge `219733f`.
- [x] Human approval for push/merge.
- [x] No release/tag created; entries remain under `[Unreleased]`.
