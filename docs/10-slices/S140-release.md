# S140 — Release readiness

**Slice:** S140 — Hardening de tokenizer, resumen y calibración de contexto
**Branch:** `chore/S140-hardening`
**Base:** `b30b69c`
**Fecha:** 2026-12-06
**Revisor:** `slice-release`
**Veredicto de auditoría:** **READY FOR PR** — todos los gates locales en verde,
sin bump de versión, sin cambios de dependencias, lockfile, módulos nativos ni
empaquetado.
**Estado final:** **MERGED** en `ad5c5d2` (PR #167) el 2026-12-06; CI verde en la
PR y en `master`. No se creó release, tag ni commit de versión.

## Checklist

| Check | Comando | Resultado | Notas |
| ----- | ------- | --------- | ----- |
| Arquitectura, typecheck y lint | `pnpm check` | **PASS** | `check:arch` 7/7 (0 fallos, 0 avisos); `turbo typecheck` 5/5 (4 en cache); `turbo lint` 5/5 (4 en cache). Frontend: 201 archivos, 0 errores / 0 warnings, 2 hints preexistentes (`keyCode` deprecado en `message-input.tsx`, `document.execCommand` en `clipboard.ts`), ninguno del diff de S140. |
| Tests backend | `pnpm --filter @workspace/backend test -- --reporter=dot` | **PASS** | 188 archivos / 1336 tests en verde, 6,03 s. |
| Tests frontend | `pnpm --filter @workspace/frontend exec vitest run --reporter=dot` | **PASS** | 99 archivos / 534 tests en verde, 15,87 s. Ruido de jsdom no fatal (`Not implemented: navigation to another Document`) y avisos preexistentes del `Button` de Base UI en el tutorial; no afectan al resultado. |
| Evals | `pnpm --filter @workspace/backend eval` | **PASS** | 6 archivos / 123 tests en verde, 0,71 s, incluido el nuevo `S140-CAL` (políticas con tokenizer real). |
| Build | `pnpm build` | **PASS** | 4/4 tareas correctas (3 en cache). El `website` build reejecutó `Saved release 1.58.1` en `packages/website/src/data/release.json` desde la caché, pero el snapshot es idéntico al versionado: `git status` quedó limpio. |
| Auditoría de dependencias de producción | `pnpm audit --prod` | **PASS** | `No known vulnerabilities found`. |
| Whitespace / conflict markers | `git diff --check` | **PASS** | Sin salida (exit 0). |
| Estado del árbol | `git status --short --branch` | **PASS** | `## chore/S140-hardening`, árbol limpio, sin untracked. La rama **no tiene upstream** (no se ha empujado). |
| Commits del slice | `git log --oneline b30b69c..HEAD` | **INFO** | 11 commits, del `10530c7` (`docs(slice): add S140 RFC`) al `810ea4f` (`docs(slice): complete S140 documentation`). Conventional commits correctos; el último es docs-only. |

Nota de ejecución: el allowlist de solo lectura de `slice-release` rechaza
composiciones con pipes/`&&`, así que cada comando se ejecutó por separado, tal
cual aparece en la tabla.

## Versión, CHANGELOG, contrato de API y docs

- **Sin bump de versión.** `package.json` raíz sigue en **`1.59.0`**. No hay
  commit de versión, tag ni release.
- **CHANGELOG.** `CHANGELOG.md` tiene las entradas de S140 bajo `[Unreleased]`
  (`Changed`: contratos más estrictos y chunking no cuadrático; `Fixed`: cache de
  `includeUsageSupported` tras 404, chunks solo-`usage` y nodo de test de la
  badge; `Removed`: `rawEstimatedInputTokens` fuera de `ContextManifestDTO`). No
  hay sección de versión nueva por encima de `[1.59.0]`.
- **Superficie de dependencias/empaquetado intacta.** `git diff b30b69c..HEAD`
  no toca `package.json` (raíz ni paquetes), `pnpm-lock.yaml`,
  `pnpm-workspace.yaml`, `scripts/package.mjs`, scripts de empaquetado, `*.node`
  ni `electron*`.
- **Contrato de API.** `docs/13-api-contract.md` ya **no** lista
  `rawEstimatedInputTokens` en el manifiesto público de `/context`; documenta el
  denominador raw como interno (`docs/13-api-contract.md:160-162`) y mantiene
  `estimatedInputTokens`, `tokenizer`, `toolTokens` y `lastUsage`.
- **Tipo compartido.** `packages/shared/src/types/context.ts` ya no contiene
  `rawEstimatedInputTokens` en `ContextManifestDTO` (grep sin coincidencias).
- **Hook de test retirado.** `context-usage-badge.tsx` no contiene `sr-only`; el
  texto «estimated» vive solo en el `TooltipContent` legítimo y el `aria-label`
  de la badge sigue siendo el contrato accesible.
- **Slice doc completo.** `docs/10-slices/S140-progress.md` está
  `Completado` (merge `ad5c5d2`) y tiene las secciones `Decisiones`,
  `Verificación`, `Review`, `Deferred` y `Commits` completas. `S140-review.md`
  queda **PASS WITH NOTES**, sin bloqueantes ni mayores.

## Release dry-run de empaquetado

**No aplica.** El slice no cambia `package.json`, `pnpm-lock.yaml`, módulos
nativos ni el empaquetado, así que no se ejecuta el dry-run de
`release.yml` (`gh workflow run release.yml --repo TheFallen0000/roleplay-manager
--ref chore/S140-hardening -f publish=false`). No hay artefactos ni targets que
validar en este slice.

## Riesgos residuales y gates humanos

- **Resuelto — push, PR y merge.** La rama `chore/S140-hardening` se empujó, la
  PR #167 se abrió contra `master` y se mergeó con squash en `ad5c5d2`; CI verde
  en la PR y en `master`.
- **Sin release.** Este slice no crea tag ni publicación: las entradas viajan en
  el lote `chore(release): vX.Y.Z` que se prepare aparte. No se ha tocado la
  versión.
- **Cambio de contrato público (N9).** `rawEstimatedInputTokens` sale del
  manifiesto público; se documenta en `docs/13-api-contract.md` y el CHANGELOG, y
  el denominador raw sigue usándose de forma interna. Riesgo bajo: campo añadido
  en S139 sin promesa pública y sin consumidores conocidos.
- **Deuda diferida aceptada.** Las dependencias muertas del constructor N2 y los
  nits 4–5 del review quedan en `S140-progress.md` → `Deferred`; no bloquean el
  release.
- **Sin prueba manual de UI.** El cambio de UI es una retirada cubierta por el
  test de componente; no es bloqueante.

## Conclusión

Todos los checks locales de release pasan (`pnpm check`, tests backend/frontend,
evals, `pnpm build`, `pnpm audit --prod` y `git diff --check`), no hay bump de
versión ni cambios de dependencias/lockfile/nativos/empaquetado, y la
documentación del slice y el contrato de API están al día. **Veredicto de
auditoría: READY FOR PR; estado final: MERGED** en `ad5c5d2` (PR #167), con CI
verde en la PR y en `master`. El push, la PR y el merge quedaron cerrados; no se
crea release ni tag en este slice.
