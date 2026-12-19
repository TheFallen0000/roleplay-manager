# S145 — Review

**Estado:** PASS
**Revisor:** slice-reviewer
**Fecha:** 2026-12-19

## Hallazgos

The implementation faithfully matches the approved RFC. The coalesce fix is correct, all five constants were converted, the two new comments are accurate and English, the `clampContextOverride` rewrite is bit-identical, the frontend extraction is behaviorally identical, and the JSON reformatting is whitespace-only. No blockers, no majors.

### BLOCKER

Ninguno.

### MAJOR

Ninguno.

### MINOR

Ninguno.

### NIT

1. **`use-model-settings.ts:87-92` — `buildUpdate` return type deviates from the RFC's proposed API.** The RFC (S145-progress.md:317) proposes `buildUpdate: () => { settings; blocked: boolean }`. The implementation returns `blocked: BlockedByContextWindow | null` (`{ maxTokens; window } | null`, see `use-model-settings.ts:11-14,16-19,92`). This is a *beneficial* deviation — it is the only way the `toast.error(t("settings.compactionMaxTokensBlocked", { ...blocked }))` can stay in the panel (`settings-panel.tsx:170-173`) while `nextMaxTokens`/`window` live inside the hook, so the RFC's own "toast stays in the panel" constraint is satisfied without duplicated arithmetic. Not a defect, but the slice doc's `## Decisiones` section is still marked "Pendiente" and should record this signature change vs. the literal proposal.

2. **`context-policy.ts:101-103` — "every caller guards null first" is slightly imprecise.** The parameter is typed `number` (not `number | null`); the "guards" are `null`/`undefined` checks at the entity/use-case layer, not null reaching this helper. This is verbatim the RFC-approved wording (S145-progress.md:274-277) and harmless — flagged only for completeness, no change required.

3. **Pre-existing (out of scope, not introduced here):** `context-policy.ts:300-302` documents `canonicalizeCompactionExplicit` as storing the "legacy 80/true shape" while the new `Conversation.create` JSDoc (`conversation.entity.ts:84-88`) correctly says "80/false" (and the code returns `explicit: false`, line 317). The two comments read inconsistently, but the older one predates this slice and is untouched; noting for a future cleanup pass only.

## Verificado — sin hallazgos

**S143 coalesce fix (`memory-embedding-reindex.service.ts:147-181`)**
- The collapse (clearing `stopRequested` **and** `rerunRequested` in the `if (!this.cancelled)` branch, lines 160-163) is correct for every scenario I traced:
  - *Two `schedule()` during defer* → single run; the deferred `executeRun` reads latest `resolveConfig`, so the coalesced rerun was genuinely redundant.
  - *`schedule()` during the active loop after defer* → unchanged path (`rerunRequested` set post-defer, `do/while` second run still happens), pinned by "runNow waits for an active run and for its pending rerun" (`...test.ts:475-495`).
  - *`cancel()` during defer* → `cancelled=true` skips the branch, `stopRequested` stays `true`, first `executeRun` cuts via `shouldStop()`; byte-identical to before.
  - *`resumeOnStartup()` during defer* → hits `if (this.activeRun)` (line 115) and only marks rerun+stop; collapse is correct and the `interrupted` code is unaffected (only set in the non-activeRun path).
  - *`runNow()`/`whenIdle()`/single-flight/`finally`* → `activeRun` shared/cleared once; `runNow()` now resolves the single real result (the intended, documented change).
- `stopRequested` can only be `true` in the `!cancelled` branch via `schedule()`/`resumeOnStartup()` (both also set `rerunRequested=true`), so clearing both is safe; no orphaned `stopRequested`.
- New/updated tests genuinely pin the behavior: `collapses a coalesced schedule during the defer into a single run` (`:249-273`) asserts 1 call and `completed` retains `indexed: 4, missing: 2` (kills zero-overwrite); M3b (`:201-247`) asserts `firstShouldStop === false` (proves `stopRequested` cleared) and 1 call; the coalesce test (`:275-302`) asserts 1 call + `maxActive === 1`. The second `mockImplementationOnce` removals are correct (no longer consumed). No M3/N1/N2/N3/N4/NN1 tests were edited.

