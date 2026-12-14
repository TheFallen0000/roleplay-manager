# S142 — PR body

**Título sugerido:** `feat(embeddings): automate reindex and harden embedding writes`

## Summary

Closes the operational debt left by S137. Changing the embedding target now
queues a single background reindex with persisted progress and restart recovery,
the manual trigger is single-flight, eager and reindex writes drop vectors for
stale text, and the Embeddings UI shows progress and failures. Index status is
aggregated in one query, and disabling embeddings cancels an in-flight run.

This is reliability work, not a RAG expansion: selection rules, weights and
thresholds from S136/S137 are unchanged, the lexical fallback stays bit-identical
when embeddings are unavailable, and there is no migration, no new dependency and
no `EXPORT_SCHEMA_VERSION` change.

Contract: `docs/10-slices/S142-progress.md`. Test plan:
`docs/10-slices/S142-test-plan.md`. Review: `docs/10-slices/S142-review.md`.

## What changed

### Shared

- New embedding reindex types: `EmbeddingReindexStateDTO`,
  `EmbeddingReindexStatus`, `EmbeddingReindexTargetDTO` and
  `EmbeddingReindexErrorCode`.
- `EmbeddingConfigDTO` gains a required, additive `reindex` field. It never
  carries memory text, titles, descriptions, vectors or API keys.
- English and Spanish labels for the reindex states, counters and failure
  warning.

### Backend

- `EmbeddingRepository.countStatusGlobal(target)` and a single-query
  `countStatus(conversationId, target)` share one aggregate query with a 1:1
  `LEFT JOIN`; `GetEmbeddingConfigUseCase` no longer depends on
  `ConversationRepository`.
- `ConfigureEmbeddingUseCase` writes `reindex.status: "pending"` in the same
  `setMany` as the target change, clears `embeddings_dimension`, and exposes
  `onTargetChanged` / `onTargetCleared` callbacks.
- New `MemoryEmbeddingReindexService` (single-flight): `schedule()`, `runNow()`,
  `whenIdle()`, `resumeOnStartup()` and `cancel()`. State is persisted as JSON in
  `settings` (`embeddings_reindex_state`); batches are 16; cancellation happens
  between batches; a rerun is coalesced, never concurrent.
- Startup resume runs in both dev and packaged builds (no `packaged` gate), only
  for a persisted `pending`/`running` state, and marks the resumed run as
  `interrupted` until it completes. A missing/invalid target leaves the state
  `idle`.
- `ReindexMemoryEmbeddingsUseCase.execute(options?)` accepts `onProgress` and
  `shouldStop`, re-reads memories once per batch with
  `MemoryRepository.findByIds`, skips edited/deleted memories without counting
  them as failures, and reports the final `missing` with one
  `countStatusGlobal` call.
- Eager embedding re-reads the memory with `findById` before the `upsert` and
  drops the vector if the text changed or the memory was deleted.
- POST `/embeddings/reindex` goes through `runNow()`; with embeddings disabled
  it still returns the S137 contract `{indexed: 0, missing: total, failed: 0}`.
- Reindex logs include provider, model, counters, duration and error class only;
  the raw error object is not passed to pino. Corrupt persisted state falls back
  to `idle`.

### Frontend

- The Embeddings section renders pending/completed/failed states, indexed/failed/
  missing counters and a failure warning.
- A polling hook refreshes every 2 s while the state is `pending` or `running`,
  with a 4-minute cap, cleanup on unmount and a fresh budget after a manual
  reindex; the manual button is disabled while a run is active.
- The polling and status UI live in `components/provider/` without importing
  another feature.

### Docs

- `S142-progress.md`, `S142-test-plan.md`, `S142-review.md`,
  `S142-release.md` and `CHANGELOG.md` are updated. The changelog entries stay
  under `[Unreleased]`.

## Contract and behavior notes

- `PUT /api/settings/embeddings` responds with `reindex.status: "pending"` when
  the active target changes; a single background run then moves the state to
  `running` and `completed`.
- `completed` means the loop finished, even with per-memory failures. `failed`
  is an unexpected abort or an interrupted resume. All batches failing yields
  `completed` with `failed = N` and `errorCode: "provider-unavailable"`; partial
  failures keep `errorCode: null`.
- `missing` keeps the S137 meaning: a stale row whose provider/model/dimension
  match the target still counts as `indexed` (retrieval rejects it by
  `text_hash`; the reindex repairs it). `missing` is `null` while a run is not
  completed.
- Disabling embeddings cancels an in-flight run, leaves the state `idle` and does
  not queue a rerun.
- The `pending` guarantee of the PUT currently depends on microtask ordering; it
  is documented as deferred (M3). The UI treats `pending` and `running` the same,
  so an immediate `running` remains valid.
- No migration, no new dependencies, no version bump, no change to
  `package.json`/lockfile, and no change to `EXPORT_SCHEMA_VERSION`. Vectors stay
  out of export/import.

## Tests and verification

- `pnpm --filter @workspace/backend test`: 190 files / **1389 tests** passed.
- Frontend: 99 files / **550 tests** passed, including the embedding settings
  suite **20/20** (`embedding-settings.test.tsx`).
- `pnpm --filter @workspace/backend eval`: 6 files / **124 tests** passed.
- `pnpm check`: architecture **7/7**; typecheck and lint **5/5** packages.
- `pnpm build`: **4/4** tasks succeeded.
- `pnpm audit --prod`: no known vulnerabilities.
- `git diff --check`: clean.
- Release readiness: `docs/10-slices/S142-release.md` (**READY WITH NOTES**).
- No manual browser session is recorded; the UI is covered by component tests.

## Review

**PASS WITH NOTES** (`docs/10-slices/S142-review.md`). The first review found a
MAJOR logging-privacy issue and several MINOR/NIT notes; the second review
confirmed the fixes. Resolved: M1 (no raw `message`/`stack` in logs), M2 (manual
run with embeddings disabled keeps the S137 result), M4 (stale test comment) and
MN1 (disabling cancels an in-flight run).

Deferred: M3 (microtask-based `pending` guarantee, add `setImmediate` plus an
integration test), N1 (`interrupted` also labels a `pending` run that never
started), N2 (4-minute polling cap vs the RFC's "e.g. 5 min"), N3 (corrupt state
parsed silently on GET; warn only on resume), N4 (`finishRun` race is not real in
the event loop) and NN1 (manual-disabled path outside the scheduler's
`try/catch`, same error behavior as S137). Automatic retries with backoff and
`sqlite-vec`/RAG remain in the existing backlog.

## Checklist

- [x] `pnpm check` passes locally (architecture, typecheck, lint).
- [x] Backend, frontend embedding settings and eval suites pass.
- [x] Tests added for aggregation, scheduler single-flight/resume/cancel, the
      create/edit race, privacy, UI states and target-change regression.
- [x] Docs updated (`S142-progress.md`, `S142-test-plan.md`, `S142-review.md`,
      `S142-pr-body.md`, `S142-release.md`, `CHANGELOG.md`).
- [x] Commits use the conventional style.
- [x] No version bump, migration, new dependency or export/import change.
- [x] `pnpm build` and `pnpm audit --prod` pass as release checks.
- [x] CI `Checks` green on PR #172 (2m23s); squash merge `5393193`.
- [x] Human approval for push/merge.
- [x] No release/tag created; entries remain under `[Unreleased]`.
