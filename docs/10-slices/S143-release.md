# S143 — Release readiness

**Estado:** READY WITH NOTES (auditoría de release; pendiente aprobación humana y merge)
**Rama:** `chore/S143-debt-and-deps`
**HEAD auditado:** `c12bf41` (`docs(slice): update S143 docs and changelog`)
**Base:** `master` en `7514783`
**Fecha:** 2026-12-14
**Alcance del informe:** auditoría previa al merge. No hizo push, merge, tag, bump
ni publish; no se lanzó CI ni ningún workflow de release.

## Resultado de comandos

| Comando | Resultado | Resumen |
| --- | --- | --- |
| `pnpm check` | PASS | Arquitectura **7/7**; typecheck **5/5** paquetes; lint **5/5** paquetes. Frontend `astro check`: 0 errores, 0 warnings, 2 hints preexistentes (`keyCode` y `execCommand` deprecados). Website `astro check`: 0 errores, 0 warnings, 0 hints. |
| `pnpm --filter @workspace/backend test` | PASS | **191 archivos / 1395 tests** passed (12,69 s). |
| `pnpm --filter @workspace/frontend exec vitest run` | PASS | **99 archivos / 550 tests** passed (21,41 s). |
| `pnpm --filter @workspace/backend eval` | PASS | **6 archivos / 124 tests** passed (3,73 s). Umbrales S136/S137 intactos. |
| `pnpm build` | PASS | Turbo: **4 tareas correctas** (0 en caché). Backend, frontend, shared y website construyen. Reescribió `packages/website/src/data/release.json` (ver abajo). |
| `pnpm audit --prod` | PASS | `No known vulnerabilities found`. |
| `git diff --check` | PASS | Sin salida, sin errores de whitespace. |

### Salida relevante

- `pnpm check`: `Summary: 7/7 checks passed, 0 failure(s), 0 warning(s)`;
  `Tasks: 5 successful, 5 total` tanto en typecheck como en lint (4 en caché en
  cada uno).
- Backend: `Test Files 191 passed (191)` / `Tests 1395 passed (1395)`.
- Frontend: `Test Files 99 passed (99)` / `Tests 550 passed (550)`.
- Eval: `Test Files 6 passed (6)` / `Tests 124 passed (124)`.
- Build: `Tasks: 4 successful, 4 total`; advertencias no bloqueantes:
  `no output files found for task @workspace/shared#build` (stub preexistente) y
  aviso de Shiki/CSP en frontend y website (preexistente).
- Audit: sin vulnerabilidades conocidas.
- `git diff --check`: sin errores tampoco sobre el árbol de trabajo.

## Estado del árbol y archivos generados

- `git status --short` **antes** de `pnpm build`: limpio.
- `git status --short` **después** de `pnpm build`:
  `M packages/website/src/data/release.json`.
- El snapshot versionado de `release.json` contenía la release `1.58.1`; el
  build ejecutó `node scripts/fetch-release.mjs` y registró
  `Saved release 1.59.0 ...` (24 inserciones / 24 borrados; 48 líneas). Se dejó
  **sucio** a propósito, sin restaurar, para que el orquestador lo devuelva a su
  estado versionado antes de commit/merge.

## Release dry-run

**No aplica.** El diff `master...HEAD` no toca empaquetado, `package.json`,
`pnpm-lock.yaml`, `pnpm-workspace.yaml`, módulos nativos (`*.node`, `*.gyp`),
workflows de release ni `packages/backend/build.mjs`. Por tanto no hay que
lanzar:

```sh
gh workflow run release.yml --repo TheFallen0000/roleplay-manager --ref chore/S143-debt-and-deps -f publish=false
```

No se ha lanzado ningún workflow ni se ha consultado un run de release.

## Comprobaciones de alcance

| Comprobación | Resultado | Evidencia |
| --- | --- | --- |
| Sin bump de versión | PASS | `package.json` raíz sigue en `1.59.0`; no está en el diff. |
| Sin `package.json`/lockfile/workspace | PASS | `git diff --name-only master...HEAD` devuelve 9 archivos, ninguno de ellos. |
| Sin migración | PASS | `git diff --name-only master...HEAD -- packages/backend/src/infrastructure/database` no devuelve archivos. |
| Sin módulos nativos ni packaging | PASS | Sin `*.node`, `*.gyp`, `build.mjs`, `scripts/package.mjs` ni workflows en el diff. |
| `EXPORT_SCHEMA_VERSION` sin cambios | PASS | Sigue en `1` en `packages/shared/src/types/export.ts`, ausente del diff. |
| Sin dependencias nuevas | PASS | Sin cambios en `package.json`, `pnpm-lock.yaml` ni `pnpm-workspace.yaml`. |
| Umbrales S136/S137 y `countStatus` del send | PASS | `conversation-context-loader.service.ts` y la lógica de retrieval ausentes del diff; eval de regresión verde. |
| Sin secretos/API keys reales | PASS | `grep` de patrones (`sk-…`, `ghp_…`, `AKIA…`, claves privadas, `xox…`, `Bearer …`) solo encuentra sentinels de test (`sk-secret-value`, `sk-global-secret`); nada en producción. |
| Sin release/tag creado por el slice | PASS | `git describe --tags --abbrev=0` → `v1.59.0`; ningún tag apunta a `HEAD`; commits del slice son `docs`/`test`/`fix`, sin `release:`. |
| CHANGELOG solo bajo `[Unreleased]` en inglés | PASS | Única entrada nueva: 5 líneas bajo `### Fixed` dentro de `## [Unreleased]`, en inglés; no se toca la sección `[1.59.0]`. |

