# S145 — Release readiness

**Estado:** READY WITH NOTES (dry-run de release **PENDIENTE** de aprobación humana)
**Rama:** `chore/S145-nits`
**HEAD auditado:** `cd4d5bb` (`docs(slice): add S145 docs, review and PR body`)
**Base:** `master` en `b4468de` (`docs(slice): correct S144 closeout status (#187)`)
**Fecha:** 2026-12-19
**Alcance del informe:** auditoría local previa a push/PR/merge. No se hizo push,
no se lanzó el workflow de release, no se creó PR, tag ni release, y no se hizo
merge ni bump de versión. El dry-run de release queda como puerta humana
**PENDIENTE** (ver abajo); no se ha ejecutado ni marcado como pasado.

## Resultado de comandos

| Comando | Resultado | Resumen |
| --- | --- | --- |
| `pnpm check` | PASS | `check:arch` **7/7** (`Summary: 7/7 checks passed, 0 failure(s), 0 warning(s)`); typecheck **5/5** paquetes (`5 successful, 5 total`, 5 en caché); lint **5/5** paquetes (`5 successful, 5 total`, 5 en caché). Frontend `astro check`: 0 errores, 0 warnings, 2 hints preexistentes (`keyCode` en `message-input.tsx:79` y `execCommand` deprecado en `clipboard.ts:26`). Website `astro check`: 0 errores, 0 warnings, 0 hints. |
| `pnpm --filter @workspace/backend test` | PASS | **193 archivos / 1454 tests** passed (7,35 s). |
| `pnpm --filter @workspace/frontend exec vitest run` | PASS | **101 archivos / 564 tests** passed (20,41 s). Único aviso jsdom `Not implemented: navigation to another Document`, sin fallo. |
| `pnpm --filter @workspace/backend eval` | PASS | **7 archivos / 150 tests** passed (2,76 s); paridad con S144. |
| `pnpm build` | PASS | Turbo: **4 tareas correctas** (`4 successful, 4 total`, 1 en caché). Website cache hit con `Saved release 1.59.0`; advertencias preexistentes de Shiki/CSP y stub `@workspace/shared#build` (`no output files found`). No dejó archivos sucios. |
| `pnpm audit --prod` | PASS | `No known vulnerabilities found`. |
| `git diff --check` | PASS | Sin salida, exit 0; sin errores de whitespace. |
| `pnpm --filter @workspace/backend exec prettier --check "**/*.json"` | PASS | `Checking formatting... All matched files use Prettier code style!` (27 JSON del backend: `package.json`, `tsconfig.json` y los 25 de `meta/`). |

### Salida relevante

- Backend: `Test Files 193 passed (193)` / `Tests 1454 passed (1454)`.
- Frontend: `Test Files 101 passed (101)` / `Tests 564 passed (564)`.
- Eval: `Test Files 7 passed (7)` / `Tests 150 passed (150)`.
- Build: `Tasks: 4 successful, 4 total`; website `Saved release 1.59.0 ...`.
- Audit: `No known vulnerabilities found`.

## Estado del árbol y archivos generados

- `git status --short --branch` **después** de todos los checks y del build:
  `## chore/S145-nits` (árbol de trabajo limpio).
- No hubo archivos sucios por los checks ni por `pnpm build`.
  `packages/website/src/data/release.json` **no quedó modificado** (el snapshot
  versionado ya coincide con `1.59.0`); no hay nada que restaurar ni que dejar
  sucio para el orquestador.
- La rama sigue siendo solo local (sin tracking/upstream); no se ha hecho push.

## Release dry-run

**PENDIENTE de aprobación humana.** El diff toca
`packages/backend/package.json` (solo el script `format`, sin cambio de versión
ni de dependencias), lo que según `AGENTS.md`/slice-workflow activa la regla de
release-readiness: hace falta aprobación humana del push y ejecutar el dry-run
de release en la rama, esperando los cinco targets (`win-x64`, `linux-x64`,
`linux-arm64`, `mac-arm64`, `mac-x64`).

