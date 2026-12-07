# S141 — Test plan (constructores tipados send/continue/regenerate + probe `fits`)

**Estado:** En progreso · **Rama:** `chore/S141-constructor-cleanup` · **Base:** `master`
**Contrato de referencia:** `S141-progress.md` (RFC aprobado + «Decisiones confirmadas 2026-12-06») · formato `S140-test-plan.md`.

> Contratos cerrados (no reabrir): D1-B (objeto `XDeps` independiente, sin base compartida); D2-A
> (`tokenCalibration?` opcional); D3-A (`exhausted` + `high` ajustado); D4-A (tres interfaces). `chatEngine`
> requerido en los tres. `buildRealChatEngine(deps)` **no cambia** (sigue necesitando el wiring completo para
> construir el `ChatEngine`). Sin cambio de comportamiento: eventos SSE, errores, títulos, resúmenes, tool calls,
> decay sweep y calibración idénticos.

## Matriz (un caso por criterio + negativos)

| ID | Criterio | Dónde | Aserción exacta | Red porque (hoy) | Tipo |
|----|----------|-------|-----------------|------------------|------|
| S141-T1 | `XDeps` exportado + constructor `(deps)` | `send/continue/regenerate-reply.use-case.test.ts` | `const d = {conversationRepository, messageRepository, messageHistoryRepository, logger, decayMemories, chatEngine} satisfies SendMessageDeps; void new SendMessageUseCase(d)` (idem continue sin `logger`/`decayMemories`; regenerate sin `logger`/`decayMemories`/`messageHistoryRepository`) | `SendMessageDeps` no exportado (TS2304) y `new XUseCase({…})` → TS2554 «Expected 19/18/18 args, got 1» | typecheck (positivo) |
| S141-T2 | `chatEngine` requerido | reescribir los 3 probes S140 `withoutChatEngine` | `// @ts-expect-error` sobre `new SendMessageUseCase({ …todas las keys salvo chatEngine… })` → TS2741 | objeto no asignable a constructor posicional (TS2554) antes del refactor; tras él, TS2741 solo por `chatEngine` | typecheck (negativo) |
| S141-T3 | `tokenCalibration` opcional | mismo objeto `satisfies` de T1 | el literal **omite** `tokenCalibration` y aun así `satisfies SendMessageDeps` | positivo: compila solo si `tokenCalibration?` es opcional | typecheck (positivo) |
| S141-T4 | deps muertas no aceptadas | junto a T1 | `// @ts-expect-error` sobre `const dead: SendMessageDeps = { …d, characterRepository: buildCharacterRepo() }` → TS2353 (excess property) | `characterRepository` (muerto en los 3) ya no es key | typecheck (negativo) |
| S141-N3-PROBE | fix D3 elimina el probe redundante | `generate-summary.use-case.test.ts` | instrumentado: `lengths.toEqual([1, 2])` (ver §Probe trace) | `[1, 2, 2]` ≠ `[1, 2]` | runtime |
| S141-N3-EQ | límites de chunk 0 diffs | `generate-summary.use-case.test.ts` | **sin cambios**: `S140-N3-EQ` × {exact, legacy, sin contador} × budget + mensaje único sobredimensionado | ya verde; es pin de no-regresión | runtime (pin) |
| S141-REG | comportamiento idéntico | los 3 `.use-case.test.ts` | **sin cambios**: errores, `done`, títulos, tool calls, memory proposals, decay, `S139-CAL-2` | ya verde; pin | runtime (pin) |
| S141-CONTAINER | 9 sitios compilan | `app-container.ts` + 6 helpers | `pnpm --filter @workspace/backend typecheck` verde | container/helpers posicionales → TS2554 | typecheck |

## Fixtures / helpers (no duplicar)

- **Reutilizar:** `createFakeBoundTokenCounter` (`test-utils/tokenizer.ts`); `buildChunkMessage`/`buildChunkCorpus`
  (`generate-summary.use-case.test.ts`); builders locales por archivo (`buildConversationRepo`, `buildMessageRepo`,
  `buildMessageHistoryRepository`, `buildLogger`, `decayMemories`, etc.); `makeStubChatEngine`/`buildUsageChatEngine`
  (`test-utils/chat-engine-usage-harness.ts`).
