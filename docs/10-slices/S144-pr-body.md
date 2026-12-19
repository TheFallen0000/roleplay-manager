# S144 — PR body

**Título sugerido:** `feat(context): add section overrides and explicit threshold 80`

## Summary

Closes the two context-policy deferrals from S138. Conversations can now set
manual overrides for the memory, summary-output and summary-memory sections
(`null` = use policy, `0` = disable the section), which take precedence over the
conversation policy and are clamped with warnings instead of blocking chat. The
compaction threshold also stores an explicit flag, so an explicitly chosen 80 is
distinguishable from the legacy default and wins over the `fast`/`deep` policy
defaults (70/90), while older 80 values keep meaning "use policy".

The slice is additive and backwards-compatible: migration `0024_context_overrides`
only adds columns with a backfill, `EXPORT_SCHEMA_VERSION` stays at 1, and with no
overrides the plan and manifest are bit-identical to S138. There is no new
dependency, no `package.json`/lockfile change, no version bump and no release.

Contract: `docs/10-slices/S144-progress.md`. Test plan:
`docs/10-slices/S144-test-plan.md`. Review: `docs/10-slices/S144-review.md`.

## What changed

### Production

- `@workspace/shared/lib/context-policy`: `CONTEXT_OVERRIDE_LIMITS`,
  `clampContextOverride` (round + clamp), `hasExplicitCompactionThreshold`,
  `canonicalizeCompactionExplicit`, and `resolveContextBudget({ ..., overrides })`
  / `resolveEffectiveCompaction({ ..., compactionThresholdExplicit })`. The plan
  exposes `overrides` (`requested`/`applied`/`clipped`) only when an override is
  set, clipping `summaryOutput` then `memory` so the sum with the output reserve
  never exceeds the window; `summaryMemory` stays outside the window sum.
- Persistence: migration `0024_context_overrides` adds `memory_override`,
  `summary_output_override`, `summary_memory_override` and
  `compaction_threshold_explicit` (backfill `!= 80 → 1`) plus Drizzle schema,
  snapshot (restoring `memory_embeddings_memory_id_unique` so no unrelated drop
  slips in) and entity/repository support.
- Canonicalization `explicit=false ⇒ threshold=80` in the entity, settings use
  case, import and settings-template apply. The settings PATCH resolves the
  threshold/flag pair for legacy (`threshold` only), explicit flag only, both
  (flag wins) and reset (`explicit: false` ⇒ canonical `80/false`).
- Consumers (`memory-retrieval`, `context-compaction`, `context-compiler`,
  `generate-summary`) pass overrides/flag to the shared plan; no layer re-derives
  the arithmetic. Export/import, branches and settings templates propagate the
  four fields; exporting conversations also includes `definition` so the export
  is re-importable.
- API/DTO: `ConversationDetail`, `ConversationSettingsUpdate`, `ContextBudgetDTO`
  / manifest compaction and `ExportSettings` gain the additive fields without
  secrets; Zod validates the four PATCH fields against the shared limits.
- UI: new `context-overrides-card` (policy/manual toggle, per-field reset,
  accessible warnings), `use-historia-settings` state/diff, manifest policy vs
  manual/clipped indicators and en/es i18n; the card consumes effective props and
  `settings-panel` uses the shared `resolveContextBudget` for the policy default.

### Tests and evals

- Shared contract tests for limits, clamping, precedence/reset, clipping,
  unknown window, parity and explicit 80 in `fast`/`deep`.
- Migration `0024` test mirroring `0023` (columns, backfill, no rebuild).
- Entity, use case, route, repository, export/import, branch, template and
  consumer tests; `get-prompt-context.parity.test.ts` keeps a full manifest
  `toEqual` against the S138 baseline.
- New `context-overrides` eval covering parity, overrides, clipping, unknown
  window, precedence/reset, explicit 80, round-trip and canonical reset, with
  S136/S137 thresholds unchanged.
- Frontend tests for `context-overrides-card`, `use-historia-settings`,
  `settings-panel` and `context-manifest-view`.

### Docs

- Updated `S144-progress.md` (status, decisions, verification, review, deferred,
  commits), `S144-test-plan.md`, `S144-review.md`, this PR body and
  `CHANGELOG.md` under `[Unreleased]`.

## Contract and behavior notes

- Overrides are absolute tokens: `memory` 0–8192, `summaryOutput` 0–4096,
  `summaryMemory` 0–8192. Out-of-range values are rejected with 400 at the PATCH
  boundary; in-range values that do not fit the window are clamped and reported
  as `clipped: true` with a warning, never blocking the chat.
- `compactionThresholdExplicit: true` with value 80 wins in `fast`/`deep`
  (threshold 80, target 60). `false` canonicalizes to the pair `80/false`, which
  an S138 reader still interprets as "use policy".
- Legacy exports/rows (`compactionThreshold: 80`, no flag) derive `explicit: false`;
  `85` derives `true`. Export schema version stays at 1.
- Conversation-only exports now include `definition` (additive, needed for a
  re-importable round-trip); this is documented in `S144-progress.md` `Decisiones`.
- No version bump and no release; entries remain under `[Unreleased]`.

## Tests and verification

- `pnpm --filter @workspace/backend test`: 193 files / 1451 tests passed.
- `pnpm --filter @workspace/backend eval`: 7 files / 150 tests passed.
- `pnpm --filter @workspace/frontend exec vitest run`: 101 files / 564 tests passed.
- `pnpm check`: architecture 7/7; typecheck and lint 5/5 packages passed.
- `pnpm build`: 4/4 tasks passed (`Saved release 1.59.0`, `release.json` unchanged).
- `pnpm audit --prod`: no known vulnerabilities.
- Release dry-run: not applicable (no `package.json`/lockfile, dependency,
  packaging or native module changes). Release readiness report:
  `docs/10-slices/S144-release.md` (READY WITH NOTES → MERGED in `be622f2`).
- No manual browser session is recorded.

## Review

**PASS WITH NOTES** (`docs/10-slices/S144-review.md`, reviewer `slice-reviewer`,
2026-12-19). No blockers or majors. Non-blocking notes documented in
`S144-progress.md` `Deferred`: MINOR #1 (`Conversation.create` contract when the
explicit flag is omitted), MINOR #2 (conversation export includes `definition`),
NIT #3 (literal `80` in import), NIT #4 (`ExportSettingsSchema` intentionally
permissive), NIT #5 (`NaN` maps to min in `clampContextOverride`), NIT #6
(`settings-panel.tsx` at 496/500 lines using shared `resolveContextBudget`), NIT
#7 (trailing newline in `_journal.json`).

## Checklist

- [x] `pnpm check` passes locally (architecture, typecheck, lint).
- [x] Backend, frontend and eval suites pass.
- [x] Tests and evals added for overrides, explicit 80, migration, round-trip
      and UI.
- [x] Docs updated (`S144-progress.md`, `S144-test-plan.md`, `S144-review.md`,
      `S144-pr-body.md`, `CHANGELOG.md`).
- [x] Commits use the conventional style.
- [x] No version bump, new dependency or lockfile change; `EXPORT_SCHEMA_VERSION`
      stays at 1; entries remain under `[Unreleased]`.
- [x] `pnpm build` and `pnpm audit --prod` pass (`S144-release.md`).
- [x] CI `Checks` green on PR #185 (2m45s); squash merge `be622f2`.
- [x] Human approval for push/merge.