**NIT #3 constants** — all 5 literals converted, zero remaining `80` in the two files (grep-confirmed): `import-character.use-case.ts:381,385`; `drizzle-conversation.repository.ts:52,240,253`. Imports of `DEFAULT_COMPACTION_THRESHOLD` added to both. Tests/evals keep their `80` literals untouched.

**NIT #4 comment + route test** — comment (`character.routes.ts:153-155`) accurately explains why `ExportSettingsSchema` (used by `ApplySettingsTemplateSchema.partial()`, line 179) is permissive; clamp confirmed in `apply-settings-template.use-case.ts:216-237`. New test (`character-settings-imports.routes.test.ts:70-97`) posts `memoryOverride: 99999` + `summaryOutputOverride: 4096.7`, asserts 200 and that `execute` receives the settings intact; no schema hardening.

**NIT #5** — `clampContextOverride` rewrite (`context-policy.ts:100-105`) is bit-identical for all inputs: `NaN→min`, `+Infinity→max`, `-Infinity→min`, finite→`Math.round`+clamp. Three asserts added (`context-overrides.test.ts:38-42`) exactly per RFC; `CONTEXT_OVERRIDE_LIMITS.memory = {0, 8192}` confirmed.

**NIT #6 extraction** — full behavior parity verified field-by-field: initial state, `saved*` comparisons, `isDefaults`/`hasChanges`, `reset()` (6 fields, no `modelUpdate` reset — same as before), `buildUpdate` ordering (`setMaxTokens(nextMaxTokens)` before the blocked check, then early return), blocked condition `window !== null && nextMaxTokens >= window`, toast params `{ ...blocked }` ≡ `{ maxTokens, window }`, `stopSequences.split(",").map(trim).filter(Boolean)`, provider fallback `?? "ollama"`. `clampOutputTokens` only in the hook (grep-confirmed); JSX wiring complete (`settings-panel.tsx:343-349`); `policyPlan`/`policyCompactionThreshold` still use `resolveContextBudget`/`getContextPolicy` (`:113-114`). `settings-panel.tsx` 416 lines, `use-model-settings.ts` 154 lines; feature-local, no dead files, no cross-feature imports, `settings-panel.test.tsx` unedited.

**NIT #7 format** — `package.json:12` adds `json` to the format glob (only change in that file). Exactly 25 meta JSONs reformatted (24 snapshots + `_journal.json`), all changes are Prettier array-collapsing/indentation — no key/value/order changes (verified via `git diff -w` hunks and the orchestrator's 0-semantic-diff result). `_journal.json` gains the trailing newline only. No TS/TSX reformatted, no other-package/root JSON, no lockfile/version/dependency changes. Backend has exactly 27 JSONs (package.json + tsconfig.json already clean + 25 meta), so `prettier --check "**/*.json"` is satisfied.

**MINOR #1/#2** — `Conversation.create` JSDoc (`conversation.entity.ts:84-88`) matches `canonicalizeCompactionExplicit` behavior (returns `{ threshold: DEFAULT_COMPACTION_THRESHOLD, explicit: false }` when explicit≠true). MINOR #2 correctly untouched (already commented).

**Scope/architecture** — no CHANGELOG entry, no version bump, no new deps/migration/schema/`EXPORT_SCHEMA_VERSION`/DTO changes; only the slice doc is untracked (`git status`). `shared/` stays pure (only `context-policy.ts` touched, no React/DB imports). No re-opening of S142/S143/S144 functionality.

## Requerido antes de docs/release

- Nothing blocking. Before docs/release, record in the still-pending `## Decisiones` section the `buildUpdate` return-type refinement (NIT #1) and the exact JSON-diff scope, and carry the PR note that the full `pnpm --filter @workspace/backend format` is out of scope (the pre-existing ~420-file TS/TSX Prettier drift) — per the RFC's `## Riesgos`. The release dry-run for the `package.json` change remains a human gate as documented.
