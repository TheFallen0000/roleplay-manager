# S146 — PR body

**Estado:** MERGED — squash commit 472c6b9 (PR #195), 2026-12-19.

**Título sugerido:** `feat(embeddings): add reindex retries and remote cost guardrails`

## Summary

Adds two operational guardrails to the embedding pipeline: automatic retries
with bounded exponential backoff/jitter for transient provider errors, and
remote-target guardrails (backend-required confirmation before switching to a
remote target that triggers an automatic reindex, plus a per-run memory limit
for remote reindexes with honest partial state and manual continuation).

Retries use a structured error contract (`EmbeddingProviderError { kind,
httpStatus }`) translated by the Ollama and OpenAI-compatible adapters; the
classifier only inspects `instanceof` and `kind`/`httpStatus`, never strings.
The policy is shared in `MemoryEmbeddingService.embedTexts` with two profiles:
`interactive` (default; short deadline, no retry of long timeouts) and
`reindex` (full profile). Target locality is resolved from the effective URL,
not the provider name, through one resolver shared by Configure, Get and the
reindex scheduler.

This is an additive change: no migration, no new dependencies, no version bump
(root stays `1.60.0`), `EXPORT_SCHEMA_VERSION` unchanged and the existing
S136/S137 retrieval/fallback thresholds, weights and order untouched.

Contract: `docs/10-slices/S146-progress.md`. Test plan:
`docs/10-slices/S146-test-plan.md`. Review: `docs/10-slices/S146-review.md`.

## Changes

### Shared

- `shared/src/lib/embedding-guardrails.ts`: single source for retry and
  remote-limit bounds/defaults (`EMBEDDING_RETRY`: min 1 / max 5 / default 3 /
  enabled by default; `EMBEDDING_REINDEX_REMOTE_LIMIT`: min 1 / max 10000 /
  default 200) and integer clamps, consumed by backend validation/use cases and
  frontend controls.
- `shared/src/types/embedding.ts`: additive DTO fields —
  `EmbeddingConfigDTO.targetLocality`, `retry`, `remoteReindexLimit`;
  `ConfigureEmbeddingInput.retry`, `remoteReindexLimit`,
  `confirmRemoteReindex`; optional `limitReached` on
  `EmbeddingReindexStateDTO` and `ReindexEmbeddingsResultDTO`.
- English/Spanish i18n strings (neutral tuteo) for retry controls, remote
  reindex limit, limit-reached notice and the confirmation dialog.

### Backend

- `domain/errors.ts`: `EmbeddingProviderError { kind, httpStatus }`,
  `RemoteReindexConfirmationRequiredError` (409,
  `REMOTE_REINDEX_CONFIRMATION_REQUIRED`, `details.pendingMemories`) and
  optional `DomainError.details`. `error-handler` emits `{ error: { code,
  message, details? } }` without secrets. `ProviderPort.embed` JSDoc documents
  the error contract; the signature is unchanged.
- Providers: Ollama and OpenAI-compatible `embed` translate timeout/connection,
  408/429/5xx, other 4xx and malformed/mismatched payloads into
  `EmbeddingProviderError` with `kind`/`httpStatus`, without regex or message
  matching.
- `embedding-retry.ts`: retry profiles (`interactive`: base 250 ms, deadline
  2000 ms, no retry on timeout/connection without status; `reindex`: base
  500 ms, max 5000 ms, full profile), retryability check and jittered backoff
  (`0.5 + random()` neutral at 0.5).
- `memory-embedding.service.ts`: shared retry loop in `embedTexts(input, {
  profile = "interactive", shouldStop? })` with injectable `sleep`/`random`,
  `shouldStop` between attempts (and after sleep), retry per batch, failure
  still returns `null` (lexical fallback intact), kill-switch off = 1 attempt,
  and safe structured logs only (provider/model/attempt/error metadata; no
  text, titles, vectors or API keys).
- `embedding-config.ts`: new settings keys `embeddings_retry_enabled`,
  `embeddings_retry_max_attempts`, `embeddings_reindex_remote_limit`; tolerant
  parsing (corrupt → default, out-of-range integer → clamp);
  `EmbeddingRuntimeConfig.retry?` optional with defaults.
- `embedding-target-locality.ts`: conservative URL classifier (loopback,
  RFC1918, link-local, Tailscale CGNAT, `.local`, `.ts.net`, `tailscale` labels
  → local; everything else/empty/unknown → remote) and single resolver for the
  effective URL (Ollama env URL, instance URL or global OpenAI-compatible URL),
  wired once in `app-container.ts`.
- `configure-embedding.use-case.ts`: persists only the provided guardrail keys
  without touching target/dimension/reindex state or triggering callbacks; on a
  new remote target without `confirmRemoteReindex` resolves locality, queries
  `countStatusGlobal` only on that path and throws the 409 with
  `pendingMemories`. With the flag, local targets, unchanged targets and
  disabled embeddings no confirmation is required.
- `get-embedding-config.use-case.ts`: exposes `targetLocality`, `retry` and
  `remoteReindexLimit` (null locality when disabled/incomplete).
- `reindex-memory-embeddings.use-case.ts`: remote-only memory limit with exact
  last-batch truncation (`indexed + failed ≤ limit`, failed batches count too),
  outer conversation loop stop, `limitReached` true only when pending memories
  remain, `{ profile: "reindex", shouldStop }` passed to `embedTexts`.
- Reindex state/scheduler: `limitReached` serialized only when `true`, tolerant
  parser defaults absent to `false` and rejects non-boolean values as before,
  scheduler persists the flag on `completed` and `runNow` returns it; existing
  single-flight, cancel, `finally`, coalesce, resume and polling behavior
  unchanged.
- `settings-embedding.routes.ts`: Zod validation for `retry`,
  `remoteReindexLimit` (limits from shared) and `confirmRemoteReindex`, all
  optional.

### Frontend

- New `components/provider/embedding-guardrails.tsx` (retry toggle, max
  attempts and remote limit inputs using shared bounds/clamps) and
  `embedding-remote-confirm-dialog.tsx` (accessible dialog with
  `role="dialog"`, `aria-labelledby`/`describedby`, initial focus, Escape
  cancel, `pendingMemories` copy).
- `embedding-settings.tsx` replaces the `provider === "openai-compatible"`
  heuristic with `config.targetLocality === "remote"`, saves guardrails with
  the config, and on `REMOTE_REINDEX_CONFIRMATION_REQUIRED` opens the dialog and
  re-submits with `confirmRemoteReindex: true`.
- `embedding-reindex-status.tsx` shows the "limit reached; press Reindex to
  continue" notice when `reindex.limitReached` is true.
- `lib/api/client.ts`: additive `details` propagation on `ApiClientError` /
  `ApiError`.

### Tests

- Backend unit and integration coverage for shared clamps, domain errors, both
  provider adapters' error translation, retry classifier/profiles/backoff/
  deadline/kill-switch/cancellation/log privacy, target locality resolver,
  configure/get use cases, exact remote limit/boundary/stale/local behavior,
  state serialization/parsing, scheduler persistence, route validation and
  error body, plus a Drizzle integration test with temporary SQLite and the
  deterministic embedding fake (no network, no real sleeps).
- Frontend tests for the guardrail controls, confirmation dialog flow and
  `ApiClientError.details`; existing settings tests updated for new DTO fields.
- Existing backend/frontend suites and the S136/S137/S142 eval remain green.

### Docs

- Updated `docs/10-slices/S146-progress.md` (status, decisions, verification,
  review, deferred, commits), added `docs/10-slices/S146-review.md`,
  `docs/10-slices/S146-pr-body.md`, and added the English `[Unreleased]`
  CHANGELOG entry. No version bump.

## Tests and verification

- Red tests before implementation: backend 15 files failed — 84 failed / 90
  passed (174 tests); frontend 4 files failed — 5 failed / 29 passed (34
  tests); regression eval 7 files / 150 tests passed.
- `pnpm check`: architecture **7/7**; typecheck **5/5** (0 errors, 2
  pre-existing hints in unrelated files); lint **5/5**.
- `pnpm check:arch`: **7/7**.
- `pnpm --filter @workspace/backend test`: **198 files / 1559 tests passed**.
- `pnpm --filter @workspace/frontend exec vitest run`: **103 files / 575 tests
  passed**.
- `pnpm --filter @workspace/backend eval`: **7 files / 150 tests passed**
  (S136/S137/S142 parity).
- `pnpm build`: **4/4 tasks successful**; `pnpm audit --prod`: no known
  vulnerabilities; `git diff --check`: clean; `git status`: clean.
- Release readiness audit: `docs/10-slices/S146-release.md` (READY WITH NOTES →
  MERGED in `472c6b9`, no release dry-run required).
- No manual browser session is recorded.

## Notes

- **Additive 409 contract / UI flow:** switching to a new remote target without
  `confirmRemoteReindex` now returns `409` with
  `{ error: { code: "REMOTE_REINDEX_CONFIRMATION_REQUIRED", message, details: {
  pendingMemories } } }`. The flag is optional and handled by the UI dialog;
  clients that omit it only hit the 409 on a remote target change. `details` is
  additive on `ApiErrorBody` and only emitted when present.
- **Settings keys:** `embeddings_retry_enabled` (default `true`),
  `embeddings_retry_max_attempts` (1–5, default 3) and
  `embeddings_reindex_remote_limit` (1–10000, default 200) live in the existing
  `settings` KV table — no migration or schema change.
- **`limitReached` semantics:** `completed` + remaining `missing` +
  `limitReached: true` means the remote run stopped at its budget; pressing
  Reindex continues in batches. No auto-resume loop is added, and the manual
  and automatic paths share the same limit.
- **No version bump / release / dependencies; `EXPORT_SCHEMA_VERSION` stays 1;
  existing retrieval, fallback and generation paths are unchanged.**
- **Deferred / known notes:** time-based call rate window (sliding window) is
  deferred by decision; non-blocking review coverage gaps (failed batch consuming
  the remote cap, `shouldStop` flipping during `sleep`, corrupt
  `remoteReindexLimit` read) and the conservative classifier NIT (`localhost:11434`
  without scheme treated as remote) are recorded in `S146-progress.md`
  `Deferred`. Review status: **PASS WITH NOTES** (no blockers).

## Checklist

- [x] `pnpm check` passes locally (architecture, typecheck, lint).
- [x] Backend, frontend and eval suites pass.
- [x] Red tests recorded and green after implementation.
- [x] Docs updated (`S146-progress.md`, `S146-review.md`, `S146-pr-body.md`)
      and English `[Unreleased]` CHANGELOG entry added.
- [x] Commits use the conventional style.
- [x] No version bump, new dependency, migration/schema change or
      `EXPORT_SCHEMA_VERSION` change.
- [x] Release checks (`pnpm build`, `pnpm audit --prod`, `git diff --check`)
      pass; audit recorded in `docs/10-slices/S146-release.md`.
