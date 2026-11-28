# S139 — Review

**Estado:** PASS WITH NOTES
**Revisor:** slice-reviewer
**Fecha:** 2026-11-28

## Hallazgos

### Ronda 1 — BLOCKED

**M1 (major, bloqueante): el ratio de calibración se alimentaba con el estimado
ya calibrado.** Los use cases pasaban `prepared.manifest.estimatedInputTokens`
a `TokenCalibrationPort.record(...)`; ese estimado ya venía multiplicado por el
factor de calibración. La caché calcula `instant = observed / estimated`, así que
desde la segunda observación `instant = R / ratio` y el EWMA convergía a `√R`,
no a `R` (subcalibración y riesgo de desbordar la ventana). El eval no lo
detectaba porque llamaba a `cache.record(160, 100)` con un estimado raw
constante y nunca recorría el ciclo real.

**Resuelto en `9c8de89`:** `BoundTokenCounter.countPromptRaw` (sin factor),
`ContextManifestDTO.rawEstimatedInputTokens` y `record(...)` usando el raw en
send/continue/regenerate. Tests de regresión:
`S139-CAL-3` recorre `resolve → countPromptRaw → record` diez veces con
`observed = raw × 1.6` y exige convergencia a 1,6 (no a √1,6);
`S139-CAL-2` comprueba que el use case registra 100 aunque el manifiesto
calibrado sea 160.

### Ronda 2 — PASS WITH NOTES

**M1 verificado como resuelto**

- `BoundTokenCounter.countPromptRaw?` (`token-counter.port.ts:29-38`) es el
  conteo sin factor usado como denominador.
- `GptTokenizerCounter` factoriza `countPromptWith(..., withCalibration)` y
  conecta `countPrompt → true` y `countPromptRaw → false`
  (`gpt-tokenizer-counter.ts:87-90,136-199`). Para una familia desconocida el
  raw usa `estimateScriptAwareTokens` sin `Math.ceil(× ratio)`; para una familia
  exacta el flag es irrelevante porque el ratio ya es `null`.
- `ContextCompiler` calcula `rawEstimatedInputTokens` con
  `counter.countPromptRaw?.(...)` y fallback a `estimatedInputTokens / factor`
  (`context-compiler.service.ts:198-213`), y lo añade al manifiesto. El
  `estimatedInputTokens` visible sigue siendo el calibrado; `toolTokens` no
  cambia.
- Los tres use cases pasan
  `manifest.rawEstimatedInputTokens ?? manifest.estimatedInputTokens`
  (`send-message.use-case.ts:214-215`, `regenerate-reply.use-case.ts:185-186`,
  `continue-conversation.use-case.ts:200-201`).
- No hay doble conteo: `rawEstimatedInputTokens` solo es el denominador de
  `record`; nunca se suma a `estimatedInputTokens`/`estimatedTotalTokens`. Los
  caminos exacto, heurístico y legacy no cambian (exacto/heurístico:
  raw = calibrado; legacy: sin `countPromptRaw`, fallback divide por 1).
- Los tests de regresión fallarían con el comportamiento anterior: con
  `countPromptRaw` calibrado, el ratio se quedaría en ≈1,26.

**Hallazgos no bloqueantes que se difieren**

1. **M2 — `CleanStreamOutput` con `content` requerido y cast**
   (`memory-proposal-extractor.ts:203-209,242`). El consumidor comprueba
   `content !== undefined`, pero el cast oculta el contrato. Cambiar a
   `content?: string` o a una unión discriminada y eliminar el cast.
2. **M3 — `sr-only` de `context-usage-badge.tsx:116-118`.** Es un hook de test:
   el contenido real del tooltip no se monta en jsdom. Alternativa: abrir el
   tooltip en el test o asertar el `aria-label`.
3. **M4 — peso CJK/Hangul final = 2.** El código lo justifica
   (`token-estimate.ts:42-44`: el sample CJK es de 8 code points y `。` es
   `Common`; con 1,5 daba 12 < 14 de cl100k; con 2 da 15). Debe quedar en
   `Decisiones` del slice doc.
