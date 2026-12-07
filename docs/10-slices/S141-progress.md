# S141 — Limpieza de constructores de send/continue/regenerate

**Estado:** Completado
**Inicio:** 2026-12-06
**Fin:** 2026-12-06 (pendiente de merge; hash por confirmar)

> `Draft` → `Aprobado` → `En progreso` → `Completado`.
> Solo el usuario cambia `Draft` a `Aprobado`.

## Descripción

S141 retira las dependencias de constructor que dejaron de leerse cuando S140
(N2) borró el fallback del `ChatEngine` en `send-message`, `continue-conversation`
y `regenerate-reply`. Es un slice de **limpieza sin cambio de comportamiento**:
los tres use cases pasan de constructores posicionales largos (19/18/18 argumentos,
con 12/13/14 de ellos muertos) a un objeto de dependencias tipado por use case
(`SendMessageDeps`, `ContinueConversationDeps`, `RegenerateReplyDeps`), se decide
que `tokenCalibration` sigue opcional y se cierra el nit de S140 sobre el probe
redundante de `fits`/`countPrompt` en `splitIntoChunks`. Los eventos SSE, errores,
títulos, resúmenes, tool calls, calibración y orden de operaciones quedan
exactamente igual.

## RFC

### Problema

El fallback de `ChatEngine` que S129 introdujo y S140 (decisión N2) eliminó dejó
**dependencias de constructor que ya nadie lee** en los tres use cases de
respuesta. El container ya las inyecta todas en el `ChatEngine`
(`app-container.ts:599-619`), de modo que las copias en los use cases son
*wiring* duplicado sin uso. Evidencia de archivo/línea (verificado contra el
código actual):

#### Lista completa de dependencias muertas

**`send-message.use-case.ts`** — constructor en `:82-102` (19 argumentos).
Solo se leen: `conversationRepository` (`:105`), `messageRepository`
(`:126,140,197`), `messageHistoryRepository` (`:112,119`), `chatEngine`
(`:147,157,199,200,228`), `tokenCalibration` (`:170`), `decayMemories` (`:215`)
y `logger` (`:219`). Muertas (12): `characterRepository` (`:86`),
`memoryRepository` (`:87`), `memoryChangeProposalRepository` (`:88`),
`promptContextBuilder` (`:89`), `playerCharacterRepository` (`:90`),
`providerRegistry` (`:91`), `getDefaultProvider` (`:93`),
`providerInstanceRepository` (`:94`), `applyAllMemoryChanges` (`:95`),
`summaryRepository` (`:96`), `contextCompaction` (`:97`) y
`generateConversationTitle` (`:98`).

**`continue-conversation.use-case.ts`** — constructor en `:70-89` (18
argumentos). Solo se leen: `conversationRepository` (`:94`), `messageRepository`
(`:115,183`), `messageHistoryRepository` (`:101,108`), `chatEngine`
(`:133,143,185,196`) y `tokenCalibration` (`:156`). Muertas (13):
`characterRepository` (`:74`), `memoryRepository` (`:75`),
`memoryChangeProposalRepository` (`:76`), `promptContextBuilder` (`:77`),
`playerCharacterRepository` (`:78`), `providerRegistry` (`:79`), `logger`
(`:80`), `getDefaultProvider` (`:81`), `providerInstanceRepository` (`:82`),
`applyAllMemoryChanges` (`:83`), `summaryRepository` (`:84`),
`contextCompaction` (`:85`) y `generateConversationTitle` (`:86`).

**`regenerate-reply.use-case.ts`** — constructor en `:72-91` (18 argumentos).
Solo se leen: `conversationRepository` (`:96`), `messageRepository`
(`:103,158`), `chatEngine` (`:118,128,160,171`) y `tokenCalibration` (`:141`).
Muertas (14): `messageHistoryRepository` (`:75`), `characterRepository` (`:76`),
`memoryRepository` (`:77`), `memoryChangeProposalRepository` (`:78`),
`promptContextBuilder` (`:79`), `playerCharacterRepository` (`:80`),
`providerRegistry` (`:81`), `logger` (`:82`), `getDefaultProvider` (`:83`),
`providerInstanceRepository` (`:84`), `applyAllMemoryChanges` (`:85`),
`summaryRepository` (`:86`), `contextCompaction` (`:87`) y
`generateConversationTitle` (`:88`).

