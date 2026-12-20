# S147 — Release readiness

**Estado:** READY WITH NOTES
**Rama:** `chore/S147-s146-nits`
**HEAD auditado:** `27d5226` (`docs(slice): update S147 docs and PR body`)
**Base:** `master` en `d479dbf`
**Fecha:** 2026-12-19
**Alcance del informe:** auditoría local de preparación de release, read-only
salvo este informe. No se hizo push, merge, tag, bump de versión, publish ni se
lanzó ningún workflow de GitHub Actions. No se editaron código, tests,
`CHANGELOG.md`, `S147-progress.md`, `S147-review.md`, `S147-pr-body.md` ni otros
docs. El PR todavía **no está pusheado ni creado**.

## Resultado de comandos

| Comando | Resultado | Resumen |
| --- | --- | --- |
| `pnpm check` | PASS | `check:arch` **7/7** (`Summary: 7/7 checks passed, 0 failure(s), 0 warning(s)`); typecheck **5/5** paquetes (`5 successful, 5 total`, 5 en caché); lint **5/5** paquetes (`5 successful, 5 total`, 5 en caché). Frontend `astro check`: 0 errores, 0 warnings, 2 hints preexistentes (`keyCode` en `message-input.tsx:79` y `execCommand` deprecado en `clipboard.ts:26`). Website `astro check`: 0 errores, 0 warnings, 0 hints. |
| `pnpm --filter @workspace/backend test` | PASS | **198 archivos / 1575 tests** passed (8,05 s). |
| `pnpm --filter @workspace/frontend exec vitest run` | PASS | **103 archivos / 575 tests** passed (21,03 s). Único aviso jsdom `Not implemented: navigation to another Document`, sin fallo. |
| `pnpm build` | PASS | Turbo: **4 successful, 4 total** (0 en caché). Website `Saved release 1.60.0` y construido; backend (`node build.mjs`) y frontend (`astro build`) construidos. Advertencias preexistentes de Shiki/CSP y stub `@workspace/shared#build` (`no output files found`). **Reescribió** `packages/website/src/data/release.json` (ver más abajo). |
| `pnpm audit --prod` | PASS | `No known vulnerabilities found`. |
| `git diff --check` | PASS | Sin salida, exit 0; sin errores de whitespace. |

### Salida relevante

- Backend: `Test Files 198 passed (198)` / `Tests 1575 passed (1575)`.
- Frontend: `Test Files 103 passed (103)` / `Tests 575 passed (575)`.
- Build: `Tasks: 4 successful, 4 total`; website `Saved release 1.60.0 to .../packages/website/src/data/release.json`.
- Audit: `No known vulnerabilities found`.
- `git diff --check`: exit 0 sin salida.

## Estado del árbol y archivos generados

- Antes de los checks el árbol estaba **limpio** (`git status --short` vacío).
- Tras los tests y `pnpm audit --prod` seguía limpio; **`pnpm build` reescribió
  el archivo generado versionado `packages/website/src/data/release.json`**
  (pasa de `1.58.1` a `1.60.0`, con tamaños y URLs del release `1.60.0`).
  Siguiendo las reglas de auditoría **no se restauró**; queda modificado
  (`M packages/website/src/data/release.json`) para que el orquestador lo
  restaure.
- Este informe es el único archivo nuevo añadido por la auditoría.

## Comprobaciones de alcance

