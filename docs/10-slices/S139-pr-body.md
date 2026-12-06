# S139 — PR body

**Título sugerido:** `feat(tokenizer): add real per-provider token counting`

## Summary

Replaces the global `chars/3` heuristic with real per-provider token counting.
OpenAI families are counted locally and exactly with `gpt-tokenizer`, Ollama and
OpenAI-compatible responses report their observed usage, and models without a
known tokenizer use a calibrated, conservative, script-aware fallback. The
resolved counter now feeds compaction, summary chunking, lorebook and memory
budgets, the manifest and the preview, and the context UI shows where the number
comes from.

The change is deliberate and documented: exact counts can compact earlier and
change how many memories or lorebook entries fit. The S136/S137 selection rules
and the S138 policies are unchanged, and the legacy counter keeps the S138
parity tests bit-identical.

Contract: `docs/10-slices/S139-progress.md`. Test plan:
`docs/10-slices/S139-test-plan.md`. Review:
`docs/10-slices/S139-review.md`.

## What changed

### Shared

- New tokenizer types: `TokenizerFamily`, `TokenizerSource`, `TokenizerInfo`
  and `ObservedUsage`.
- `estimateScriptAwareTokens` in `token-estimate.ts`: Latin/Common/Inherited
  text keeps the S121 baseline bit-for-bit; CJK/Hangul count 2 per code point,
  emoji 3 and other complex scripts 1.
- `ContextTokenEstimate.toolTokens` (optional for legacy parity) and the
  `tokenizer`, `toolTokens` and `lastUsage` fields on the context metadata and
  manifest DTOs, plus the internal `rawEstimatedInputTokens`.
- English and Spanish labels for the tokenizer source, the tools/format row and
  the last provider usage.

### Backend

- `TokenCounterPort` (synchronous) and `TokenCalibrationPort`, with
  `buildTokenCalibrationKey(conversation, provider, instance, model)`.
- `GptTokenizerCounter` with a small, ordered `model-encoding.ts` map and a
  bounded count cache; `gpt-tokenizer` is imported only in the backend and only
  for the families in use (`o200k_base`, `o200k_harmony`, `cl100k_base`,
  `p50k_base`, `r50k_base`). The map applies only to `openai-compatible`; Ollama
  always uses the fallback.
- `TokenUsageCalibrationCache`: EWMA with seed 1.0, α = 0.3, clamp `[0.5, 2.0]`,
  a bounded LRU and the latest observed usage per conversation.
- `estimateContextWithCounter` replaces `estimateContextTokens` in production:
  `inputTokens = countPrompt(..., tools)` and
  `toolTokens = max(0, inputTokens - systemTokens - messageTokens)`, so tools and
  chat-template overhead are part of the total.
- Compaction, summary chunking, lorebook activation, memory retrieval, the
  context compiler and the preview consume the resolved counter; pure selectors
  accept an optional `countText`.
- Usage capture: Ollama reads `prompt_eval_count`/`eval_count` from the final
  chunk (never summing `prompt_eval_cached_count`); OpenAI-compatible asks for
  `stream_options.include_usage`, retries once without it and caches the
  capability per instance. Usage-only final chunks are propagated through the
  stream wrappers and exposed as `done.usage`.
- Only `send`, `continue` and `regenerate` record the chat calibration ratio;
  summary and title do not. The record uses `countPromptRaw` so the ratio
  converges to the observed/raw relation, not to its square root.

### Frontend

- The context breakdown adds the «Tools & formatting» row and a tokenizer-source
  label (exact, calibrated with its factor, or heuristic).
- The manifest view shows the tokenizer source and the last provider usage
  separately from the estimate.
- The composer draft uses `estimateScriptAwareTokens` × the calibration factor
  when the source is `calibrated`; it stays an estimate and never imports
  `gpt-tokenizer`.
- `test-setup.ts` registers a global `afterEach(cleanup)`, required because the
  Vitest config uses `globals: false`.

### Docs

- `docs/13-api-contract.md` documents `tokenizer`, `toolTokens`,
  `rawEstimatedInputTokens`, `lastUsage`, the per-provider counting rules and
  the optional `done.usage` event.
- `S139-progress.md`, `S139-test-plan.md`, `S139-review.md`, `S139-release.md`
  and `CHANGELOG.md` are updated; the changelog entry stays under
  `[Unreleased]`.

## Behavior changes

- Token numbers change across the context chain. Exact counts may trigger
  compaction earlier than `chars/3` and may fit a different number of memories or
  lorebook entries under the same budget.
- Memory ranking, order and reasons (S136/S137) and the `fast`/`balanced`/`deep`
  policy ratios (S138) are untouched.
- Provider usage is shown separately and never added to the estimate of the
  prompt that produced it; a provider without usage keeps the local estimate.
- The composer draft remains approximate; the server is authoritative on preview
  and send.
- Calibration and count caches live in memory and start empty after a restart.

## Tests and verification

- `pnpm --filter @workspace/backend test`: 188 files / 1321 tests passed.
- `pnpm --filter @workspace/frontend exec vitest run`: 99 files / 534 tests
  passed.
- `pnpm --filter @workspace/backend eval`: 5 files / 122 tests passed.
- `pnpm check`: `check:arch` 7/7, typecheck 5/5, lint 5/5.
- `pnpm build`: 4/4 tasks successful.
- `pnpm audit --prod`: no known vulnerabilities.
- `git diff --check`: clean.
- Release dry-run: **not run yet**. It is required before merge, after the push
  is approved, because the new dependency changes the packaged artifact.

## Notes

- New backend dependency: `gpt-tokenizer@4.1.2`, pinned, pure JS, zero
  dependencies. Backend-only; it never enters `shared` or the frontend bundle.
- No migration, no export/import change (`EXPORT_SCHEMA_VERSION` remains 1), no
  user setting and no version bump. The API/SSE additions are optional and
  additive.
- S136/S137 parity is covered with the injected legacy counter; the new default
  is measured by the S139 eval.
- Review is **PASS WITH NOTES**. The blocker M1 was fixed in `9c8de89` with
  `countPromptRaw`, `rawEstimatedInputTokens` and full-cycle regression tests.
  M2–M6 and N1–N9 are deferred notes in `S139-review.md`.
- UI behavior is covered by the component suites; no manual browser session is
  recorded in the slice.

## Checklist

- [x] `pnpm check` passes locally (architecture, typecheck, lint).
- [x] Backend, frontend and eval suites pass; `pnpm build` and
      `pnpm audit --prod` are clean.
- [x] Tests and eval fixtures added for the tokenizer, fallback, calibration,
      provider usage and UI.
- [x] Docs updated (`S139-progress.md`, `S139-test-plan.md`, `S139-review.md`,
      `S139-release.md`, `S139-pr-body.md`, `docs/13-api-contract.md`,
      `CHANGELOG.md`).
- [x] Commits use the conventional style.
- [x] No version bump, migration or export/import change.
- [ ] Release dry-run of the five targets before merge (after push approval).