**Qué se conserva.** `decayMemories` y `logger` **se quedan en send**
(memory-decay sweep con catch en `:213-225`); `messageHistoryRepository` **se
queda en send y continue** (cálculo de `nextPosition` y accept del último
assistant) y es muerto **solo en regenerate**. `chatEngine` es requerido en los
tres (S140 N2).

#### Por qué el review de S140 lo subestimó

`S140-review.md` (finding 3) listó solo 9 dependencias muertas
(`promptContextBuilder`, `playerCharacterRepository`, `providerRegistry`,
`logger`, `getDefaultProvider`, `providerInstanceRepository`,
`applyAllMemoryChanges`, `summaryRepository`, `contextCompaction`). La lista
completa es mayor: además de esas 9 (aunque `logger` **sí** se lee en send,
matiz que el review no aclaró), también son muertas `characterRepository`,
`memoryRepository` y `memoryChangeProposalRepository` en los tres, y
`messageHistoryRepository` en regenerate. El review no las mencionó porque las
consideró "del fallback" en bloque: todas eran consumidas **únicamente** por la
construcción del `ConversationContextLoader`/`ContextCompiler` del fallback S129
(`S129-review.md:52-57`, `S129-progress.md:229`), que S140 borró. No es un
desacuerdo de fondo, sino una enumeración incompleta; este RFC fija el conjunto
verificado completo.

#### Historia de la duplicación (S129 → S140)

1. **S129** extrajo `ConversationContextLoader` + `ContextCompiler` y dejó en
   los tres use cases un fallback que construía su propio loader/compilador
   cuando no recibía `ChatEngine` (`S129-review.md:52-57`). El review lo anotó
   como "construcción duplicada" y se difirió (`S129-progress.md:229`).
2. **S140** (N2) hizo `chatEngine` requerido y borró ese fallback
   (`S140-progress.md:186-192, 266-272`). Al borrarlo, las dependencias que
   solo alimentaban el fallback quedaron sin lector, pero S140 decidió
   **conservar la aridad 19/18/18** para no ensanchar el test plan de tipos y
   las anotó en `Deferred` (`S140-progress.md:355-359, 602-606`).
3. **S141 (este slice)** retira esas dependencias muertas y, de paso, deja de
   conservar la aridad posicional frágil (ver §Opciones consideradas).

#### Nit de S140: probe redundante de `fits`/`countPrompt`

`generate-summary.use-case.ts:525-544` (`splitIntoChunks`): cuando el bucle
exponencial sale porque `fits(start, start + good + step)` es `false` con
`step === 1` (es decir, el chunk máximo es un único mensaje y queda más
transcripción), esa misma longitud `good + step` se vuelve a evaluar en la
primera iteración de la búsqueda binaria (`bad = min(remaining, good + step) + 1`
⇒ `high = good + step`, y el primer `mid` es `ceil((good + high) / 2)`). Es una
llamada extra a `countPrompt` en ese subcaso (`step === 1`), no en todos los
chunks, sin impacto de corrección (aceptado en `S140-review.md` nit 4 y
`S140-progress.md:611-614`).

### Restricciones

- **Hexagonal.** Los cambios son de contrato interno en `application/` (forma
  del constructor) y `containers/` (wiring). Nada de `domain/` cambia su pureza;
  no se tocan puertos ni se mueve lógica entre capas.
- **Sin cambio de comportamiento.** Eventos SSE, errores, títulos, resúmenes,
  tool calls, calibración y orden de operaciones idénticos. Es una refactor
  mecánica de *cómo se pasan* las dependencias, no de *qué* hacen los use cases.
- **Sin tocar ratios de S138** (`context-policy.ts` intacto) **ni contratos de
  tokenizer de S139** (`TokenCounterPort`, `TokenCalibrationPort`,
  `BoundTokenCounter` y sus fakes intactos). `tokenCalibration` puede quedar
  opcional sin violar S140 N1 (que hizo **requeridos sus métodos**, no la
  inyección del puerto).
