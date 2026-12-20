# S147 — Dependabot y NITs de S146

**Estado:** Completado
**Inicio:** 2026-12-19
**Fin:** 2026-12-19

> `Draft` → `Aprobado` → `En progreso` → `Completado`.
> Solo el usuario cambia `Draft` a `Aprobado`.

## Descripción

S147 cierra los **NITs y huecos de cobertura** que dejó el review de S146
(`docs/10-slices/S146-review.md` → `S146-progress.md` `## Deferred`): (1) un
test que combina un lote fallido con el tope remoto, (2) un test de `shouldStop`
activado **durante** el `sleep`, (3) un test de lectura tolerante de
`remoteReindexLimit` corrupto, y (4) un NIT de clasificación de URLs sin esquema
en `classifyEmbeddingTargetUrl` (con su posible corrección segura). Es trabajo
de tests/cobertura + un único cambio de producción puro y acotado; **no** cambia
contratos de S136–S146 ni comportamiento de modelo/memoria.

> **Contexto:** las PR de Dependabot **#193** y **#194** se gestionaron como
> PRs de mantenimiento de dependencias en sus propias ramas (no en
> `chore/S147-s146-nits`) y ya están mergeadas en `master`. Se recogen aquí
> solo como contexto (ver `## Dependabot #193/#194`); **no** forman parte del
> código/tests de esta rama ni de sus criterios de aceptación.

## Dependabot #193/#194

Contexto (fuera del código/tests de esta rama y de los criterios de aceptación).
Ambas PR se gestionaron como PRs de mantenimiento de dependencias en sus propias
ramas y ya están mergeadas en `master`:

- **#194** `chore(deps): bump the development-patch-minor group with 7 updates`
  (prettier, turbo, tsx, typescript-eslint, vite, jsdom, @turbo/gen). Rama
  actualizada con `gh pr update-branch` sobre master `5190a12`; CI `Checks`
  verde (run `50555595879`); release dry-run verde (run `50555837973`) en la
  rama con `publish=false`, cinco targets verdes (`win-x64`, `linux-x64`,
  `linux-arm64`, `mac-arm64`, `mac-x64`). Squash merge **`4989c82`**.
- **#193** `chore(deps): bump the production-patch-minor group with 6 updates`
  (openai, @astrojs/node, @types/react, astro, lucide-react, tw-animate-css).
  CI `Checks` falló inicialmente (run `50545678917`) y se reprodujo tras rebase
  (run `50555601147`): `astro check` reportó `Plugin<any>[]` no asignable a
  `PluginOption` y profundidad de tipos excesiva en `astro.config.mjs`. Causa
  raíz: el lockfile de #193 tenía **dos copias de Vite** — `8.4.2` como
  devDependency directa de `packages/frontend` y `8.4.4` transitiva de
  `astro@7.5.2` — de modo que TypeScript comparaba tipos `Plugin` de Vite
  incompatibles. Fix: tras mergear #194, se mergeó `master` en la rama de
  Dependabot (`62093c2`, fast-forward, sin force-push), se regeneró el lockfile
  con `pnpm install --lockfile-only` (una sola `vite@8.4.4`, se mantuvo
  `@types/react@19.3.4` y `lucide-react@1.93.0`) y se verificó `astro check`
  local (0 errores); se inspeccionó el tarball de `tw-animate-css@1.5.0` (solo
  CSS dist + README/LICENSE/package.json; `prepare: simple-git-hooks` es solo
  dev y no se publica). CI `Checks` verde (run `50558070858`); release dry-run
  verde (run `50558290185`) con `publish=false`, cinco targets verdes. Squash
  merge **`d479dbf`**.

Sin bump de versión, tag ni release. `master` quedó en `d479dbf`; esta rama
`chore/S147-s146-nits` se rebasó sobre él. Commit del RFC: `6b10349`.

## RFC

### Problema

El review independiente de S146 (`docs/10-slices/S146-review.md`, veredicto
PASS WITH NOTES) dejó **tres huecos de cobertura no críticos** y **un NIT**, que
se recogieron en `S146-progress.md` `## Deferred`. El código ya es correcto en
los tres primeros casos (se trazó a mano), pero no hay tests que lo fijen; el
NIT es un caso límite real del clasificador de localidad:

1. **Hueco — lote fallido consumiendo el tope remoto.**
   `reindex-memory-embeddings.use-case.ts:142-148` hace
   `result.failed += batch.length` cuando `tryEmbed` devuelve `null`, y el
   cursor usa `processed = result.indexed + result.failed` (`:125`). Es decir,
   un lote que falla **sí consume tope**. Pero
   `reindex-memory-embeddings.use-case.test.ts` no tiene un caso que combine
   `locality: "remote"` + `resolveRemoteLimit` + un lote que devuelve `null`
   (el test "counts a failed batch…" `:394-427` no activa tope).

2. **Hueco — `shouldStop` activado durante el `sleep`.**
   `memory-embedding.service.ts:136-137` consulta `shouldStop` **después** de
   `await sleep(delay)`. El test existente ("stops retrying when shouldStop
   becomes true between attempts", `memory-embedding.service.test.ts:751-773`)
   usa `shouldStop: () => true` **desde el inicio**, así que el chequeo previo
   al `sleep` (`:125`) ya corta y el chequeo post-sleep nunca se ejercita.

3. **Hueco — lectura tolerante de `remoteReindexLimit` corrupto.**
   `parseEmbeddingRemoteReindexLimit` (`embedding-config.ts:77-84`) usa el mismo
   patrón que `parseEmbeddingRetryMaxAttempts` (default + clamp), pero no tiene
   un test específico de lectura tolerante. A diferencia de `maxAttempts`, **no**
   se puede cubrir vía `resolveEmbeddingConfig` porque éste **no** lee la clave
   `embeddings_reindex_remote_limit` (`embedding-config.ts:102-131` solo lee
   retry); quien la lee y la expone es `GetEmbeddingConfigUseCase`
   (`get-embedding-config.use-case.ts:64`, campo `remoteReindexLimit`).

4. **NIT — `classifyEmbeddingTargetUrl` con hostname sin esquema.**
   `parseHostname` (`embedding-target-locality.ts:15-27`) hace primero
   `new URL(trimmed)` y solo cae al prefijo `http://${trimmed}` si eso lanza.
   Consecuencia verificada sobre el código actual (sin shell):

   | Entrada | `new URL(trimmed)` | hostname resultante | Clasificación actual |
   | ------- | ------------------ | ------------------- | -------------------- |
   | `localhost:11434` | no lanza (parsa `localhost` como *scheme*, hostname `""`) | `""` | **remote** (incorrecto) |
   | `foo.local:11434` | no lanza (ídem) | `""` | **remote** (incorrecto) |
   | `127.0.0.1:11434` | lanza (scheme no puede empezar por dígito) | `127.0.0.1` (fallback) | local (correcto) |
   | `[::1]:11434` | lanza (`[` no es scheme) | `[::1]` (fallback) | local |
   | `example.com:443` | no lanza (scheme `example.com`, hostname `""`) | `""` | remote (conservador, correcto) |
   | `[::1]` (bare) | lanza | `[::1]` (fallback) | local (test existente `:74`) |

   Es **conservador** (nunca menos cauteloso) y, como notó el review, en la
   práctica no alcanzable por las URLs configuradas reales (el adaptador Ollama
   hace `fetch(\`${baseUrl}/api/embed\`)` y una URL sin esquema fallaría igual),
   pero es inconsistente: `localhost`/`foo.local` bare son `local` y sus formas
   con puerto `localhost:11434`/`foo.local:11434` quedan `remote`.

### Restricciones

- **Sin dependencias nuevas, sin migraciones, sin bump/tag/release.** Todo lo
  que se toca es código puro de tests y, como mucho, la función pura
  `parseHostname`/`classifyEmbeddingTargetUrl`.
- **No tocar contratos S136–S146.** Umbrales/pesos (`SEMANTIC_WEIGHT`,
  `SEMANTIC_THRESHOLD`), presupuesto, orden, motivos, tokenizer, formas de DTO,
  política de reintentos, confirmación remota (409 + `details.pendingMemories`),
  tope remoto (`limitReached`, truncado de lote), parser de estado de reindex y
  single-flight/cancelación/coalesce/resume quedan **intactos**.
- **No tocar la ventana temporal de llamadas por tiempo** (rate-limit/ventana
  deslizante), diferida por decisión del usuario en el RFC de S146
  (`## Fuera de alcance`). Sigue en `PM-backlog.md`/`Deferred`.
- **Tests deterministas, sin red y sin sleeps reales.** `sleep`/`random`
  inyectables (o fake timers) como en la suite actual de S146.
- **Privacidad.** Nada de texto/vector/API key en logs o asserts; los casos
  nuevos no introducen I/O nuevo.
- **Hexagonal.** Si se corrige el clasificador, el cambio vive en
  `application/services/embedding/embedding-target-locality.ts` (puro, sin
  importar infraestructura). Sin cambios en adaptadores, puertos ni contenedor.

### Opciones consideradas

| Grupo | Opción | Ventajas | Costes | ¿Elegida? |
| ----- | ------ | -------- | ------ | --------- |
| NIT URL sin esquema | A. Normalizar: en `parseHostname`, parsear con prefijo `http://` **solo cuando no hay `://`** explícito | `localhost:11434`/`foo.local:11434` → local (correcto); `127.0.0.1:11434`/`[::1]:11434` ya local y consistente con `[::1]`; `example.com:443`/vacío/null → remote (conservador intacto); cambio puro y de una sola función | Pequeño cambio de comportamiento de clasificación (aunque no alcanzable por configs reales) | **Sí** (recomendada) |
| NIT URL sin esquema | B. Conservador + solo tests de contrato | Cero cambio de producción; solo se fija el comportamiento actual (incluido `localhost:11434` → remote) | Deja la inconsistencia y el bug latente; no corrige la clasificación | No (alternativa si el parse se considera arriesgado) |

**Matriz de clasificación objetivo (opción A), a fijar con tests de contrato:**

| Entrada | Clasificación esperada |
| ------- | ---------------------- |
| `localhost:11434`, `foo.local:11434` | `local` (corregido) |
| `127.0.0.1:11434`, `[::1]:11434` | `local` (ya correcto; se fija) |
| `example.com:443` | `remote` (conservador) |
| `""`, `null`, `undefined` | `remote` |
| `https://api.openai.com`, `http://localhost:11434`, `[::1]` bare | sin cambios (remote/local/local) |

### Decisión

Decisiones confirmadas por el usuario (2026-12-19); son definitivas:

1. **Hueco #1 (tope remoto + lote fallido).** Añadir a
   `reindex-memory-embeddings.use-case.test.ts`, dentro del bloque
   `describe("remote reindex memory limit")`, un caso con **20 memorias**,
   `locality: "remote"`, `remoteLimit: 16` y
   `service.embedTexts.mockResolvedValueOnce(null)`. Aserción esperada (trazada
   sobre el código actual): `embedTexts` se llama **1 vez** y
   `result === { indexed: 0, failed: 16, missing: 20, limitReached: true }`
   (`missing: 20` porque `countStatusGlobal` cuenta todas las memorias aún sin
   vector). Fija además el invariante `indexed + failed <= limit` y
   `limitReached: true`.

2. **Hueco #2 (`shouldStop` durante el `sleep`).** Añadir a
   `memory-embedding.service.test.ts` un caso con `sleep` inyectado determinista
   que activa la bandera antes de resolverse:
   `const sleep = vi.fn(async () => { stopped = true })` con
   `shouldStop = () => stopped`, perfil `reindex` y un adapter que falla
   `transient` (p. ej. `failWith("transient", 429)`). Aserción: el segundo
   intento **no** ocurre (`adapter.embedCalls === 1`) y `sleep` se llamó una vez;
   sin timers reales. Esto ejercita `memory-embedding.service.ts:137`.

3. **Hueco #3 (lectura tolerante de `remoteReindexLimit`).** Añadir un bloque
   `describe("parseEmbeddingRemoteReindexLimit")` en
   `get-embedding-config.use-case.test.ts` (espejo del `resolveEmbeddingConfig
   retry policy` existente), importando la función pura de `embedding-config.ts`,
   con una matriz pequeña `it.each`: ausente/`null` → **200**; corrupto
   (`"abc"`, `"12.5"`, `""`) → **200**; fuera de rango bajo (`"0"`, `"-5"`) →
   **1**; fuera de rango alto (`"999999"`) → **10000**; válido (`"350"`) →
   **350**. Alternativa documentada y descartada: un `embedding-config.test.ts`
   nuevo (preferimos mantener el estilo actual, donde la lectura tolerante se
   testea junto a quien consume la config).

4. **NIT #4 (URLs sin esquema) — opción A, confirmada.** Corregir `parseHostname`
   (`embedding-target-locality.ts:15-27`) para parsear con prefijo
   `http://${trimmed}` **solo cuando el string no contiene un `://` explícito**;
   si lo contiene, usar `new URL(trimmed)` como hoy. Resultado: las formas
   `host:port` sin esquema caen en el fallback y se clasifican por hostname real
   (`localhost:11434`, `foo.local:11434` → local), mientras que lo desconocido
   (`example.com:443`) sigue `remote` y lo ya correcto
   (`127.0.0.1:11434`, `[::1]:11434`) se mantiene y **se fija con tests**.
   `[::1]:11434` queda **`local`**, coherente con el test existente `"[::1]"`
   y con la lista local del RFC S146 (`::1`, `[::]`); **no** se cambia a
   `remote`.

5. **CHANGELOG — confirmado: sin entrada.** El cambio de clasificación no es
   visible para el usuario (las URLs sin esquema no son targets de fetch válidos
   en los adaptadores hoy, y las configuradas reales son URLs completas). Es un
   fix de consistencia interna + tests. Se deja constancia explícita aquí.

### Fuera de alcance

- **Dependabot #193/#194:** ya gestionadas y mergeadas como PRs de mantenimiento
  de dependencias (ver `## Dependabot #193/#194`); no forman parte del
  código/tests de esta rama ni de sus criterios de aceptación.
- **Ventana temporal de llamadas por tiempo** (rate-limit/ventana deslizante):
  sigue diferida (decisión del RFC S146).
- Cualquier cambio de umbrales/pesos/presupuesto/orden/motivos/tokenizer de
  S136–S139/S142/S143/S144/S145, de la política de reintentos, de la
  confirmación remota, del tope remoto o del parser de estado de reindex.
- Nuevas dependencias, migraciones, bump de versión, tag o release.

## Plan de eval

**¿Se requiere un eval de comportamiento nuevo? No.** Justificación:

- Es trabajo de **cobertura/NIT** sin cambio de selección de memoria, scoring,
  presupuesto ni prompt. Los casos #1–#3 son tests unitarios de funciones ya
  correctas; el NIT #4 cambia solo la **normalización de URL** del clasificador
  de localidad, que no altera qué memorias se recuperan.
- **Regresión cubierta por evals existentes** (`pnpm --filter @workspace/backend
  eval`, hoy 7 archivos / 150 tests): `memory-vector-retrieval.eval.test.ts`
  (recall, irrelevantes, presupuesto, fallback léxico bit-igual) y el escenario
  target-change de S142 deben seguir verdes **sin cambios de expectativas**.
- No se añade ningún fixture de eval nuevo. Los nuevos casos usan los fakes
  deterministas existentes (`deterministic-embedding`, SQLite temporal) y
  `sleep`/`random` inyectados.

## Criterios de aceptación

- [x] `reindex-memory-embeddings.use-case.test.ts` añade un caso `locality:
      "remote"`, `remoteLimit: 16`, 20 memorias y primer lote → `null`; aserta
      `embedTexts` 1 llamada y `{ indexed: 0, failed: 16, missing: 20,
      limitReached: true }`, más `indexed + failed <= 16`. (hueco #1)
- [x] `memory-embedding.service.test.ts` añade un caso en que `shouldStop` se
      activa **durante** el `sleep` inyectado (sin sleeps reales); aserta que no
      hay segundo intento (`embedCalls === 1`) y `sleep` se llamó una vez.
      (hueco #2)
- [x] `get-embedding-config.use-case.test.ts` añade un bloque
      `parseEmbeddingRemoteReindexLimit` con la matriz default 200 / corrupto →
      200 / clamp 1..10000 / válido → passthrough. (hueco #3)
- [x] `embedding-target-locality.ts` normaliza URLs sin esquema (opción A) y
      `embedding-target-locality.test.ts` fija la matriz: `localhost:11434`,
      `foo.local:11434`, `127.0.0.1:11434`, `[::1]:11434` → local;
      `example.com:443`, `""`, `null`, `undefined` → remote; sin regresiones en
      las entradas ya cubiertas. (NIT #4)
- [x] `[::1]:11434` se mantiene `local` (coherente con `[::1]` y con la lista
      local de S146); no se cambia a `remote`. (decisión confirmada)
- [x] No se altera ningún contrato de S136–S146 (umbrales, DTO, reintentos,
      confirmación 409, tope/`limitReached`, parser de estado, single-flight,
      cancelación, coalesce, resume). El único cambio de producción es la
      función pura del clasificador.
- [x] Tests deterministas: sin red y sin sleeps reales; `vi.getTimerCount() === 0`
      donde aplique fake timers.
- [x] `pnpm check` verde (arch 7/7, typecheck, lint); backend test suite verde;
      `pnpm --filter @workspace/backend eval` verde (S136/S137/S142 sin cambios).
- [x] Sin dependencias nuevas, sin migraciones, sin bump de versión ni release;
      `CHANGELOG.md` sin entrada (confirmado: no hay cambio visible para el
      usuario).
- [x] Slice doc actualizado y `docs/10-slices/S147-review.md` con veredicto sin
      bloqueantes.

## Red tests

- **Comando:**
  `pnpm --filter @workspace/backend exec vitest run src/application/use-cases/memory/reindex-memory-embeddings.use-case.test.ts src/application/services/embedding/memory-embedding.service.test.ts src/application/use-cases/memory/get-embedding-config.use-case.test.ts src/application/services/embedding/embedding-target-locality.test.ts`
- **Fallo esperado:** los casos del NIT para `localhost:11434` y
  `foo.local:11434` fallan porque el clasificador actual devuelve `remote`
  (hasta aplicar la opción A). Los tres casos de cobertura (lote fallido contra
  el tope remoto, `shouldStop` durante el `sleep` y lectura tolerante de
  `parseEmbeddingRemoteReindexLimit`) pasan: fijan comportamiento ya correcto
  según `S146-review.md`, no una regresión. Los contratos nuevos
  `127.0.0.1:11434`, `[::1]:11434` y `example.com:443` también pasan.
- **Salida relevante:**
  ```
  Test Files  1 failed | 3 passed (4)
       Tests  2 failed | 95 passed (97)
  FAIL  embedding-target-locality.test.ts > classifyEmbeddingTargetUrl > classifies localhost:11434 as local
  FAIL  embedding-target-locality.test.ts > classifyEmbeddingTargetUrl > classifies foo.local:11434 as local
  AssertionError: expected 'remote' to be 'local'
  ❯ embedding-target-locality.test.ts:89:45
  ```

## Decisiones

Implementación fiel al RFC aprobado; decisiones y detalles no obvios observados
en el diff:

- **NIT #4 (URLs sin esquema) — opción A implementada.** `parseHostname`
  (`embedding-target-locality.ts:15-26`) usa
  ``const candidate = trimmed.includes("://") ? trimmed : `http://${trimmed}` ``
  y parsea `new URL(candidate).hostname.toLowerCase()`, devolviendo `null` si el
  parse lanza. No cambia la lista de localidad, el resolvedor ni los
  adaptadores/puertos/contenedor; el cambio es una función pura en
  `application/services/embedding`. `localhost:11434` y `foo.local:11434` pasan a
  `local`; `127.0.0.1:11434` y `[::1]:11434` se mantienen `local` y se fijan con
  tests; `example.com:443`, vacío, `null` y `undefined` siguen `remote`; las
  entradas con esquema explícito (`http://…`, `https://…`) y `[::1]` bare no
  cambian.
- **Hueco #1 (lote fallido contra el tope remoto).** Test
  `"counts a failed batch against the remote limit"`
  (`reindex-memory-embeddings.use-case.test.ts:660-683`): 20 memorias,
  `locality: "remote"`, `remoteLimit: 16`, primer `embedTexts` → `null`; aserta
  1 llamada a `embedTexts` y `{ indexed: 0, failed: 16, missing: 20,
  limitReached: true }`, más `indexed + failed <= 16`. Fija comportamiento ya
  correcto; sin cambio de producción.
- **Hueco #2 (`shouldStop` durante el `sleep`).** Test
  `"stops retrying when shouldStop becomes true during the sleep"`
  (`memory-embedding.service.test.ts:775-800`): `sleep` inyectado determina la
  bandera al resolverse (`stopped = true`), perfil `reindex`,
  `failWith("transient", 429)` y `random: () => 0.5`; aserta `embedCalls === 1`,
  `sleep` llamado 1 vez y resultado `null`. Sin timers ni sleeps reales; fija
  comportamiento ya correcto.
- **Hueco #3 (lectura tolerante de `parseEmbeddingRemoteReindexLimit`).** Nuevo
  `describe("parseEmbeddingRemoteReindexLimit")`
  (`get-embedding-config.use-case.test.ts:399-416`) con `it.each`: ausente,
  `null`, `"abc"`, `"12.5"` y `""` → 200; `"0"` y `"-5"` → 1; `"999999"` →
  10000; `"350"` → 350. Se testea la función pura importada de
  `embedding-config.ts` junto al consumidor de config, según la decisión
  documentada del RFC (alternativa `embedding-config.test.ts` descartada); sin
  cambio de producción.
- **CHANGELOG sin entrada (confirmado).** El cambio de clasificación no es
  visible para el usuario (las URLs sin esquema no son targets de fetch válidos
  en los adaptadores y las configuradas son URLs completas); es un fix de
  consistencia interna + tests. `CHANGELOG.md` queda intacto bajo
  `[Unreleased]`.
- **Sin dependencias, migraciones ni bump.** Único cambio de producción:
  `embedding-target-locality.ts`; no se tocan `package.json`, lockfile,
  migraciones/esquema, `EXPORT_SCHEMA_VERSION` ni versión (`1.60.0` intacta).
  Dependabot #193/#194 son solo contexto (PRs separadas ya mergeadas en
  `master`).
- **NITs del review no bloqueantes.** `docs/10-slices/S147-review.md` da
  PASS WITH NOTES (0 BLOCKER, 0 MAJOR): (a) las URLs con esquema malformado
  (`http:/localhost:11434`, `http:localhost:11434`) pasan a `remote` por el
  nuevo prefijo (dirección conservadora, no alcanzable por configs reales);
  (b) la matriz del parser de tope no incluye los límites exactos del clamp
  `"1"`/`"10000"`. Ambos quedan en `## Deferred`; no requieren acción antes del
  merge.

## Verificación

- **Red tests:** 4 archivos / 97 tests; 2 fallos esperados en
  `embedding-target-locality.test.ts` (`localhost:11434` y `foo.local:11434` →
  `remote` en vez de `local`) y 95 verdes. Detalle en `## Red tests`.
- **Suite focalizada (verde tras el fix):** 4 archivos / 97 tests passed
  (`reindex-memory-embeddings.use-case.test.ts`,
  `memory-embedding.service.test.ts`, `get-embedding-config.use-case.test.ts`,
  `embedding-target-locality.test.ts`).
- **`pnpm --filter @workspace/backend test`:** 198 archivos / 1575 tests passed.
- **`pnpm --filter @workspace/frontend exec vitest run`:** 103 archivos / 575
  tests passed.
- **`pnpm --filter @workspace/backend eval`:** 7 archivos / 150 tests passed
  (paridad S136/S137/S142; sin cambios en eval).
- **`pnpm check`:** arquitectura (`check:arch`) 7/7; typecheck 5/5; lint 5/5
  (2 hints preexistentes de frontend: `keyCode` en `message-input.tsx` y
  `execCommand` deprecado en `clipboard.ts`).
- **`pnpm build`:** 4/4 tareas correctas. El build regeneró el archivo
  versionado `packages/website/src/data/release.json`; el orquestador lo
  restauró (no forma parte del diff de la rama).
- **`pnpm audit --prod`:** `No known vulnerabilities found`.
- **`git diff --check`:** sin salida, exit 0.
- **Release dry-run:** no aplica y no se disparó (sin cambios de `package.json`,
  lockfile, dependencias, módulos nativos ni packaging).
- **Auditoría de release:** `docs/10-slices/S147-release.md` — **READY WITH
  NOTES → MERGED en `bb4242b`** (PR #198).
- **Prueba manual:** ninguna sesión de navegador registrada.

## Review

- **Estado:** PASS WITH NOTES
- **Informe:** `docs/10-slices/S147-review.md`
- **Bloqueantes resueltos:** ninguno (0 BLOCKER, 0 MAJOR). NITs no bloqueantes:
  esquemas malformados `http:/`/`http:` clasificados como `remote`
  (conservador) y passthrough opcional de los límites exactos `"1"`/`"10000"`
  en la matriz del parser; ambos recogidos en `## Deferred`.
- **Auditoría de release:** READY WITH NOTES → MERGED en `bb4242b`
  (`docs/10-slices/S147-release.md`, PR #198); `pnpm build`, `pnpm audit --prod`
  y `git diff --check` en verde, dry-run no aplica.

## Deferred

- **Ventana temporal de llamadas por tiempo** (rate-limit/ventana deslizante):
  sigue diferida por decisión del RFC S146.
- **NIT del review — URLs con esquema malformado (`http:/localhost:11434`,
  `http:localhost:11434`)** (`docs/10-slices/S147-review.md`): el nuevo
  `trimmed.includes("://")` prefija `http://` de nuevo y `new URL(...).hostname`
  resulta `http` → `remote`. La dirección es conservadora (nunca
  remote→local) y no es alcanzable por URLs configuradas reales; sin acción
  requerida antes del merge.
- **NIT del review — passthrough exacto de los límites del clamp** en
  `parseEmbeddingRemoteReindexLimit`: la matriz no cubre `"1"` → 1 ni `"10000"`
  → 10000 (nice-to-have; default, corrupto, clamp y rango medio ya cubiertos).
- **Dependabot #193/#194:** ya mergeadas como PRs de mantenimiento de
  dependencias; recogidas en `## Dependabot #193/#194` (contexto, no de esta
  rama).

## Commits

1. `6b10349` `docs(slice): add S147 RFC`
2. `0e09b06` `docs(slice): record S147 RFC decisions and Dependabot context`
3. `9478168` `docs(slice): approve S147 RFC`
4. `b92b700` `test(backend): add S147 coverage and locality contract tests`
5. `9aecd36` `docs(slice): record S147 red tests`
6. `fd78afe` `fix(backend): normalize scheme-less hosts in target locality classifier`
7. `28a0aaa` `docs(slice): add S147 review report`
8. `27d5226` `docs(slice): update S147 docs and PR body`
9. `26f4de1` `docs(slice): record S147 release readiness`
10. `fedee3c` `docs(slice): sync S147 release audit results`
11. `bb4242b` `test(embeddings): cover S146 nits and normalize scheme-less target URLs (#198)` (squash merge en `master`)
12. `c5f1746` `docs(slice): mark S147 complete after merge (#199)`

PR **#198** merged vía squash en `master` como **`bb4242b`** (2026-12-19; rama
`chore/S147-s146-nits` borrada). CI `Checks` verde antes del merge (run
`50573006224`) y en `master` tras el merge (run `50573252304`). Sin bump de
versión (raíz en `1.60.0`), sin tag ni release; sin entrada en `CHANGELOG.md`
por decisión confirmada (cambio no visible para el usuario). El cierre
documental se mergeó mediante el PR **#199** (`docs/S147-closeout`) vía squash
en `master` como **`c5f1746`**. Los squash merges de
Dependabot #194 (`4989c82`) y #193 (`d479dbf`) están en `master` como PRs
separadas, no en esta rama.