La rama **no está pusheada** y el push no está aprobado; por tanto **no se ha
lanzado** el workflow. Comandos exactos a ejecutar una vez aprobados el push y
el dry-run:

```sh
gh workflow run release.yml --repo TheFallen0000/roleplay-manager --ref chore/S145-nits -f publish=false
```

Después, localizar el run y vigilarlo:

```sh
gh run list --repo TheFallen0000/roleplay-manager --workflow release.yml --branch chore/S145-nits
gh run watch <run-id> --repo TheFallen0000/roleplay-manager
```

Debe completarse con los cinco targets: `win-x64`, `linux-x64`, `linux-arm64`,
`mac-arm64` y `mac-x64`. Estado: **no ejecutado / no pasado todavía**.

## Comprobaciones de alcance

| Comprobación | Resultado | Evidencia |
| --- | --- | --- |
| Sin bump de versión | PASS | `package.json` raíz sigue en `"version": "1.59.0"`; `package.json` raíz ausente del diff `master...HEAD`; `git describe --tags --abbrev=0` → `v1.59.0`; `git tag --points-at HEAD` vacío. |
| Único cambio de `package.json` | PASS | Solo `packages/backend/package.json`: `"format": "prettier --write \"**/*.{ts,tsx}\""` → `"prettier --write \"**/*.{ts,tsx,json}\""`. Sin cambios de versión, scripts restantes ni dependencias. |
| Sin dependencias/lockfile/workspace | PASS | `git diff --name-only master...HEAD -- '*package.json' pnpm-lock.yaml pnpm-workspace.yaml` solo devuelve `packages/backend/package.json`; sin `pnpm-lock.yaml` ni `pnpm-workspace.yaml`. |
| Sin migraciones/SQL nuevos ni cambios de esquema | PASS | `git diff --name-only master...HEAD -- '*.sql'` vacío; solo los 25 JSON de `meta/` cambian. |
| `EXPORT_SCHEMA_VERSION` sin cambios | PASS | Sigue en `1` (`packages/shared/src/types/export.ts:9`); `PLAYER_CHARACTER_EXPORT_SCHEMA_VERSION = 1` (`:192`); archivo ausente del diff. |
| JSON de migraciones: solo whitespace, semántica idéntica | PASS | Comparación `JSON.stringify(JSON.parse(...))` contra `master` de los 25 JSON de `meta/`: `files 25 semanticDiffs 0`. `_journal.json` solo gana el newline final (`1` añadido / `1` borrado). `prettier --check "**/*.json"` pasa. |
| Sin reformateo TS/TSX ajeno | PASS | Los 11 archivos TS/TSX tocados corresponden a los cambios funcionales/de tests/hook de la slice; ningún archivo TS/TSX reformateado por Prettier (drift preexistente de ~420 archivos queda fuera de alcance). |
| `CHANGELOG.md` sin tocar | PASS | `git diff --name-only master...HEAD -- CHANGELOG.md` vacío; sin entrada `[Unreleased]` por decisión aprobada del RFC. |
| Sin módulos nativos/packaging/workflows | PASS | Sin cambios en `build.mjs`, `scripts/package.mjs`, `.github/workflows/*`, `*.node`, `*.gyp` ni empaquetado. |
| Tamaños frontend | PASS | `settings-panel.tsx` **416** líneas; `use-model-settings.ts` **154** líneas (límite 500). |
| Review | PASS | `docs/10-slices/S145-review.md`: **PASS**, 0 BLOCKER, 0 MAJOR, 0 MINOR; 3 NITs documentados (desviación beneficiosa del retorno de `buildUpdate`, redacción del comentario aprobada en RFC y comentario preexistente `context-policy.ts:300-302`). |
| Secretos | PASS | Sin credenciales, tokens ni claves nuevas en el diff; solo cambios de código/tests/docs y formato JSON. |