- **Sin RAG / embeddings.** No se abre el epic RAG.
- **Sin version bump, tag, publish ni release.** El root sigue en la versión
  actual; la limpieza se documentará bajo `[Unreleased]` en la etapa de docs
  (AGENTS.md §9), sin mover `[Unreleased]` a una versión.
- **Compatibilidad interna container/tests.** Los 9 sitios de construcción son
  solo el container (3) y los helpers de test (6, dos por use case); no hay
  otros `new SendMessageUseCase(`/`new ContinueConversationUseCase(`/
  `new RegenerateReplyUseCase(` en el repo (verificado por grep).
- **`chatEngine` sigue requerido en tiempo de compilación.** Con el objeto de
  dependencias, un `XDeps` sin `chatEngine` debe fallar en typecheck (se
  conserva la garantía que hoy dan los `@ts-expect-error` de S140 N2).
- **500 líneas / nombres en inglés / prosa en español.** Los comentarios e
  identificadores siguen en inglés; el doc en español.

### Opciones consideradas

#### D1 — Forma del constructor

| Opción | Ventajas | Costes | ¿Elegida? |
| ------ | -------- | ------ | --------- |
| A. Mantener constructores posicionales y solo borrar los parámetros muertos | Cambio mínimo; la firma posicional ya existe y los tests solo recortan args | La aridad sigue posicional y frágil (19→7 / 18→5 / 18→4); cualquier dependencia futura vuelve a desplazar posiciones; no aprovecha el precedente `ChatEngine`/`GenerateSummaryDeps` | No |
| B. Reemplazar por un objeto de dependencias tipado por use case (`SendMessageDeps`, `ContinueConversationDeps`, `RegenerateReplyDeps`) con `constructor(private readonly deps: XDeps)` y `this.deps.x` | Autodocumentado; imposible pasar deps muertas por posición ni reordenar accidentalmente; alineado con `ChatEngineDeps` (`chat-engine.service.ts:62-83`) y `GenerateSummaryDeps` (`generate-summary.use-case.ts:77-82`); borrar una dependencia ya no desplaza el resto | Refactor mecánico de 3 constructores + `this.*` + 3 sitios de container + 6 helpers de test | **Sí** |

#### D2 — `tokenCalibration` opcional vs requerido

| Opción | Ventajas | Costes | ¿Elegida? |
| ------ | -------- | ------ | --------- |
| A. Mantener opcional (`tokenCalibration?: TokenCalibrationPort`) | Sin churn en tests/evals; el container siempre lo inyecta (`app-container.ts:423,645,666,687`); el guard `if (reply.usage && this.tokenCalibration)` (`:170` en send) ya es correcto; `ChatEngineDeps.tokenCalibration?` y la calibración del `ContextCompiler` ya son opcionales; S140 N1 solo hizo requeridos los **métodos** del puerto, no la inyección; no hay bug latente | Un ausente sigue siendo legal (comportamiento legacy sin calibración) | **Sí** |
| B. Hacerlo requerido | Elimina el `?` y el guard de nulidad | Obliga a todos los tests/evals a inyectar un stub de calibración; contradice la decisión S140 N1 y el contrato `ChatEngineDeps.tokenCalibration?`; sin justificación funcional hoy (la producción siempre lo pasa y el use case lo comprueba) | No |

#### D3 — probe redundante de `fits`/`countPrompt`

| Opción | Ventajas | Costes | ¿Elegida? |
| ------ | -------- | ------ | --------- |
| A. Tras el bucle exponencial distinguir si salió **agotado** (`good + step > remaining`) o por **probe fallido**; en el segundo caso usar `high = good + step - 1`, en el primero `high = remaining`. Añadir un test de conteo de probes (contador instrumentado, no wall-clock) | Elimina la llamada extra por chunk; límites idénticos bajo la monotonía documentada de `countPrompt` (los fakes y `gpt-tokenizer` son monótonos; el factor de calibración está clampado a `[0.5, 2.0]`); el test fija la no-regresión | Cambio sutil en la búsqueda; hay que razonar el caso `step === 1` y conservar la regla de mensaje único | **Sí** |
| B. Documentar y diferir | Sin cambios de algoritmo | Deja una llamada redundante por chunk y un nit abierto en Deferred | No |