4. **M5 — comentario/nombre del test de cl100k**
   (`gpt-tokenizer-counter.test.ts:81`). `gpt-3.5-turbo` sí exporta
   `countChatCompletionTokens`; el nombre «falls back to encodeChat» es
   inexacto aunque las aserciones pasan.
5. **M6 — path de harmony sin golden de conteo.** `gpt-oss-20b` solo se prueba
   en `resolveFamily`; añadir un `countText`/`countPrompt` golden para
   `o200k_harmony`.
6. **N1 — `getLastUsage?`/`recordUsage?` opcionales** en
   `TokenCalibrationPort`; la implementación de producción los tiene, pero un
   parcial los pierde en silencio.
7. **N2 — constructor fallback sin contador** en send/continue/regenerate
   (`send-message.use-case.ts:107-135`): latente; producción siempre inyecta
   `ChatEngine`/loader/compiler con contador.
8. **N3 — `splitIntoChunks` recalcula `countPrompt` sobre un array creciente**
   (`generate-summary.use-case.ts:483-489`), O(n²) en transcripciones grandes;
   el perf gate es informativo y solo cubre `countText`.
9. **N4 — OpenAI 404 marca `includeUsageSupported = false`** aunque sea una
   base URL incorrecta (`openai-compatible.adapter.ts:416-427`); el reintento
   vuelve a fallar con el error correcto. Impacto bajo.
10. **N5 — `CHANGELOG.md` sin entrada `[Unreleased]`** todavía; corresponde a
    la etapa de docs.
11. **N6 — `afterEach(cleanup)` global** en `packages/frontend/src/test-setup.ts`;
    es correcto con `globals: false` y la suite completa pasa, pero conviene
    confirmarlo como cambio intencional.
12. **N7 — `ContextTokenEstimate.toolTokens` opcional**; el legacy no lo emite
    para conservar la paridad estricta. Los consumidores usan `?? 0`.
13. **N8 — `GenerateSummaryUseCase` recibe `tokenCounter` como 13.º argumento**,
    después de dos opcionales; está verificado entre container y test, pero la
    posición es frágil.
14. **N9 — `rawEstimatedInputTokens` en `ContextManifestDTO`.** Es un artefacto
    interno de calibración que viaja en `GET /context`/SSE; no se persiste ni
    exporta, y el frontend no lo usa. Aclarar el comentario o sacarlo del DTO
    si se quiere una superficie más limpia.

**Lo que se verificó sin más hallazgos**

- Contrato: golden hardcodeados, mapping ordenado, `countMessage` aditivo,
  `countPrompt` con tools, EWMA α=0,3, clamp [0,5; 2,0], semilla 1,0, clave
  `conversation:provider:instance:model`, `source`/`calibrationFactor`,
  `prompt_eval_cached_count` no sumado, OpenAI exacto no calibrado.
- Presupuesto/compactación: `estimateContextWithCounter`, `toolTokens`,
  `fixedTokens`/`keepBudget`, `selectKeptMessages`, chunking del resumen con
  `tools: undefined`, paridad legacy con el contador inyectado.
- S136/S137/S138: orden/motivos/scores intactos; umbrales sin tocar.
- Streaming/uso: Ollama final, OpenAI `stream_options` best-effort con reintento
  y caché, chunk solo-usage propagado, `ChatReply.usage` con source/at y
  `done.usage`.
- Wiring: un único `GptTokenizerCounter`/`TokenUsageCalibrationCache` compartido;
  preview con la tool real; summary/title no escriben el ratio.
- UI/i18n: fila de tools, etiquetas de procedencia, factor del borrador, copy
  en/es.
- Arquitectura/packaging: `check:arch` 7/7, `gpt-tokenizer` backend-only y pin
  exacto 4.1.2, helper de clave único, sin imports de infraestructura en
  aplicación/dominio (salvo la excepción documentada).
- RFC: sin migración/export/import/setting, `EXPORT_SCHEMA_VERSION` sin cambios,
  `toolTokens` agregado, borrador heurístico × factor.

## Veredicto

**PASS WITH NOTES.** M1 resuelto correctamente con un test de ciclo real que
detecta la deriva a √R; sin regresiones nuevas. Los puntos M2–M6 y N1–N9 quedan
diferidos y deben registrarse en el slice doc.
