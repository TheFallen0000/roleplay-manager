# S139 — Release readiness

**Slice:** S139 — Tokenizer real por proveedor
**Branch:** `feat/S139-tokenizer`
**Base:** `master` @ `8502a32`
**Fecha:** 2026-11-28
**Revisor:** `slice-release`
**Veredicto:** **READY FOR PUSH** — todos los gates locales en verde, sin
migración, sin cambio de export/import y sin bump de versión. Queda **pendiente**
el dry-run de los cinco targets, que solo puede ejecutarse tras el push
aprobado, antes del merge.

## Checklist

| Check | Comando | Resultado | Notas |
| ----- | ------- | --------- | ----- |
| Arquitectura, typecheck y lint | `pnpm check` | **PASS** | `check:arch` 7/7 (0 fallos, 0 avisos); `turbo typecheck` 5/5 (FULL TURBO, cache hit); `turbo lint` 5/5 (cache hit). Website: 41 archivos, 0 errores / 0 warnings. Frontend: 201 archivos, 0 errores / 0 warnings, 2 hints preexistentes (`keyCode` deprecado en `message-input.tsx`, `document.execCommand` en `clipboard.ts`), ninguno del diff de S139. |
| Tests backend | `pnpm --filter @workspace/backend test` | **PASS** | 188 archivos / 1321 tests en verde, 6,42 s. |
| Tests frontend | `pnpm --filter @workspace/frontend exec vitest run` | **PASS** | 99 archivos / 534 tests en verde, 17,32 s. Ruido de jsdom no fatal: `Not implemented: navigation to another Document`. |
| Evals | `pnpm --filter @workspace/backend eval` | **PASS** | 5 archivos / 122 tests en verde, 0,68 s. |
| Build | `pnpm build` | **PASS** | 4/4 tareas correctas (FULL TURBO, cache hit). El `website` build registró `Saved release 1.58.1` en `packages/website/src/data/release.json`, pero el snapshot es idéntico al versionado: `git status` quedó limpio. |
| Auditoría de dependencias de producción | `pnpm audit --prod` | **PASS** | `No known vulnerabilities found`. |
| Whitespace / conflict markers (working tree) | `git diff --check` | **PASS** | Sin salida. |
| Whitespace del rango (suplementario) | `git diff --check master...HEAD` | **PASS** | Sin salida. |
| Estado del árbol | `git status --short --branch` | **PASS** | `## feat/S139-tokenizer`, árbol limpio, sin untracked. La rama **no tiene upstream** (no se ha empujado). |
| Commits del slice | `git log --oneline master..HEAD` | **INFO** | 13 commits, del `d2d0b4b` (RFC) al `3cec4c0` (docs de cierre). Conventional commits correctos; el último es `docs` y no toca paquetes. |
| Build fresco del backend (suplementario) | `pnpm --filter @workspace/backend build` | **PASS** | `node build.mjs` sin errores; `dist/server.mjs` reproducible en 10 659 203 bytes (mismo tamaño que el artefacto cacheado). Confirma que `gpt-tokenizer` se bundlea en el único archivo servido. |

Nota de ejecución: el allowlist de solo lectura de `slice-release` rechaza
composiciones con pipes/`&&`, así que cada comando se ejecutó por separado, tal
cual aparece en la tabla.

## Revisión de dependencia y empaquetado

- **Pin exacto y ámbito.** `packages/backend/package.json` añade una sola línea:
  `"gpt-tokenizer": "4.1.2"` en `dependencies` (runtime). Es la **única**
  modificación de `package.json` en el slice; `package.json` raíz no cambia.
- **Lockfile.** `pnpm-lock.yaml` suma 8 líneas y no toca nada más: 3 en el
  importer del backend (`specifier: 4.1.2` / `version: 4.1.2`), 3 en `packages`
  (con `integrity: sha512-5GwcLcZd6IqCdrGTTPcoKqbJk8cCWHHsoTHR/uQGZKT29CFcnJEg69qisGbKesQpzxRq9yQO4lBgsaZ8SawcGQ==`)
  y 2 en `snapshots` (`gpt-tokenizer@4.1.2: {}`). **Cero dependencias
  transitivas** y **cero cambios ajenos** a esta adición.
- **Pure JS, sin nativos.** El paquete declara `license: MIT`, no tiene campo
  `dependencies`, no tiene `optionalDependencies` y no define scripts de
  instalación (`install`/`postinstall` son inexistentes). ESM/CJS puro; encaja
  con la política “sin módulos nativos nuevos”.
- **Solo backend.** Los únicos imports de `gpt-tokenizer` viven en
  `packages/backend/src/infrastructure/adapters/secondary/tokenizer/gpt-tokenizer-counter.ts`
  (subpaths `model/gpt-4o`, `model/gpt-3.5-turbo`, `model/gpt-oss-20b`,
  `model/text-davinci-003`, `model/text-ada-001`) y en tests/evals del backend.
  No aparece en `shared`, `frontend`, `ui` ni `website`; `pnpm check:arch` sigue
  verde (pureza de `shared` y `lib/`).
- **Empaquetado.** `packages/backend/build.mjs` no lo marca como `external`, así
  que el BPE queda embebido en `dist/server.mjs`; `scripts/package.mjs` copia
  únicamente `server.mjs` (más nativos y pino con `RUNTIME_DEPENDENCIES`), de modo
  que el artefacto **no necesita** `node_modules/gpt-tokenizer`. Consecuencia: el
  bundle crece (el árbol `esm` del paquete pesa 8,8 MB y sus `bpeRanks` 4,6 MB) y
  los cinco imports son síncronos/eager por contrato. Es el riesgo de empaquetado
  esperado y lo valida el dry-run de los cinco targets (`smoke-package.mjs`
  arranca el artefacto).