#### D4 — Interfaces independientes vs base compartida

| Opción | Ventajas | Costes | ¿Elegida? |
| ------ | -------- | ------ | --------- |
| A. Tres interfaces independientes, sin base compartida | Cada `XDeps` refleja exactamente lo que ese use case lee (send tiene `decayMemories` y `logger`; regenerate no tiene `messageHistoryRepository`); sin acoplamiento artificial entre use cases con conjuntos distintos | Tres interfaces a declarar | **Sí** |
| B. Base compartida (`ContinueConversationDeps extends SendMessageDeps` o similar) | Menos repetición | Forzaría una jerarquía que no se corresponde con los conjuntos reales (send ⊃ continue ⊃ regenerate no es una cadena limpia: send añade `decayMemories`/`logger`, regenerate quita `messageHistoryRepository`); acoplamiento innecesario | No |

### Decisión

Se eligen **D1 → B**, **D2 → A**, **D3 → A**, **D4 → A**.

1. **D1 (objeto de dependencias).** Los tres constructores pasan a
   `constructor(private readonly deps: XDeps) {}` y todas las referencias
   `this.<dep>` pasan a `this.deps.<dep>`. No hay base compartida (D4). Las
   interfaces finales propuestas:

   ```ts
   export interface SendMessageDeps {
     conversationRepository: ConversationRepository
     messageRepository: MessageRepository
     messageHistoryRepository: MessageHistoryRepository
     logger: Logger
     decayMemories: DecayConversationMemoryUseCase
     chatEngine: ChatEngine
     tokenCalibration?: TokenCalibrationPort
   }

   export interface ContinueConversationDeps {
     conversationRepository: ConversationRepository
     messageRepository: MessageRepository
     messageHistoryRepository: MessageHistoryRepository
     chatEngine: ChatEngine
     tokenCalibration?: TokenCalibrationPort
   }

   export interface RegenerateReplyDeps {
     conversationRepository: ConversationRepository
     messageRepository: MessageRepository
     chatEngine: ChatEngine
     tokenCalibration?: TokenCalibrationPort
   }
   ```

   Se descarta explícitamente **D1-A** (posicional): conservaría una aridad
   frágil sin autodocumentación y desaprovecharía el precedente ya establecido
   por `ChatEngine` (objeto completo) y `GenerateSummaryDeps` (cola opcional).

2. **D2 (`tokenCalibration` opcional).** Se mantiene `tokenCalibration?` en los
   tres `XDeps` y el guard `if (reply.usage && this.deps.tokenCalibration)`.
   Justificación: la producción siempre lo inyecta (`app-container.ts:423`), el
   guard ya es correcto, y `ChatEngineDeps.tokenCalibration?`/`ContextCompiler`
   mantienen la misma opcionalidad. Hacerlo requerido rompería la paridad con
   S140 N1 y obligaría a stubs sin necesidad. Se descarta **D2-B**.

3. **D3 (fix del probe).** En `splitIntoChunks` (`generate-summary.use-case.ts`
   `:525-544`), sustituir `const bad = Math.min(remaining, good + step) + 1; let
   high = bad - 1` por:

   ```ts
   const exhausted = good + step > remaining
   const high = exhausted ? remaining : good + step - 1
   ```

   y mantener `let low = good`. Bajo la monotonía documentada de `countPrompt`,
   los límites de chunk son **idénticos**: si el bucle salió agotado,
   `remaining` es candidato válido y la búsqueda explora `(good, remaining]`;
   si salió por probe fallido, `good + step` ya se sabe que no cabe y el mayor
   candidato es `good + step - 1`. Se descarta **D3-B** (documentar y diferir).
   Se añade un test de conteo de probes (ver §Plan de eval).

4. **D4 (interfaces independientes).** Sin base compartida; cada `XDeps` es
   independiente y declara solo lo que su use case lee.

#### Decisiones confirmadas por el usuario (2026-12-06)

Confirmadas al aprobar el RFC; priman sobre cualquier redacción genérica:

1. **D1 → B** (objeto de dependencias tipado por use case).
2. **D2 → A** (`tokenCalibration` sigue opcional).
3. **D3 → A** (fix del probe redundante + test de conteo de probes).
4. **D4 → A** (tres interfaces independientes, sin base compartida).
5. **CHANGELOG:** entrada breve bajo `[Unreleased]` en la etapa de docs, sin
   bump ni movimiento de `[Unreleased]` a una versión.
6. **Alcance:** solo send/continue/regenerate; no se revisan otras aridades.

**Garantía en tiempo de compilación.** Con el objeto de dependencias, los
`@ts-expect-error` "withoutChatEngine" de S140
(`send-message.use-case.test.ts:1565-1589`,
`continue-conversation.use-case.test.ts:546-581`,
`regenerate-reply.use-case.test.ts:561-596`) se reescriben para omitir
`chatEngine` del objeto `XDeps` (manteniendo el `@ts-expect-error` que demuestra
que `chatEngine` es requerido). Los helpers `build*UseCaseWithEngine` dejan de
arrastrar las dependencias muertas en el use case (el `buildRealChatEngine` de
`chat-engine-usage-harness.ts` **sigue** necesitándolas para construir el
`ChatEngine` real, y no cambia).

### Fuera de alcance

- **RAG / embeddings** (mensajes/lorebooks, reranking, memoria
  cross-conversation, FTS5/ANN/sqlite-vec).
- **Ratios de S138** (`context-policy.ts` no se toca).
- **Contratos de tokenizer de S139** (`TokenCounterPort`,
  `TokenCalibrationPort`, `BoundTokenCounter`, fakes y golden no cambian).
- **Persistencia de calibración** y **settings UI del tokenizer**.
- **Cualquier otra deuda de constructores** fuera de send/continue/regenerate
  (p. ej. otros use cases con aridad larga no se revisan aquí).
- **Version bump / tag / publish / release.** Root sin cambios; la entrada de
  CHANGELOG va bajo `[Unreleased]` y sin bump.

## Plan de eval

Este slice es **limpieza sin cambio de comportamiento**, así que el plan es de
**equivalencia / no-regresión**, no de mejora de una métrica de memoria o
contexto:

- **Fixtures / escenarios:**
  1. **Equivalencia de `splitIntoChunks` (ya existente).** Los tests
     `S140-N3-EQ` (`generate-summary.use-case.test.ts:883-932`) comparan la
     implementación contra una **copia local del greedy** de referencia
     (contador exacto, legacy y sin contador, incluyendo el mensaje único
     sobredimensionado). Tras el fix D3 deben seguir en verde con **0 diffs**;
     esto demuestra que los límites de chunk no cambian.
  2. **Probe-count de `fits` (nuevo, S141-N3-PROBE).** Un contador falso
     **instrumentado** cuenta las invocaciones de `countPrompt` (no wall-clock).
     Escenario dirigido al caso `step === 1`: dos mensajes donde el primero cabe
     y el segundo no (con un `countPrompt` que hace fallar la longitud 2 pese a
     que el chequeo aditivo pasaría, para ejercitar la segunda condición de
     `fits`). Antes del fix hay una llamada extra (el probe `good + step` se
     repite en la búsqueda binaria); después hay exactamente el número mínimo
     de llamadas. El umbral es el **conteo exacto mínimo**, no un margen.
  3. **No-regresión de calibración.** Los tests `S139-CAL-2` de los tres use
     cases (send/continue/regenerate) y el harness `buildUsageChatEngine` siguen
     en verde: la calibración converge a `R` (no `√R`) con el denominador raw
     (`prepared.rawEstimatedInputTokens ?? prepared.manifest.estimatedInputTokens`).
  4. **Comportamiento de los tres use cases.** Todos los tests existentes de
     `send-message`, `continue-conversation` y `regenerate-reply` (errores,
     títulos, `done`, tool calls, memory proposals, decay sweep) siguen en verde
     tras el cambio de constructor.
- **Baseline:** el estado actual en `master` (`9a62e01`): 188 archivos / 1336
  tests backend, 123 evals, 99 archivos / 534 tests frontend, `pnpm check`
  7/7 + typecheck 5/5 + lint 5/5, `pnpm build` 4/4, `pnpm audit --prod` limpio.