- **Nuevo (N3-PROBE):** contador instrumentado inline — `countText: () => 0`, `countPrompt: (_s, prefix) => { lengths.push(prefix.length); return prefix.length * 100 }` — sin wall-clock.

## Probe trace (confirmado contra `generate-summary.use-case.ts:500-548`)

Fixture: `messages = [buildChunkMessage(0,"a"), buildChunkMessage(1,"b")]`; `countText: () => 0` ⇒ coste aditivo
`2`/msg (cumulative `[0,2,4]`, 4 ≤ 150 ⇒ el chequeo aditivo **pasa** en longitud 2); `countPrompt = prefix.length*100`
⇒ longitud 1 = 100 ≤ 150 ✓, longitud 2 = 200 > 150 ✗ (solo falla el chequeo exacto); `budget = 150`.

- **Antes del fix (rojo):** guard `fits(0,1)` → `[1]`; exp-loop `fits(0,2)` → `[2]`; `bad = min(2,2)+1 = 3`,
  `high = 2`, binary `mid = ceil((1+2)/2) = 2` → `fits(0,2)` → `[2]`. **`lengths = [1,2,2]` (3 llamadas).**
- **Después del fix (verde):** `exhausted = (1+1 > 2) = false` ⇒ `high = 2-1 = 1 = low` ⇒ sin iteración binaria.
  **`lengths = [1,2]` (2 llamadas).** Resultado de chunk idéntico: `[[m0],[m1]]`.

```ts
it("S141-N3-PROBE: the step===1 probe is not recounted", () => {
  const messages = [buildChunkMessage(0, "a"), buildChunkMessage(1, "b")]
  const lengths: number[] = []
  const counter = createFakeBoundTokenCounter({
    countText: () => 0,
    countPrompt: (_systemPrompt, prefix) => {
      lengths.push(prefix.length)
      return prefix.length * 100
    },
  }) as unknown as BoundTokenCounter

  const chunks = splitIntoChunks(messages, "TestChar", "es", 150, counter)
  expect(chunks).toEqual([[messages[0]], [messages[1]]])
  expect(lengths).toEqual([1, 2]) // red ahora: [1, 2, 2]
})
```

## Commands

```sh
# ROJO (tipo) — SendMessageDeps/ContinueConversationDeps/RegenerateReplyDeps not found; TS2554 en container+helpers+probes
pnpm --filter @workspace/backend typecheck
# ROJO (runtime) — lengths [1,2,2] vs [1,2]
pnpm --filter @workspace/backend exec vitest run generate-summary

# VERDE (tras implementación)
pnpm --filter @workspace/backend exec vitest run generate-summary        # N3-PROBE + N3-EQ
pnpm --filter @workspace/backend exec vitest run send-message            # T1-T4 + REG + S139-CAL-2
pnpm --filter @workspace/backend exec vitest run continue-conversation
pnpm --filter @workspace/backend exec vitest run regenerate-reply
pnpm --filter @workspace/backend typecheck                               # container + helpers + probes
pnpm --filter @workspace/backend test                                    # suite completa
pnpm check:arch && pnpm check && pnpm build
```

## Migración de helpers (guía, no código)

- `buildRealChatEngine(deps)` **queda igual**: sigue recibiendo el wiring completo (`characterRepository`,
  `memoryRepository`, `providerRegistry`, …) para construir el `ChatEngine` real. Lo que cambia es que el **use case**
  recibe solo su objeto `XDeps` (`{conversationRepository, messageRepository, messageHistoryRepository, [logger, decayMemories], chatEngine: engine, tokenCalibration}`).