| Comprobación | Resultado | Evidencia |
| --- | --- | --- |
| Sin bump de versión | PASS | `package.json` raíz sigue en `"version": "1.60.0"`; `package.json` ausente del diff `d479dbf..HEAD`. |
| Sin cambios de `package.json` / `pnpm-lock.yaml` / workspace | PASS | `git diff d479dbf..HEAD --name-status` no incluye `package.json`, `packages/*/package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`; `git diff d479dbf..HEAD -- package.json pnpm-lock.yaml pnpm-workspace.yaml CHANGELOG.md` vacío. |
| Sin dependencias nuevas | PASS | Sin cambios en ningún `package.json`, lockfile ni workspace; el diff solo toca 3 docs de slice, 1 función pura de backend y 4 tests. |
| Sin migraciones/SQL ni cambios de esquema | PASS | El diff no incluye `packages/backend/src/infrastructure/database/**` ni `*.sql`; sin archivos nuevos/bastión en el rango. |
| Sin `CHANGELOG.md` (decisión confirmada) | PASS | `CHANGELOG.md` ausente del diff `d479dbf..HEAD`; sin entrada por decisión confirmada en el RFC (cambio no visible para el usuario). |
| Sin módulos nativos / packaging / config / workflows | PASS | El diff son 8 archivos: `docs/10-slices/S147-{progress,review,pr-body}.md`, `embedding-target-locality.ts`, 4 tests de backend; sin `build.mjs`, `scripts/package.mjs`, `.github/workflows/*`, `*.node`, `*.gyp` ni cambios de configuración. |
| Alcance de producción | PASS | Único cambio de producción: función pura `parseHostname` en `packages/backend/src/application/services/embedding/embedding-target-locality.ts`; resto tests y docs. |
| Sin secretos | PASS | Sin archivos de credenciales ni secretos en el diff; solo fuentes TS, tests y docs. |
| Revisión | PASS WITH NOTES | `docs/10-slices/S147-review.md`: **PASS WITH NOTES**, 0 BLOCKER, 0 MAJOR; notas menores y NITs registrados en `## Deferred` de `S147-progress.md`. |
| Commits de la rama | PASS | 8 commits en `d479dbf..HEAD`: `6b10349`, `0e09b06`, `9478168`, `b92b700`, `9aecd36`, `fd78afe`, `28a0aaa`, `27d5226`. |

## Release dry-run

**No aplica y NO se ha ejecutado** (no se lanzó GitHub Actions ni
`gh workflow run`). El rango `d479dbf..HEAD` no cambia `package.json`,
`pnpm-lock.yaml`, dependencias, módulos nativos ni packaging; por tanto no
dispara la regla de dry-run de release en la rama:

```sh
gh workflow run release.yml --repo TheFallen0000/roleplay-manager --ref chore/S147-s146-nits -f publish=false
```

## Notas de release

- **Sin bump de versión:** raíz en `1.60.0`.
- **Sin migración ni cambio de esquema.**
- **Sin dependencias ni lockfile nuevos.**
- **Sin `CHANGELOG.md`:** decisión confirmada (cambio no visible para el usuario).
- **Auditoría local:** sin release/tag/push/merge/publish.
- **PR no pusheado/creado:** el PR de la rama `chore/S147-s146-nits` queda para
  el orquestador tras revisar estas notas.
- **Dry-run de release:** no aplica (ver arriba).

## Hallazgos / notas para el orquestador

1. **Archivo generado sucio:** `pnpm build` modificó
   `packages/website/src/data/release.json` (`1.58.1` → `1.60.0`). Se dejó
   intencionadamente sin restaurar; el orquestador debe restaurarlo antes de
   commitear/pushear (este informe no incluye ese cambio y no debe incluirse en
   el PR del slice).
2. **`S147-pr-body.md` pendiente de sincronizar:** las líneas de verificación
   (líneas 89–90) y el último checkbox (líneas 125–126) todavía dicen que
   `pnpm build`, `pnpm audit --prod` y `git diff --check` están pendientes. Tras
   esta auditoría los tres están en verde y deben actualizarse (`[x]`) antes de
   crear el PR.
3. **Notas no bloqueantes heredadas del review:** los dos NITs (URLs con esquema
   malformado `http:/`/`http:` clasificadas como `remote` en dirección
   conservadora; passthrough opcional de límites exactos `"1"`/`"10000"` en la
   matriz del parser) y la ventana temporal de rate-limit siguen documentados en
   `S147-progress.md` `## Deferred`; no bloquean el slice.

## Conclusión

**READY WITH NOTES.** Todos los checks locales requeridos (`pnpm check`, tests
backend/frontend, `pnpm build`, `pnpm audit --prod`, `git diff --check`) están en
verde. El alcance está contenido: sin bump de versión (`1.60.0`), sin
dependencias/lockfile, sin migraciones, sin cambios de config, sin `CHANGELOG.md`
por decisión confirmada y con un único cambio de producción puro en
`embedding-target-locality.ts`. No aplica dry-run de release. Quedan como notas
para el orquestador: restaurar el `release.json` generado que dejó sucio el
build, actualizar las líneas pendientes de `S147-pr-body.md`, y pushear/crear el
PR cuando proceda. No se hizo push, merge, tag, bump ni publish.