- **Sin migración ni export/import.** No hay diff en
  `packages/backend/src/infrastructure/database` (migraciones/meta) ni en
  `packages/shared/src/types/export.ts`. `EXPORT_SCHEMA_VERSION` sigue en **1**
  (`packages/shared/src/types/export.ts:9`).
- **Sin bump de versión.** `package.json` raíz sigue en **`1.58.1`**; el
  `CHANGELOG` suma entradas bajo `[Unreleased]` (`Added`, `Changed`, `Fixed`) y no
  abre sección de versión. `packages/website/src/data/release.json` sigue
  apuntando a `v1.58.1` y no está modificado.
- **API/SSE aditivos.** `docs/13-api-contract.md` documenta `tokenizer`,
  `toolTokens`, `rawEstimatedInputTokens`, `lastUsage` y `done.usage`; los
  consumidores del backend devuelven esos campos como opcionales. No hay DTOs
  persistidos nuevos.

## PR body vs diff real

Verificado contra `git diff master...HEAD --stat` (70 archivos) y los 13 commits.

- **Correcto:** resumen, cambio de comportamiento, dependencia (pin exacto, JS
  puro, cero dependencias, solo backend), ausencia de migración/export/bump,
  recuentos de tests (1321/534/122), `pnpm check` 7/7 + 5/5 + 5/5, `pnpm build`
  4/4, `pnpm audit --prod` limpio, `git diff --check` limpio, review
  “PASS WITH NOTES” con M1 resuelto en `9c8de89` y dry-run marcado como pendiente.
- **Falta:** `docs/13-api-contract.md` no se menciona ni en “What changed” ni en
  el checklist de docs, aunque el diff lo modifica (30 líneas: manifiesto,
  `/context/stats` y `done.usage`). Añadirlo al preparar el PR.
- **Falta:** la lista de commits no aparece en el PR body. No es obligatoria, pero
  el slice doc la incluye y el último hash sigue como “pendiente” (ver abajo).
- **Inexactitud menor:** el checklist dice “Docs updated (`S139-progress.md`,
  `S139-review.md`, `S139-pr-body.md`, `CHANGELOG.md`)”; falta
  `S139-test-plan.md` (existe y está referenciado arriba) y
  `docs/13-api-contract.md`.
- **Desfase de docs (resuelto):** `docs/10-slices/S139-progress.md` (sección
  Commits) ya fija el cierre en `3cec4c0`; el PR body ya incluye
  `docs/13-api-contract.md`, `S139-test-plan.md` y `S139-release.md`. Estos
  cambios son docs-only y no invalidan los checks de esta auditoría.

## Pendientes

1. **Push y aprobación del PR.** La rama no tiene upstream todavía. Hace falta
   `git push -u origin feat/S139-tokenizer` y la aprobación explícita del usuario;
   `slice-release` no empuja.
2. **Dry-run de los cinco targets (bloqueante antes del merge, no del push).**
   Obligatorio porque cambian `pnpm-lock.yaml` y el artefacto empaquetado. Tras el
   push y con aprobación, ejecutar el orquestador (no `slice-release`):

   ```sh
   gh workflow run release.yml --repo TheFallen0000/roleplay-manager --ref feat/S139-tokenizer -f publish=false
   gh run watch <run-id> --repo TheFallen0000/roleplay-manager
   ```

   Deben quedar en verde `win-x64`, `linux-x64`, `linux-arm64`, `mac-arm64` y
   `mac-x64` (job `Package <target>`, que incluye `pnpm package:app` y
   `node scripts/smoke-package.mjs`). El workflow no publica release ni crea tag
   con `publish=false`.

3. **Lote de release.** No se abre release en este slice: las entradas quedan en
   `[Unreleased]` y viajarán en el próximo PR `chore(release): vX.Y.Z` (bump
   **minor** por ser feature), que es el que dispara la publicación.

## Riesgos y bloqueantes

- **Bloqueantes:** ninguno. Todos los checks locales pasan y no hay migración ni
  cambio de contrato persistido.
- **Empaquetado (medio/alto, mitigado por el dry-run):** el bundle del backend
  crece al embeber cinco BPE y se cargan de forma eager al importar el contador;
  no se ha medido arranque/memoria en esta verificación (el RFC §12 lo dejaba
  como medición de verificación). El smoke test de cada target y el dry-run son la
  red de seguridad; si el arranque se degrada, se aborda en otro slice sin cambiar
  el puerto síncrono.
- **Cambio de cifras (alto/medio, aceptado):** el conteo exacto puede compactar
  antes y cambiar cuántas memorias/lorebook caben. Documentado en CHANGELOG y
  slice doc; el eval fija overflow = 0, paridad de orden S136/S137 y paridad
  legacy S138.
- **Fallback CJK con peso 2:** por encima del peso inicial aprobado (1), justificado
  en `Decisiones` y en el hallazgo M4 del review; el eval exige
  `fallback >= exacto` y latino bit-idéntico.
- **Deuda diferida:** M2–M6 y N1–N9 del review quedan registrados en
  `S139-progress.md` → `Deferred`; no bloquean este release.
- **Sin prueba manual de UI:** el slice lo declara; la UI queda cubierta por
  component tests. No es bloqueante, pero conviene una pasada visual al abrir el
  PR.

## Conclusión

`READY FOR PUSH`. El slice está listo para publicarse como rama y abrir el PR. El
merge no debe ocurrir hasta que el dry-run de los cinco targets quede en verde
tras el push aprobado, y la publicación se hará en el lote `chore(release)`
siguiente, sin tag ni release manuales.