## Criterios de aceptación

- **M3, N1, N2, N3, N4, NN1, diferidos, regresión y CHANGELOG:** todos marcados
  `[x]` en `docs/10-slices/S143-progress.md` y confirmados por el diff, los tests
  y el eval.
- **Criterio de checks (línea 236 de `S143-progress.md`):** el checkbox sigue
  `[ ]` porque `pnpm build` y `pnpm audit --prod` estaban pendientes de esta
  auditoría. Ambos pasan aquí, junto con `pnpm check`, tests backend/frontend y
  `pnpm eval`; el criterio queda satisfecho técnicamente. No se editó el
  documento de progreso (instrucción de solo escritura en este informe).
- **Estado del slice:** `S143-progress.md` mantiene `**Estado:** En progreso`,
  pendiente de cierre tras merge.
- **Release/bump:** fuera de alcance; sin bump ni release.

## Review y deuda

El PR body (`S143-pr-body.md`) recoge el estado **PASS WITH NOTES** y el detalle
de `S143-review.md` (review inicial y segunda review de fixes):

- **Resueltos en `3f2ffb4`:** `stopRequested` de un `schedule()` coalescido ya no
  aborta el primer run diferido; NN1b aclara que el camino `schedule()` con
  config nula nunca invoca `reindex.execute`.
- **MINOR de CHANGELOG:** resuelto en `c12bf41` con la entrada bajo
  `[Unreleased]`.
- **Diferido/aceptado:** limitación teórica del coalesce durante el defer
  (doble run con sobrescritura a ceros, no alcanzable por HTTP), reintentos con
  backoff y límite de coste/ventana remoto (backlog), y NIT del nombre
  `drizzle-embedding-reindex.integration.test.ts` aceptado.

No hay bloqueantes ni mayores de review ni de release.

## PR body: completitud y discrepancias

`docs/10-slices/S143-pr-body.md` es coherente con el diff real (9 archivos:
1 producción, 3 tests, 1 `CHANGELOG.md` y 4 documentos de slice), con los
recuentos de tests (`36/36` targeted, backend `191/1395`, frontend `99/550`,
eval `6/124`) y con la verificación de `pnpm check`. Notas menores:

1. La checklist del PR dice `Tests added for M3, N1, N2, N3, N4 and NN1`, pero
   **N2 no añade test ni código**: solo verifica el tope existente de 240 s
   (`use-embedding-reindex-polling.ts` / `embedding-settings.test.tsx`). Es una
   discrepancia menor de redacción.
2. El cuerpo indica que se actualizó `S143-progress.md (status, …)`; el
   documento sigue en `Estado: En progreso` y su lista de commits omite
   `c12bf41` (y omitirá el commit de este informe). Es consistente con el estado
   previo al merge, pero conviene tenerlo presente en el cierre documental.
3. Los checkboxes de `pnpm build` y `pnpm audit --prod` aparecen pendientes en
   el PR body; esta auditoría confirma que ambos pasan. El PR body y el progress
   doc no se editaron.
4. No afirma CI verde ni release publicada; el dry-run de release figura como no
   aplicable, correcto.

## Checklist final del PR

- [x] **Título** conventional y en inglés:
      `fix(embeddings): harden embedding reindex scheduling and resume`.
- [x] **Cuerpo** coherente con el diff y los tests; notas menores arriba.
- [x] **Sin bump** de versión (`1.59.0`); entradas solo bajo `[Unreleased]`.
- [x] **Sin migración, dependencias, lockfile, cambios de export ni secretos**.
- [x] **Checks locales**: `pnpm check`, backend, frontend, eval, build, audit y
      `git diff --check` en verde.
- [ ] **CI `Checks` verde en el PR**: no ejecutada/consultada en esta auditoría;
      pendiente de abrir/actualizar el PR.
- [ ] **Aprobación humana** para push/merge.
- [x] **Release dry-run**: no aplica por alcance.
- [x] **Restaurado** `packages/website/src/data/release.json` tras la auditoría
      (el build lo había actualizado a 1.59.0; se devolvió al estado versionado).

## Riesgos y notas

- `pnpm build` modifica el archivo generado versionado
  `packages/website/src/data/release.json` (`1.58.1` → `1.59.0`); se deja sucio
  y debe restaurarlo el orquestador.
- El checkbox de checks en `S143-progress.md` y el estado del slice quedan sin
  actualizar (no se editaron por instrucción).
- Sin dry-run de release: el slice no cambia `package.json`, lockfile, módulos
  nativos ni packaging.
- No se creó tag, release ni bump; las entradas siguen bajo `[Unreleased]` para
  el próximo lote.

## Conclusión

**READY WITH NOTES.** Todos los comandos de release pasan, el alcance está
contenido (sin bump, migración, dependencias, lockfile, export ni secretos) y no
aplica el dry-run de release. No hay bloqueantes de review ni de release. Queda
pendiente la aprobación humana para push/merge y el cierre documental/CI. No se
creó tag, release ni bump de versión.

## Cierre posterior a la auditoría

- `packages/website/src/data/release.json` restaurado al estado versionado.
- `S143-progress.md` y `S143-pr-body.md` actualizados con `pnpm build`,
  `pnpm audit --prod` y `git diff --check` en verde; la redacción de N2 en el PR
  body se corrigió (verificación del tope existente, sin test nuevo).
- No hubo cambios de código ni de tests después de esta auditoría.
