# S148 — PR body

**Estado:** MERGED — squash commit `91747d8` (PR #201), 2026-12-20.

**Título sugerido:** `feat(embeddings): add opt-in message RAG semantic recall`

## Summary

Adds opt-in, local-first semantic recall over message history that is no longer
verbatim in the prompt (summarized or compacted history), reusing the
S137/S142/S146 embedding pipeline.

Message RAG has its own
`embeddings_message_rag_enabled` toggle (default off) and shares the embedding
target with the existing pipeline. Messages are split deterministically into
token-bounded chunks after OOC stripping, stored in a new derived
`message_embeddings` table (additive migration `0025_message_embeddings`) with
offsets and versioned hashes but no duplicated text. Indexing runs in the
background for target changes and eagerly/lazily as best-effort with
conditional writes, full-set replacement and a parallel single-flight scheduler
with resume, cancellation and a fail-closed consent gate. Retrieval runs in the
shared context loader with a 1-second query deadline, summary dedupe, a bounded
budget and one chunk per message, and injects a `recalled` section after the
summary with compaction and preview integration. When disabled, without
vectors, or when the provider fails, prompts and manifests remain bit-identical
to the baseline.

Remote targets require confirmation (`409`
`REMOTE_MESSAGE_RAG_CONFIRMATION_REQUIRED` with `details.pendingMessages`) and
cap each run in messages (default 200, with `limitReached`). This is an additive
change: no new dependencies, no version bump, no release, `EXPORT_SCHEMA_VERSION`
stays 1, `memory_embeddings` and the memory scheduler stay untouched, and the
S136/S137 thresholds, weights, policies and fallback paths are unchanged.

Contract: `docs/10-slices/S148-progress.md`. Test plan:
`docs/10-slices/S148-test-plan.md`. Review: `docs/10-slices/S148-review.md`.

## Changes

### Shared

- `shared/src/lib/message-rag.ts`: pure constants
  (`MESSAGE_RAG_BUDGET`, `MESSAGE_RAG_THRESHOLD`, `MESSAGE_RAG_REMOTE_LIMIT`,
  `MESSAGE_RAG_VERSION`, `MESSAGE_RAG_CANDIDATE_CAP`,
  `clampMessageRagRemoteLimit`) and `chunkMessageText`, a deterministic,
  overlap-free chunker over `parseOoc(content).cleanedContent` (minimum 32
  clean chars, ~256-token target, 16-token minimum residue, cap of 8 chunks),
  with no `node:crypto`.
- `shared/src/types/embedding.ts`: additive `EmbeddingConfigDTO.messageRag`,
  `ConfigureEmbeddingInput.messageRag`, `MessageRagReindexStateDTO` and
  `ReindexMessageRagResultDTO`.
- `shared/src/types/context.ts`: additive `ContextManifestDTO.messageRag`,
  `MessageRagSelectionDTO` / `MessageRagSelectionReason` and the `recalled`
  section id.
- English/Spanish i18n strings (neutral tuteo) for the Embeddings controls,
  confirmation dialog, manifest selection/budget and the History status card.

### Backend

- **Persistence:** additive migration
  `0025_message_embeddings.sql` (+ snapshot/journal) creates
  `message_embeddings` with PK `(message_id, chunk_index)`, cascade FKs to
  `messages` and `conversations`, index
  `(conversation_id, provider, model, dimension)`, vector BLOB, `text_hash` and
  offsets. New `MessageEmbeddingRepository` port and
  `DrizzleMessageEmbeddingRepository` (single-query status aggregates,
  transactional `replaceForMessage`, scoped finders, no N+1); bulk
  `MessageRepository.findByIds`; schema and integration/query-performance tests.
- **Indexing:** `MessageRagService` embeds displayed content after OOC stripping,
  propagates dimension/provider/model, re-reads messages in bulk and discards
  stale writes, replaces full chunk sets transactionally and clears stale chunks
  when a message resolves to zero chunks; provider failures return `null`
  without throwing. Versioned `sha256(MESSAGE_RAG_VERSION + "\n" + chunk)` lives
  in the backend service.
- **Scheduler and configuration:** parallel `MessageRagReindexService` with its
  own `message_rag_reindex_state`, single-flight/`setImmediate`/`finally`,
  coalesce, cancellation between batches, resume, `limitReached` and a
  `resolveEnabled` fail-closed gate on resume/runNow/schedule; the memory
  scheduler is untouched. `ConfigureEmbeddingUseCase` writes both reindex states
  as `pending` in the same `setMany`, schedules/cancels both jobs, enforces the
  exact 409 matrix (memory first, then
  `REMOTE_MESSAGE_RAG_CONFIRMATION_REQUIRED` with `details.pendingMessages`),
  and keeps the remote per-run cap in messages with exact last-batch truncation.
  `GetEmbeddingConfigUseCase` exposes `messageRag`;
  `ReindexMessageRagUseCase` backs
  `POST /api/settings/embeddings/message-rag/reindex`. Zod validation uses the
  shared bounds; the error handler emits `{ error: { code, message, details } }`.
- **Retrieval and prompt:** `MessageRagRetrievalService` is injected into
  `ConversationContextLoader` (single source for send and preview): pending/last
  user signal, skip for queries shorter than 8 chars, 1000 ms hard query
  deadline, candidates outside active pre-compaction messages/pending/excluded
  ids, lexical summary dedupe, own cosine threshold, top-500 score-desc
  candidates, one chunk per message and `MESSAGE_RAG_BUDGET` measured in `en`
  and `es`. The additive `recalledExcerpts` field flows through
  `ContextCompactionService`, `ContextCompiler`, `PromptContextBuilder`,
  `ChatEngine.prepareContext` and `GetPromptContextUseCase`, rendering
  `recalled` after `summary` and before `proposals`; overflow drops excerpts by
  ascending score and retries compaction without excerpts before
  `CONTEXT_TOO_LARGE`, returning effective excerpts. `generate-summary` receives
  no fragments.
- **Lifecycle hooks:** fire-and-forget hooks wired in `app-container.ts` for
  send/continue/regenerate/edit/cycle-alternative; delete/rewind rely on
  cascade; branch/import are covered by bounded lazy backfill when retrieval
  finds zero valid chunks. Logs omit message text, vectors and API keys.
- **Tests and eval:** unit, integration and temporary-SQLite tests for the
  chunker, migration, repository and query performance, service, scheduler and
  state, configure/get use cases, routes/error handler, loader/retrieval,
  compaction/compiler/get-prompt-context/parity and chat engine; new
  deterministic `evals/fixtures/message-rag.ts` and
  `evals/message-rag.eval.test.ts` covering recall, noise, budget, dedupe,
  fallback parity, lifecycle, privacy sentinel, target changes and no
  regression on S136/S137/S138/S142/S144.

### Frontend

- Extracted `components/provider/embedding-settings-header.tsx`,
  `embedding-target-fields.tsx`, `message-rag-section.tsx`,
  `message-rag-settings.tsx`, `message-rag-reindex-status.tsx`,
  `message-rag-confirm-dialog.tsx` and `use-message-rag-polling.ts` (3000 ms
  polling within the 4-minute cap), keeping `embedding-settings.tsx` under 500
  lines.
- `embedding-settings.tsx` handles the message RAG toggle, remote message limit,
  reindex button/status and the `REMOTE_MESSAGE_RAG_CONFIRMATION_REQUIRED`
  dialog flow without conflicting with the memory confirmation dialog.
- `lib/api/embeddings.ts` adds `reindexMessageRag`; `ApiClientError.details`
  propagates `pendingMessages`.
- `context-manifest-view.tsx` renders `messageRag` selection reasons, scores and
  budget; `settings-panel.tsx` adds the read-only `message-rag-status-card.tsx`
  in History with a hint to Embeddings; accessible labels and attributes.

### Docs

- Updated `docs/10-slices/S148-progress.md` (status, decisions, verification,
  review, deferred, commits, acceptance criteria), added
  `docs/10-slices/S148-pr-body.md` and the English `[Unreleased]` entry in
  `CHANGELOG.md` (S146 entries kept intact).

## Tests and verification

- Red tests before implementation: backend focused 19 files / 180 tests
  (39 failed, 141 passed); backend full 210 files / 1615 tests (45 failed, 1570
  passed); eval 8 files (1 failed / 7 passed; 150 passed, existing
  S136/S137/S138/S142/S144 evals green); frontend focused 11 files / 77 tests
  (13 failed, 64 passed); frontend full 108 files / 589 tests (13 failed, 576
  passed); `pnpm check:arch` 7/7 and `git diff --check` clean.
- `pnpm --filter @workspace/backend test`: **210 files / 1723 tests passed**.
- `pnpm --filter @workspace/frontend exec vitest run`: **108 files / 616 tests
  passed**.
- `pnpm --filter @workspace/backend eval`: **8 files / 160 tests passed**.
- `pnpm check`: architecture **7/7**; typecheck **5/5**; lint **5/5**.
- `pnpm build`: **4/4 tasks successful**.
- `pnpm audit --prod`: no known vulnerabilities.
- `git diff --check`: clean.
- Release dry-run: not applicable (no changes to `package.json`, lockfile,
  dependencies, native modules or packaging).
- CI and PR status: PR #201 `Checks` green (run `50700570729`) and `master` CI
  green after squash merge `91747d8` (run `50700863572`); no manual browser
  session recorded. No version bump, tag or release.

## Notes

- **No version bump / release:** changes stay under `[Unreleased]` in
  `CHANGELOG.md`; release is batched separately.
- **Migration is additive and derived:** `0025_message_embeddings` adds a new
  table; `memory_embeddings` is untouched, chunks/vectors are not exported and
  `EXPORT_SCHEMA_VERSION` remains 1.
- **No new dependencies or lockfile changes.**
- **Bit-identical fallback:** with message RAG disabled, no vectors, a failing
  provider or a short query, `messageRag` and `recalled` are omitted and prompts,
  memory selection and manifests match the baseline. S136/S137 thresholds and
  weights, S138/S144 policies, the tokenizer and the memory reindex scheduler
  are unchanged.
- **Review status: PASS** (first pass `59df7d3` PASS WITH NOTES; second pass
  `59df7d3..0b2f33c` PASS; 0 blockers). Resolved findings: M1 (fail-closed
  consent gate on scheduler resume/runNow/schedule), M2 (manifest keeps
  selection metadata when no excerpt is included), M4 (clear stale chunks when a
  message resolves to zero chunks) and N1–N4 (polling comment, dead i18n key,
  dead type, `_journal.json` trailing newline).
- **Deferred / accepted residuals:** M3 `deleteByMessageIds` is implemented and
  tested but unused in production because delete/rewind use FK cascade; the
  theoretical micro-race of the unconditional zero-chunk clear is best-effort
  and auto-repairable; polling cadence is 3000 ms vs the 2000 ms sibling within
  the 4-minute cap; `messageRag.reindex` may remain `pending` while RAG is off
  after a target change until resume/cancel; the 500-candidate cap risk is
  documented in the RFC.
- **Out of scope:** lorebook RAG, LLM reranking, cross-conversation memory,
  `sqlite-vec`/ANN/FTS5, semantic summary dedupe, proactive orphan chunk GC,
  time-window rate limiting and a mutating RAG management view in History.

## Checklist

- [x] Backend, frontend and eval suites pass; eval includes no regression on
      S136/S137/S138/S142/S144.
- [x] `pnpm check` passes (architecture, typecheck, lint).
- [x] Red tests recorded and green after implementation.
- [x] Review completed (`S148-review.md`, PASS; first pass PASS WITH NOTES,
      second pass PASS; no blockers).
- [x] Slice doc, PR body and English `[Unreleased]` CHANGELOG entry updated.
- [x] No new dependency, lockfile or root `package.json` change; additive
      migration `0025_message_embeddings`; `EXPORT_SCHEMA_VERSION` unchanged; no
      bump, tag or release.
- [x] `pnpm build` (4/4 tasks), `pnpm audit --prod` (no known vulnerabilities)
      and `git diff --check` (clean) pass.
- [x] CI `Checks` green on PR #201 and `master` after squash merge `91747d8`.
