# S147 — Review

**Estado:** PASS WITH NOTES
**Revisor:** slice-reviewer
**Fecha:** 2026-12-19

## Hallazgos

### Summary of what I checked

- **RFC** (`S147-progress.md`): read in full — Problema, Restricciones, Opciones, Decisión (5 confirmed decisions), Plan de eval, Criterios de aceptación, Red tests.
- **Production change**: `embedding-target-locality.ts:15-26` (`parseHostname`). Traced both old and new logic by hand and re-verified the WHATWG URL parsing behavior empirically against ~45 inputs (local IPv4/IPv6, hostnames, explicit schemes, scheme-less `host:port`, userinfo, paths, non-http schemes, single-slash/no-slash malformed schemes, whitespace, casing, empty/null/undefined).
- **All 4 test files** and their exact diffs; traced every new assertion against the production code (`reindex-memory-embeddings.use-case.ts`, `memory-embedding.service.ts`, `embedding-config.ts`, `get-embedding-config.use-case.ts`, `shared/embedding-guardrails.ts`).
- **Acceptance criteria**: verified each checklist item against the diff (coverage tests #1–#3, NIT matrix #4, `[::1]:11434` stays local, no S136–S146 contract change, determinism, no CHANGELOG/deps/migrations/bump).
- **Scope**: confirmed the diff touches exactly 6 files — 1 production function + 4 test files + the slice doc. No `package.json`, lockfile, migration, or `CHANGELOG.md`.

### Nit — malformed single-slash / no-slash scheme URLs now classify `remote` (was `local`)

`packages/backend/src/application/services/embedding/embedding-target-locality.ts:20`

The new `trimmed.includes("://")` heuristic prepends `http://` to anything without an explicit `://`. The WHATWG URL parser auto-corrects `http:/localhost:11434` and `http:localhost:11434` (single or missing slash) to `http://localhost:11434/`. The old code's first `new URL(trimmed)` attempt exploited that auto-correction and returned `localhost`; the new code sees no `://`, prepends again, and yields hostname `"http"` → `remote`.

Empirically confirmed: `http:/localhost:11434` → old `"localhost"` (local), new `"http"` (remote); same for `http:localhost:11434` and the `.local`/`.ts.net` equivalents.

Impact assessment:
- **Direction is conservative/safe** — `remote` is never *less* cautious, and `remote`→`local` never happens for a genuinely remote host (I enumerated the full flip set: only `localhost`/`.localhost`/`.local`/`.ts.net`/`tailscale`/local-IP hosts with a numeric port flip, all genuinely local).
- **Not reachable** by real configured base URLs (adapters `fetch(\`${baseUrl}/api/embed\`)` and a single-slash URL fails).
- **Not in the RFC's enumerated matrix**, which lists `http://localhost:11434` and scheme-less `host:port` but not `http:/` / `http:` forms.

No action required; flagging so the behavior change is conscious. This is consistent with the RFC's "unknown inputs → remote" principle.

### Nit — `parseEmbeddingRemoteReindexLimit` matrix omits exact clamp-boundary pass-through

`packages/backend/src/application/use-cases/memory/get-embedding-config.use-case.test.ts:399-410`

The matrix covers default, corrupt, clamp-low (`0`, `-5`→1), clamp-high (`999999`→10000), and mid-range pass-through (`350`). It does not exercise the exact boundaries `"1"`→1 and `"10000"`→10000. This fully satisfies acceptance criterion #3 (which only requires "default / corrupt / clamp 1..10000 / válido") and is *more* thorough than the existing `maxAttempts` coverage, so it's purely a nice-to-have.

### What I confirmed is correct (no findings)

1. **`parseHostname` correctness/security**: conservative for all invented inputs — userinfo (`user:pass@evil.com` → remote, `evil.com@localhost` → genuinely local), non-http schemes (`mailto:`, `javascript:`, `foo://`, `file:///`) stay remote or unchanged, garbage/`foo:bar`/`abc:def` → null → remote. No path introduces a remote→local misclassification of a real remote host. The removed `://`-branch fallback was dead code with no classification impact.
2. **Reindex test #1** (`reindex-memory-embeddings.use-case.test.ts:660-683`) traces exactly to `{ indexed: 0, failed: 16, missing: 20, limitReached: true }`, 1 `embedTexts` call, and `indexed+failed ≤ 16`. Meaningful, non-vacuous.
3. **`shouldStop`-during-sleep test #2** (`memory-embedding.service.test.ts:775-800`) genuinely exercises `memory-embedding.service.ts:137` (the pre-sleep check at `:125` stays false, the flag flips inside the injected `sleep`, post-sleep check aborts). No real timers/network; deterministic.
4. **Parser test #3** mirrors and exceeds the `maxAttempts` matrix; placement is reasonable and matches the RFC's documented decision (the pure function is the only unit-testable surface since `resolveEmbeddingConfig` doesn't read the key; end-to-end DTO coverage of default/`350` already exists at `get-embedding-config.use-case.test.ts:165,216,241,262`).
5. **NIT #4 matrix** (`embedding-target-locality.test.ts:84-100`) matches the RFC's target table; `[::1]:11434` → local (traced through `isLocalIpv6("[::1]")`), `example.com:443`/`""`/`null`/`undefined` → remote; no S146 classification regressions (all pre-existing cases unchanged).
6. **Architecture/scope**: production change is a pure function in `application/services`, no infra/container/port imports; hexagon intact. Tests are deterministic, no privacy leaks, style consistent with the S146 suite.

### Verdict

`PASS WITH NOTES`

(No blockers or majors. The two notes are a safe-direction behavioral edge on malformed URLs and an optional boundary-pass-through addition; neither requires action before merge.)