## Diff y commits de la slice

`git diff --stat master...HEAD`: **40 archivos**, **+2058 / -2736** (25 JSON de
`meta/` reformateados + 11 TS/TSX + `packages/backend/package.json` + 3 docs de
slice).

Commits (`git log --oneline master..HEAD`):

1. `609cf2b` `test(backend): add S145 red and contract tests`
2. `8e6e763` `fix(backend): collapse coalesced reindex defer into a single run`
3. `310d03a` `refactor(backend): use default compaction constant for legacy 80`
4. `4c7617c` `docs(backend): document settings import and conversation canonical contracts`
5. `48a9601` `refactor(shared): make clampContextOverride non-finite mapping explicit`
6. `e03aa47` `chore(backend): format migration JSON in backend format script`
7. `705e759` `refactor(frontend): extract use-model-settings from settings panel`
8. `cd4d5bb` `docs(slice): add S145 docs, review and PR body`

## PR body: completitud y discrepancias

`docs/10-slices/S145-pr-body.md` es coherente con el diff real y los recuentos
verificados (backend 193/1454, frontend 101/564, eval 7/150, build 4/4, audit
limpio, 25 JSON con 0 diffs semánticos, `settings-panel.tsx` 496 → 416). Notas
menores, sin bloqueo:

1. El body y `S145-progress.md` aún listan `pnpm build` y `pnpm audit --prod`
   como pendientes de la etapa `slice-release`; en esta auditoría ambos ya
   quedaron **PASS**. El dry-run de release sí sigue pendiente de aprobación
   humana.
2. `S145-progress.md` (cierre) dice que el commit de docs/PR body queda
   pendiente de crear; ese commit ya existe (`cd4d5bb`) y el árbol está limpio.
   Son notas de documentación, no afectan a release readiness local.
3. El body indica correctamente que no hay bump/CHANGELOG/dependencias/
   migraciones/`EXPORT_SCHEMA_VERSION` y que el formato completo de TS/TSX del
   backend queda fuera de alcance.

## Criterios de aceptación

- **Locales:** `pnpm check`, tests backend/frontend, eval, `pnpm build`,
  `pnpm audit --prod`, `git diff --check` y `prettier --check "**/*.json"` en
  verde; paridad de evaluaciones 7/150; sin bump/dependencias/CHANGELOG/
  migraciones/`EXPORT_SCHEMA_VERSION`.
- **Dry-run de release:** **PENDIENTE** de aprobación humana para push y
  dispatch; no marcado como pasado.
- **PR/merge:** pendientes de aprobación humana; el slice no hace bump, tag,
  release ni publish.

## Puertas humanas abiertas

- [ ] Aprobación humana del **push** de `chore/S145-nits`.
- [ ] Aprobación humana y ejecución del **dry-run de release** en la rama
      (`gh workflow run release.yml --repo TheFallen0000/roleplay-manager --ref chore/S145-nits -f publish=false`),
      esperando los cinco targets (`win-x64`, `linux-x64`, `linux-arm64`,
      `mac-arm64`, `mac-x64`).
- [ ] Aprobación para abrir/actualizar el PR y para el **merge**.
- [ ] CI `Checks` verde en el PR.
- [ ] **Squash merge** y borrado de la rama.
- **No aplica en esta slice:** bump de versión, tag, release o publish; el
  lote de release se prepara aparte.

## Conclusión

**READY WITH NOTES (auditoría local).** Todos los checks locales pasan y el
alcance está contenido: solo cambia el script `format` de
`packages/backend/package.json` (sin versión ni dependencias), 25 JSON de
migraciones con semántica idéntica, cambios funcionales acotados y docs; raíz
en `1.59.0`; `CHANGELOG.md` intacto; árbol limpio tras el build. Queda
**PENDIENTE** la aprobación humana del push y el dry-run de release en la rama
(cinco targets), seguido de PR, CI y squash merge. No se creó tag ni release, no
se hizo bump ni publish.
