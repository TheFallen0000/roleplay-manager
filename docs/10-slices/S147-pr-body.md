# S147 — PR body

**Estado:** MERGED — squash commit `bb4242b` (PR #198), 2026-12-19.

**Título sugerido:** `test(embeddings): cover S146 nits and normalize scheme-less target URLs`

## Summary

Closes the non-blocking coverage gaps and the classifier NIT left by the S146
review (`docs/10-slices/S146-review.md` → `S146-progress.md` `Deferred`):

1. A failed batch consuming the remote reindex cap.
2. `shouldStop` flipping **during** the retry `sleep`.
3. Tolerant read of a corrupt `remoteReindexLimit`.
4. Scheme-less hostnames in `classifyEmbeddingTargetUrl` (Option A: only trust
   an explicit `://`, otherwise parse the input as an authority).

This is test coverage plus one pure production fix in
`packages/backend/src/application/services/embedding/embedding-target-locality.ts`.
No S136–S146 contract changes (thresholds, weights, budget, order, reasons,
tokenizer, retry policy, 409 confirmation, remote cap, reindex state parser,
single-flight/cancel/coalesce/resume stay untouched). No new dependencies, no
migrations, no version bump and no release.

Contract/RFC: `docs/10-slices/S147-progress.md`. Review:
`docs/10-slices/S147-review.md` (PASS WITH NOTES). Release audit:
`docs/10-slices/S147-release.md` (READY WITH NOTES → MERGED in `bb4242b`).

## Changes

### Backend

- `application/services/embedding/embedding-target-locality.ts`:
  `parseHostname` now builds
  ``const candidate = trimmed.includes("://") ? trimmed : `http://${trimmed}` ``
  and returns `new URL(candidate).hostname.toLowerCase()` (or `null` on parse
  error). Scheme-less `localhost:11434` and `foo.local:11434` now classify as
  `local`; `127.0.0.1:11434` and `[::1]:11434` stay `local`; `example.com:443`,
  empty, `null` and `undefined` stay `remote`; explicit-scheme URLs and bare
  `[::1]` are unchanged. Pure function in `application/services`; no adapter,
  port or container change.
- `application/use-cases/memory/reindex-memory-embeddings.use-case.test.ts`:
  `"counts a failed batch against the remote limit"` — 20 memories,
  `locality: "remote"`, `remoteLimit: 16`, first `embedTexts` resolves `null`;
  asserts 1 call and `{ indexed: 0, failed: 16, missing: 20, limitReached:
  true }`, plus `indexed + failed <= 16`.
- `application/services/embedding/memory-embedding.service.test.ts`:
  `"stops retrying when shouldStop becomes true during the sleep"` — injected
  `sleep` flips the stop flag, `reindex` profile, `failWith("transient", 429)`,
  `random: () => 0.5`; asserts `embedCalls === 1`, `sleep` called once and
  `null` result, without real timers.
- `application/use-cases/memory/get-embedding-config.use-case.test.ts`: new
  `describe("parseEmbeddingRemoteReindexLimit")` matrix — absent/`null`/`"abc"`/
  `"12.5"`/`""` → 200; `"0"`/`"-5"` → 1; `"999999"` → 10000; `"350"` → 350.
- `application/services/embedding/embedding-target-locality.test.ts`: contract
  matrix for scheme-less host:port inputs (`localhost:11434`,
  `foo.local:11434`, `127.0.0.1:11434`, `[::1]:11434` → local), conservative
  remote inputs (`example.com:443`, `""`, `null`, `undefined` → remote), and no
  regressions on existing cases.

### Docs

- Updated `docs/10-slices/S147-progress.md` (status, decisions, verification,
  review, deferred, commits, acceptance criteria), added
  `docs/10-slices/S147-pr-body.md`, `docs/10-slices/S147-review.md` and the
  release readiness report `docs/10-slices/S147-release.md`.
- **No `CHANGELOG.md` entry**: no user-visible change (scheme-less URLs are not
  valid adapter fetch targets and configured URLs are complete); confirmed in
  the RFC decision.

### Dependabot context (not part of this branch)

Dependabot PRs #194 (`4989c82`) and #193 (`d479dbf`) were handled as separate
dependency-maintenance PRs and are already merged on `master`. They are
recorded only as context in `S147-progress.md` (`## Dependabot #193/#194`) and
are not part of this branch's diff or acceptance criteria.

## Tests and verification

- Red tests before the fix: 4 files / 97 tests; 2 expected failures in
  `embedding-target-locality.test.ts` (`localhost:11434` and `foo.local:11434`
  classified `remote` instead of `local`), 95 passed.
- Focused suite after the fix: **4 files / 97 tests passed**
  (`reindex-memory-embeddings.use-case.test.ts`,
  `memory-embedding.service.test.ts`, `get-embedding-config.use-case.test.ts`,
  `embedding-target-locality.test.ts`).
- `pnpm --filter @workspace/backend test`: **198 files / 1575 tests passed**.
- `pnpm --filter @workspace/frontend exec vitest run`: **103 files / 575 tests
  passed**.
- `pnpm --filter @workspace/backend eval`: **7 files / 150 tests passed**
  (S136/S137/S142 parity; no eval changes).
- `pnpm check`: architecture **7/7**, typecheck **5/5**, lint **5/5** (2
  pre-existing frontend hints).
- `pnpm build`: **4/4 tasks successful**. The build regenerated the tracked
  `packages/website/src/data/release.json`; the orchestrator restored it so it
  is not part of the branch diff.
- `pnpm audit --prod`: `No known vulnerabilities found`.
- `git diff --check`: clean (exit 0).
- Release dry-run: not applicable and not triggered (no changes to
  `package.json`, lockfile, dependencies, native modules or packaging).
- Release audit: `docs/10-slices/S147-release.md` — **READY WITH NOTES →
  MERGED in `bb4242b`** (PR #198).
- No manual browser session recorded.

## Notes

- **No CHANGELOG entry:** confirmed decision — the classifier change is a
  consistency fix plus tests with no user-visible behavior change.
- **No dependencies, migrations or version bump:** no `package.json`, lockfile,
  schema/migration or `EXPORT_SCHEMA_VERSION` changes; root version stays
  `1.60.0`.
- **Review status: PASS WITH NOTES** (0 blockers, 0 majors), recorded in
  `docs/10-slices/S147-review.md`.
- **Deferred non-blocking notes:**
  - Malformed scheme URLs with a single slash or no slash (for example
    `http:/localhost:11434`, `http:localhost:11434`) now classify as `remote`
    because the new `includes("://")` heuristic prepends `http://` and yields
    hostname `http`. The direction is conservative (never remote → local), and
    real configured base URLs cannot hit this.
  - The `parseEmbeddingRemoteReindexLimit` matrix omits exact clamp-boundary
    pass-through (`"1"` → 1, `"10000"` → 10000); nice-to-have, existing matrix
    already covers default, corrupt, clamp and mid-range values.
  - Time-based call rate window (sliding window) remains deferred by the S146
    RFC decision.

## Checklist

- [x] Focused, full backend and frontend suites pass; eval parity passes.
- [x] `pnpm check` passes (architecture, typecheck, lint).
- [x] Red tests recorded and green after the fix.
- [x] Review completed (`S147-review.md`, PASS WITH NOTES, no blockers).
- [x] Release audit completed (`S147-release.md`, READY WITH NOTES → MERGED in
      `bb4242b`, PR #198); no release dry-run required.
- [x] Slice doc updated and PR body drafted.
- [x] No new dependency, migration, version bump or release; `CHANGELOG.md`
      unchanged.
- [x] `pnpm build` (4/4 tasks), `pnpm audit --prod` (no known vulnerabilities)
      and `git diff --check` (clean) pass.