- **Umbral:** **0 diffs** en equivalencia de chunking y en el comportamiento de
  los use cases; el probe-count alcanza el mínimo exacto; todos los gates en
  verde (sin test rojo restante). No se exige mejora de ninguna métrica de
  tokens porque no hay cambio de comportamiento.

## Criterios de aceptación

- [x] `SendMessageDeps`, `ContinueConversationDeps` y `RegenerateReplyDeps`
      declarados (interfaces independientes, sin base compartida) junto a sus
      use cases; cada uno lista solo las dependencias que su use case lee.
- [x] Los tres constructores pasan a `constructor(private readonly deps: XDeps)`
      y todas las referencias internas son `this.deps.<x>`; no queda ningún
      parámetro posicional.
- [x] Dependencias muertas eliminadas de los tres constructores:
      send (12), continue (13), regenerate (14), según la lista verificada;
      `logger`/`decayMemories` permanecen en send y `messageHistoryRepository`
      en send/continue.
- [x] `chatEngine` es **requerido en tiempo de compilación** en los tres `XDeps`
      (un objeto sin `chatEngine` no compila); los `@ts-expect-error` de S140 N2
      se reescriben contra el objeto `XDeps` y no contra posiciones.
- [x] `tokenCalibration` sigue **opcional** en los tres `XDeps` y el guard
      `if (reply.usage && this.deps.tokenCalibration)` se conserva.
- [x] `splitIntoChunks` aplica el fix D3 (`exhausted` + `high` ajustado) y los
      tests `S140-N3-EQ` siguen en verde con 0 diffs; el nuevo test
      `S141-N3-PROBE` fija el conteo mínimo de `countPrompt`.
- [x] Container (`app-container.ts:626-688`) actualizado a los tres objetos de
      dependencias; los 6 helpers de test actualizados y sin arrastrar deps
      muertas en el use case.
- [x] Sin cambios en `context-policy.ts` (S138), ni en `TokenCounterPort`/
      `TokenCalibrationPort`/`BoundTokenCounter`/golden (S139), ni en RAG.
- [x] Tests backend/frontend, `pnpm --filter @workspace/backend eval`,
      `pnpm check`, `pnpm build`, `pnpm audit --prod` y `git diff --check` en
      verde; **0 diffs** de comportamiento.
- [x] Sin version bump ni movimiento de `[Unreleased]` a una versión; la
      limpieza queda documentada bajo `[Unreleased]`.

## Red tests

- **Comandos:**
  - `pnpm --filter @workspace/backend typecheck`
  - `pnpm --filter @workspace/backend exec vitest run generate-summary --reporter=dot`
- **Fallo esperado:**
  - **Typecheck rojo:** los tipos `SendMessageDeps`/`ContinueConversationDeps`/
    `RegenerateReplyDeps` todavía no existen (`TS2724`) y los helpers/container
    siguen usando constructores posicionales (`TS2554`). Los `@ts-expect-error`
    de T2/T4 aparecen como `TS2578` (directiva sin usar) porque el tipo aún no
    resuelve; deben quedar consumidos en verde por `TS2741`/`TS2353`.
  - **Runtime rojo (`S141-N3-PROBE`):** el contador instrumentado recibe
    `[1,2,2]` porque el código actual re-evalúa el probe fallido en la búsqueda
    binaria; tras el fix D3 debe recibir `[1,2]`. Los `S140-N3-EQ` siguen
    verdes (0 diffs de límites).
- **Salida relevante (2026-12-06):**
  - **Typecheck:** 12 errores, 4 por archivo de test: `TS2724` en la importación
    del tipo, dos `TS2554` («Expected 17-18 arguments» / «18-19», got 1) en el
    helper y el probe, y un `TS2578` en la línea del exceso de propiedad.
  - **Vitest `generate-summary`:** 1 fallo / 27 pasados:
    `AssertionError: expected [ 1, 2, 2 ] to deeply equal [ 1, 2 ]` en
    `generate-summary.use-case.test.ts:947`; el resultado de chunks
    `[[m0],[m1]]` ya coincide.

## Decisiones

Se implementan las cuatro decisiones aprobadas en el RFC, sin reabrirlas:

- **D1-B — objeto de dependencias tipado.** Los tres use cases declaran y
  exportan su propia interfaz (`SendMessageDeps` con 7 claves,
  `ContinueConversationDeps` con 5, `RegenerateReplyDeps` con 4) y el constructor
  pasa a `constructor(private readonly deps: XDeps) {}`, con todas las lecturas
  internas en `this.deps.<x>`. No quedan parámetros posicionales. Las claves
  declaradas coinciden exactamente con las que cada use case lee: send conserva
  `messageHistoryRepository`, `logger` y `decayMemories`; continue conserva
  `messageHistoryRepository`; regenerate no lleva `messageHistoryRepository`.
- **D4-A — interfaces independientes.** Sin base compartida; cada `XDeps`
  declara solo lo que su use case lee (send ⊃ continue no es una cadena limpia
  respecto a regenerate, así que no se fuerza jerarquía).
- **D2-A — `tokenCalibration?` sigue opcional.** No se hizo requerido: S140 N1
  solo exigió los **métodos** del puerto, no la inyección, y el guard
  `if (reply.usage && this.deps.tokenCalibration)` ya era correcto. El container
  sigue inyectándolo en los tres sitios.
- **D3-A — fix del probe redundante en `splitIntoChunks`.**
  `generate-summary.use-case.ts` sustituye `bad`/`high` por
  `const exhausted = good + step > remaining` y
  `high = exhausted ? remaining : good + step - 1`. Además de eliminar la
  repetición inmediata del probe fallido en el subcaso `step === 1`, el fix
  también evita el re-probe terminal de `good + step` cuando el prefijo máximo
  es exactamente `good + step - 1` (review nit 1): el conteo de llamadas es igual
  o menor y los límites no cambian bajo la monotonía documentada de
  `countPrompt`. `low = good`, la regla de mensaje único y el chequeo aditivo
  quedan intactos.

Decisiones de implementación aprendidas:

- **Container.** `app-container.ts` pasa los tres objetos de dependencias;
  send/continue mantienen `messageHistoryRepository: messageRepository` y
  regenerate lo omite. Sigue siendo el único punto de wiring de producción.
- **Helpers de test.** `build*UseCaseWithEngine` conservan la **firma posicional
  de engine-wiring** porque `buildRealChatEngine` sigue necesitando el wiring
  completo para construir el `ChatEngine` real; lo único que cambia es el objeto
  que recibe el use case. Así los call sites de los tests no se reescriben.
- **Contratos T1–T4 type-only.** Los helpers `assert*DepsContract` son
  intencionadamente de solo tipo: se referencian con `void fn` y nunca se
  ejecutan, cubriendo `satisfies XDeps`, `tokenCalibration` opcional y el exceso
  de propiedad con `@ts-expect-error`. Los antiguos probes posicionales de S140
  y los `*BaseArgs` se retiraron.
- **Sin cambio de comportamiento.** Eventos SSE, errores, títulos, resúmenes,
  tool calls, decay sweep, calibración y orden de operaciones son idénticos; el
  cambio es de forma del constructor y del conteo de probes, no de resultados.

## Verificación

Ejecutada por el orquestador el 2026-12-06 sobre el HEAD de la rama:

- `pnpm --filter @workspace/backend typecheck`: **verde**.
- `pnpm --filter @workspace/backend exec vitest run generate-summary
  send-message continue-conversation regenerate-reply`: **4 archivos / 53 tests
  en verde**, incluido `S141-N3-PROBE` con `[1, 2]` (antes `[1, 2, 2]`) y todos
  los `S140-N3-EQ` con 0 diffs.
- `pnpm --filter @workspace/backend test -- --reporter=dot`: **188 archivos /
  1337 tests en verde**.
- `pnpm check`: **arch 7/7, typecheck 5/5, lint 5/5**.
- `git diff --check`: **limpio** (sin salida).
- `pnpm --filter @workspace/frontend exec vitest run`: **99 archivos / 534 tests
  en verde** (etapa de release).
- `pnpm --filter @workspace/backend eval`: **6 archivos / 123 tests en verde**
  (etapa de release).
