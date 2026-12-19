# S144 — Release readiness

**Estado:** MERGED (auditoría READY WITH NOTES)
**Rama:** `feat/S144-context-ux`
**HEAD auditado:** `c6a80b0` (`feat(context): add section overrides and explicit threshold 80`)
**Base:** `master` (commits de la slice: `5698fcd` test, `c6a80b0` feat)
**Merge:** `be622f2` (PR #185) el 2026-12-19; cierre docs `8809949` (PR #186)
**Fecha:** 2026-12-19
**Alcance del informe:** auditoría previa a push/PR/merge. No hizo push, merge,
tag, bump ni publish; los cambios documentales (`CHANGELOG.md` y `S144-*.md`)
estaban sin commitear al auditar y se commitearon en `135d64c`. El estado final
se actualizó después de los PR #185 y #186.

## Resultado de comandos

| Comando | Resultado | Resumen |
| --- | --- | --- |
| `pnpm check` | PASS | `check:arch` **7/7** (`Summary: 7/7 checks passed, 0 failure(s), 0 warning(s)`); typecheck **5/5** paquetes (`5 successful, 5 total`, 5 en caché); lint **5/5** paquetes (`5 successful, 5 total`, 5 en caché). Frontend `astro check`: 0 errores, 0 warnings, 2 hints preexistentes (`keyCode` y `execCommand` deprecados). Website `astro check`: 0 errores, 0 warnings, 0 hints. |
| `pnpm --filter @workspace/backend test` | PASS | **193 archivos / 1451 tests** passed (7,67 s). Incluye migración 0024, overrides, canonicalización, rutas, consumidores, export/import/branch/template y paridad S138. |
| `pnpm --filter @workspace/backend eval` | PASS | **7 archivos / 150 tests** passed (1,67 s). Incluye `context-overrides.eval.test.ts`; umbrales S136/S137 intactos. |
| `pnpm --filter @workspace/frontend exec vitest run` | PASS | **101 archivos / 564 tests** passed (19,11 s). Incluye `context-overrides-card`, `use-historia-settings`, `settings-panel`, `context-manifest-view`; solo el aviso jsdom `Not implemented: navigation to another Document` sin fallo. |
| `pnpm build` | PASS | Turbo: **4 tareas correctas** (`4 successful, 4 total`, 1 en caché). Backend, frontend, shared y website construyen. Website loguea `Saved release 1.59.0` y advertencias preexistentes (Shiki/CSP, stub de `@workspace/shared#build`). |
| `pnpm audit --prod` | PASS | `No known vulnerabilities found`. |
| `git diff --check` | PASS | Sin salida, exit 0; sin errores de whitespace. |

### Salida relevante

- Backend: `Test Files 193 passed (193)` / `Tests 1451 passed (1451)`.
- Eval: `Test Files 7 passed (7)` / `Tests 150 passed (150)`.
- Frontend: `Test Files 101 passed (101)` / `Tests 564 passed (564)`.
- Build: `Tasks: 4 successful, 4 total`; `@workspace/website:build` → `Saved release 1.59.0`.
- Audit: sin vulnerabilidades conocidas.

## Estado del árbol y archivos generados

`git status --short` **después** de `pnpm build`:

```
 M CHANGELOG.md
?? docs/10-slices/S144-pr-body.md
?? docs/10-slices/S144-progress.md
?? docs/10-slices/S144-review.md
?? docs/10-slices/S144-test-plan.md
```

- No hay cambios inesperados de código. El build ejecutó `scripts/fetch-release.mjs`
  (`Saved release 1.59.0`) pero `packages/website/src/data/release.json` **no quedó
  modificado** (`git diff --stat` vacío): el snapshot versionado ya coincide con
  `1.59.0`. No hay archivo generado sucio que restaurar.
- `CHANGELOG.md` modificado y los cuatro documentos de slice estaban pendientes de
  commit; `docs/10-slices/S144-release.md` (este informe) se añadía como untracked.
- **Resuelto:** `CHANGELOG.md` y los documentos de slice se commitearon en
  `135d64c`, se mergearon en `be622f2` (PR #185) y el cierre documental quedó en
  `8809949` (PR #186).

## Release dry-run

**No aplica.** El diff de la slice no toca `package.json`, `pnpm-lock.yaml`,
`pnpm-workspace.yaml`, empaquetado, workflows de release ni módulos nativos. No
hay que lanzar:

```sh
gh workflow run release.yml --repo TheFallen0000/roleplay-manager --ref feat/S144-context-ux -f publish=false
```

No se ha lanzado ningún workflow ni consultado ningún run de release.

## Comprobaciones de alcance

| Comprobación | Resultado | Evidencia |
| --- | --- | --- |
| Sin bump de versión | PASS | `package.json` raíz sigue en `1.59.0`; ausente del diff `master...HEAD`. `git describe --tags --abbrev=0` → `v1.59.0`. |
| Sin `package.json`/lockfile/workspace | PASS | `git diff --name-only master...HEAD` no incluye `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `packages/backend/build.mjs`, `scripts/package.mjs` ni `.github/workflows/release.yml`. |
| Sin módulos nativos ni packaging | PASS | Sin cambios en build/package/workflows; sin dependencias nuevas. |
| `EXPORT_SCHEMA_VERSION` sin cambios | PASS | Sigue en `1` en `packages/shared/src/types/export.ts` (`export const EXPORT_SCHEMA_VERSION = 1`). |
| Migración 0024 aditiva | PASS | `0024_context_overrides.sql`: solo 4 `ALTER TABLE ... ADD` y un `UPDATE` de backfill (`compaction_threshold_explicit = 1 WHERE compaction_threshold IS NOT NULL AND compaction_threshold != 80`); sin `DROP`/rebuild. `meta/0024_snapshot.json` presente con las 4 columnas y `meta/_journal.json` registra `idx: 24` (`0024_context_overrides`). |
| `CHANGELOG.md` | PASS | Entrada `**Context**` en inglés bajo `## [Unreleased]` → `### Added`; sin bump ni sección de versión nueva. |
| Secretos | PASS | La slice solo añade números/booleanos a DTOs y config; no hay claves ni tokens nuevos. |
| Tests/eval | PASS | Backend 193/1451, eval 7/150, frontend 101/564; todos verdes. |

## Criterios de aceptación

- **Criterios de contrato, persistencia, API, UI, paridad, eval y CHANGELOG:**
  marcados `[x]` en `docs/10-slices/S144-progress.md` y coherentes con el diff y
  la evidencia de tests/eval/build/audit.
- **Criterio de checks (`S144-progress.md:516`):** marcado `[x]`; `pnpm check`,
  tests backend/frontend, eval, `pnpm build` y `pnpm audit --prod` quedaron en
  verde en esta auditoría y en la CI del PR #185.
- **`S144-pr-body.md`:** todos los ítems marcados `[x]`, incluida la aprobación
  humana; la CI `Checks` del PR #185 pasó y el merge fue squash en `be622f2`.
- **Release/bump:** fuera de alcance; sin bump ni release.

## Review y deuda

`docs/10-slices/S144-review.md`: **PASS WITH NOTES**, sin BLOCKER ni MAJOR. Notas
no bloqueantes documentadas en `S144-progress.md` (`Deferred`):

- MINOR #1: contrato de `Conversation.create` (flag omitido ⇒ `false` y
  canonicaliza no-80 a `80/false`).
- MINOR #2: el export de conversaciones incluye `definition` (aditivo, necesario
  para round-trip re-importable).
- NIT #3–#7: literal `80` en `import-character`, `ExportSettingsSchema` permisivo
  a propósito, `NaN → min` en `clampContextOverride`, `settings-panel.tsx` en
  496/500 líneas, newline final de `_journal.json`.

Ninguna afecta a release readiness ni requiere cambios antes de push/merge.

## Riesgos y notas

- `pnpm check` reutilizó caché de Turbo en typecheck y lint (5/5 en cada uno);
  `check:arch` corrió en vivo (7/7). Los tests, eval y build sí ejecutaron.
- `release.json` no quedó sucio tras el build; no hay nada que restaurar.
- Los cambios documentales (`CHANGELOG.md`, `S144-*.md`) se commitearon en
  `135d64c` y se mergearon en `be622f2` (PR #185); el cierre quedó en `8809949`.
- Sin dry-run de release: no cambia `package.json`, lockfile, dependencias,
  empaquetado ni módulos nativos.
- No se creó tag, release ni bump; entradas bajo `[Unreleased]` para el próximo
  lote.

## Conclusión

**READY WITH NOTES → MERGED.** Todos los checks de release pasan (arquitectura
7/7, typecheck/lint 5/5, backend 193/1451, eval 7/150, frontend 101/564, build
4/4, audit limpio, `git diff --check` limpio), el alcance está contenido y no
aplica el dry-run de release. El PR #185 se mergeó en `be622f2` el 2026-12-19
con CI verde (2m45s); el cierre documental está en `8809949` (PR #186). No se
creó tag, release ni bump de versión.