- Los `build*UseCaseWithEngine` (los 6 = 2 por use case: el factory + el probe `withoutChatEngine`) son los únicos que
  cambian de firma. Los wrappers finos (`buildSendMessageUseCase` en `:1367`, `buildUseCase` en `:1285`) siguen
  pasando repos/providers por parámetro y construyen el objeto `XDeps` al final — **no reescribir cada call site**; un
  factory con defaults (`Partial<XDeps>`) es más limpio que seguir encadenando 17 argumentos.
- **Probes posicionales S140 obsoletos:** `sendMessageUseCaseWithoutChatEngine` (`:1565`),
  `continueConversationUseCaseWithoutChatEngine` (`:546`), `regenerateReplyUseCaseWithoutChatEngine` (`:561`) se
  **reescriben a objeto** (se conserva el `@ts-expect-error`, ahora sobre la key faltante `chatEngine`); los type-alias
  `SendMessageBaseArgs`/`ContinueConversationBaseArgs`/`RegenerateReplyBaseArgs` quedan muertos y se eliminan.

## No se prueba (intencionalmente)

- **Comportamiento:** sin aserciones nuevas de eventos/errores/títulos/tool calls/decay; solo se confirma que los tests
  existentes siguen verdes (equivalencia).
- **CHANGELOG / docs / version bump:** etapa de docs de S141.
- **S138 (ratios) / S139 (contratos tokenizer) / RAG:** sin re-validación más allá de los tests existentes.
- **Wall-clock del probe:** solo se aserta la secuencia exacta de longitudes `[1,2]`, no tiempos ni `mock.calls.length`.
- **UI/Playwright:** no aplica (refactor interno).

## Riesgos / ambigüedades (el autor NO debe adivinar)

1. **`@ts-expect-error` de key faltante puede quedar verde por la razón equivocada.** Antes del refactor, el objeto no
   es asignable al constructor **posicional** (TS2554) y el tipo `SendMessageDeps` ni existe (TS2304): la directiva se
   «consume» por ese error, no por el `chatEngine` ausente. **Mitigación:** (a) el objeto del probe debe incluir
   **todas** las keys requeridas salvo `chatEngine` (cada una con su builder tipado), de modo que el único error sea
   TS2741; (b) en verde, self-check: añadir `chatEngine: makeStubChatEngine()` al literal debe producir
   «Unused '@ts-expect-error' directive». Distinguir explícitamente el **red de ahora** (TS2304/TS2554, tipos no
   exportados/constructor posicional) de la **aserción verde final** (TS2741 solo por `chatEngine`).
2. **`tokenCalibration` opcional sin `@ts-expect-error`.** T3 es **positivo** (`satisfies` sin `tokenCalibration`);
   no inventar un negativo que haga fallar su ausencia.
3. **N3-PROBE acoplado a detalle de implementación.** Asertar solo `lengths.toEqual([1,2])` + el resultado de chunk;
   no asumir que `fits` llamará a `countPrompt` un número concreto más allá de ese mínimo. Si `countText` no fuera `0`
   o el budget cambiara, el trace cambia — mantener `budget=150` y `countText: () => 0` fijos (aditivo 4 ≤ 150).
4. **Sobre-refactor de helpers.** Cambiar solo el núcleo de construcción (`build*UseCaseWithEngine` + probes);
   conservar los wrappers finos. No arrastrar dependencias muertas al objeto `XDeps` (T4 lo detecta).
5. **Corrección al RFC:** «una llamada extra por chunk» (RFC :114) es impreciso — la repetición inmediata del probe
   solo ocurre en el sub-caso `step === 1` (primer prefijo cabe, el segundo no). Para `step ≥ 2` (potencias de 2) el
   primer `mid` binario sigue siendo `good + ceil(step/2)`; cuando el prefijo máximo es exactamente `good + step - 1`,
   el código anterior volvía a sondear `good + step` al final y el nuevo lo evita, así que el conteo de llamadas es
   igual o menor y los límites no cambian. El fix D3 (`high = exhausted ? remaining : good + step - 1`) es
   equivalente al `bad`/`high` anterior en límites; S140-N3-EQ con 0 diffs es la prueba de que no cambió ningún borde.