- `pnpm build`: **4/4 tareas** correctas (etapa de release).
- `pnpm audit --prod`: **sin vulnerabilidades conocidas** (etapa de release).
- Release dry-run de empaquetado: **no aplica** (sin cambios de dependencias,
  lockfile, módulos nativos ni empaquetado).
- Prueba manual de UI: **no aplica** (sin cambios de UI ni de comportamiento
  observable).

## Review

- **Estado:** PASS
- **Informe:** `docs/10-slices/S141-review.md`
- **Bloqueantes resueltos:** ninguno; no hubo blockers ni majors.
- **Nit 1** (el test plan infravaloraba el alcance del fix D3): resuelto en esta
  etapa de docs, corrigiendo el riesgo 5 de `S141-test-plan.md`.
- **Nit 2** (los helpers de contrato son type-only y no detectan una dependencia
  declarada pero no leída): informativo, diferido en `Deferred`.

## Deferred

- **Nit 2 del review.** Los helpers `assert*DepsContract` solo comprueban el
  contrato en tiempo de compilación; una futura dependencia declarada pero no
  leída no la detectarían. La cubren `check:arch`/review. Sin acción ahora.
- **Monotonía de `countPrompt`.** Supuesto documentado desde S140 y premisa del
  fix D3; si una implementación dejara de ser monótona, los límites de chunk
  podrían cambiar. Fakes y `gpt-tokenizer` son monótonos y el factor de
  calibración está clampado a `[0.5, 2.0]`.

## Riesgos

| Riesgo | Prob. | Impacto | Mitigación |
| ------ | ----- | ------- | ---------- |
| Un cambio de firma rompe un sitio de construcción no previsto | Baja | Medio | Grep verificado: solo 9 sitios (3 container + 6 tests); typecheck rojo → verde los detecta; `pnpm check` cubre typecheck de los 5 paquetes |
| Eliminar una dependencia que en realidad se lee (p. ej. `logger`/`decayMemories` en send, `messageHistoryRepository` en send/continue) | Baja | Alto | Lista muerta verificada contra el código y las lecturas `this.*`; la decisión explícita conserva `logger`+`decayMemories` (send) y `messageHistoryRepository` (send/continue) |
| El fix D3 altera un límite de chunk de forma sutil | Media | Alto | Tests `S140-N3-EQ` existentes contra la copia local del greedy (0 diffs, contador exacto/legacy/sin contador, mensaje único); monotonía de `countPrompt` documentada; test nuevo `S141-N3-PROBE` |
| El objeto de dependencias pierde la garantía de `chatEngine` requerido | Baja | Medio | `chatEngine` es campo requerido de `XDeps` (sin `?`); `@ts-expect-error` reescrito contra el objeto; typecheck lo verifica |
| Hacer `tokenCalibration` requerido por inercia | Baja | Bajo | Decisión D2-A explícita (opcional), coherente con S140 N1 y `ChatEngineDeps`; el guard se conserva |
| Refactor toca más de 5 archivos y el implementador se pierde | Media | Bajo | 3 use cases + 3 helpers de test + container + harness = ~8 archivos; cambio mecánico y secuencial; el slice doc es el handoff |

## Commits

En la rama `chore/S141-constructor-cleanup`:

1. `7d32a7a` `docs(slice): add S141 RFC`
2. `f89711c` `docs(slice): approve S141 RFC and record decisions`
3. `9889325` `docs(slice): add S141 test plan`
4. `566b844` `test(conversation): add S141 red tests for typed deps and fits probe`
5. `62e3811` `refactor(conversation): switch reply use cases to typed deps`
6. `5d91c51` `fix(summary): avoid redundant chunk probe`
7. `4e8260f` `docs(slice): add S141 review report`
8. `6098d99` `docs(slice): complete S141 documentation`
9. `d00cdf5` `docs(slice): record S141 release readiness`
10. `docs(slice): mark S141 complete after merge` — **hash pendiente** (este
    cambio)

El slice se mergeó con squash en `2d2918b` (PR #169) el 2026-12-06; CI verde en
la PR y en `master`. Las entradas de `CHANGELOG` quedan bajo `[Unreleased]` para
el próximo lote de release.
