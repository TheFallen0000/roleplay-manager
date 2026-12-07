# S141 — PR body

**Título sugerido:** `refactor(conversation): clean up reply use-case constructors`

**Tipo:** slice PR (no es un release).

## Summary

Cleanup slice. It removes the constructor dependencies that stopped being read
when S140 deleted the `ChatEngine` fallback in `SendMessageUseCase`,
`ContinueConversationUseCase` and `RegenerateReplyUseCase`, and closes the S140
nit about the redundant `fits`/`countPrompt` probe in `splitIntoChunks`.

- The three reply use cases now take a typed, per-use-case dependencies object
  (`SendMessageDeps`, `ContinueConversationDeps`, `RegenerateReplyDeps`) with
  `constructor(private readonly deps: XDeps)`; the dead positional wiring
  (12/13/14 unread arguments) is gone and `chatEngine` stays required at compile
  time.
- `tokenCalibration` stays optional (`tokenCalibration?`), preserving the S140 N1
  contract (its methods are required, the port injection is not).
- `splitIntoChunks` no longer re-probes a chunk boundary already known not to
  fit (`exhausted` + adjusted `high`).

**No behavior change.** SSE events, errors, titles, summaries, tool calls,
memory decay, calibration and operation order are identical. Chunk boundaries
and token budget are unchanged; only the number of `countPrompt` calls drops.

Contract: `docs/10-slices/S141-progress.md`. Test plan:
`docs/10-slices/S141-test-plan.md`. Review: `docs/10-slices/S141-review.md`.

## What changed

- **Application**: the three use-case constructors switch to their typed deps
  objects, all internal reads become `this.deps.*`, and the unused imports are
  removed. Each interface lists exactly what its use case reads: send keeps
  `messageHistoryRepository`, `logger` and `decayMemories`; continue keeps
  `messageHistoryRepository`; regenerate has neither.
- **Container**: `app-container.ts` is the only production wiring point and now
  passes the three deps objects.
- **Summary chunking**: `generate-summary.use-case.ts` uses
  `const exhausted = good + step > remaining` and
  `high = exhausted ? remaining : good + step - 1`, removing the repeated probe
  while keeping the single-message rule and the additive check.
- **Tests**: the use-case helpers build the deps object; `buildRealChatEngine`
  keeps its positional engine-wiring signature because the real `ChatEngine`
  still needs the full wiring. The S140 positional probes are rewritten against
  the object (`@ts-expect-error` on the missing `chatEngine`), and type-only
  contract helpers cover the exported `XDeps`, optional `tokenCalibration` and
  rejected dead deps.

## Tests and verification

Run on the branch HEAD (base `9a62e01`, `master`):

- `pnpm --filter @workspace/backend typecheck`: pass.
- `pnpm --filter @workspace/backend exec vitest run generate-summary
  send-message continue-conversation regenerate-reply`: 4 files / 53 tests pass,
  including `S141-N3-PROBE` (`[1, 2]`, previously `[1, 2, 2]`) and all
  `S140-N3-EQ` with 0 diffs.
- `pnpm --filter @workspace/backend test -- --reporter=dot`: 188 files / 1337
  tests pass.
- `pnpm check`: pass (`check:arch` 7/7, typecheck 5/5, lint 5/5).
- `git diff --check`: clean.
- `pnpm --filter @workspace/frontend exec vitest run`: 99 files / 534 tests
  pass.
- `pnpm --filter @workspace/backend eval`: 6 files / 123 tests pass.
- `pnpm build`: 4/4 tasks pass; `pnpm audit --prod`: no known vulnerabilities.
- Release dry-run is not applicable (no dependency, lockfile, native module or
  packaging change).

## Checklist

- [x] Typed, independent deps objects in send/continue/regenerate; no positional
      parameters left.
- [x] Container and test helpers updated; no dead dep remains in a use case.
- [x] `chatEngine` required at compile time (`@ts-expect-error` on the object
      missing it).
- [x] `tokenCalibration` remains optional and the guard is preserved.
- [x] `S140-N3-EQ` still pass with 0 diffs; `S141-N3-PROBE` pins the lower call
      count.
- [x] No changes to S138 context ratios, S139 tokenizer contracts or RAG.
- [x] No version bump, migration, export/import change or new dependency; the
      CHANGELOG entry stays under `[Unreleased]`.
- [x] Review is PASS with no blockers or majors; nit 1 was fixed in the test
      plan and nit 2 is informational/deferred.
- [ ] Push, open the PR and merge after approval and a green CI.

## Notes

- Branch `chore/S141-constructor-cleanup` on top of `9a62e01` (`master`).
- Slice PR only: it does not bump the version, tag or publish. Releases are
  batched separately.
