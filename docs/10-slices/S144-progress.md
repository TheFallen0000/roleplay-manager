# S144 — UX de contexto: overrides por sección y umbral 80 explícito

**Estado:** Completado
**Inicio:** 2026-12-14
**Fin:** 2026-12-19

> `Draft` → `Aprobado` → `En progreso` → `Completado`.
> Solo el usuario cambia `Draft` a `Aprobado`.

## Descripción

S144 cierra los dos diferidos de S138 sobre la política de contexto: añade
**overrides manuales por sección** (memoria, salida de resumen y
memoria-en-resumen) con inputs numéricos por conversación que ganan a la política,
y hace que el **umbral de compactación 80 guardado explícitamente** sea
distinguible del default legado, de modo que con `fast`/`deep` un 80 elegido a
mano gane a 70/90 en lugar de ser re-interpretado como "usar la política".

## RFC

### Problema

La política de contexto de S138 (`fast`/`balanced`/`deep`) reparte la ventana
entre memoria, resumen y mensajes, pero deja dos huecos de UX que se registraron
explícitamente como diferidos:

1. **No hay override fino por sección.** El plan se calcula solo a partir de la
   política; el input de `resolveContextBudget`
   (`packages/shared/src/lib/context-policy.ts:92-97`) no acepta ningún valor
   manual por sección, y los tres consumidores (`memory-retrieval.service.ts:229-235`
   `resolveMemoryBudget`, `context-compaction.service.ts:170-175`,
   `generate-summary.use-case.ts:189-198`) leen únicamente `policy.*`. Un usuario
   que quiere "más memoria pero resumen corto" no tiene forma de expresarlo: la
   política lo decide todo y el único ajuste manual que existe es
   `compactionThreshold`. S138 lo dejó pendiente en su Deferred
   (`S138-progress.md:596-599`).
2. **El umbral 80 explícito no es distinguible del default legado.**
   `hasStoredCompactionThreshold` (`context-policy.ts:161-167`) considera
   explícito **solo** un valor `!= 80` (`clampCompactionThreshold(...) !== DEFAULT_COMPACTION_THRESHOLD`),
   así que un usuario que elige 80 en una conversación `fast`/`deep` ve cómo el
   motor usa 70/90 (los defaults de la política) en
   `resolveEffectiveCompaction` (`context-policy.ts:168-181`). La limitación se
   documentó en `S138-progress.md:604-608` ("se re-evalúa solo si aparece una
   necesidad real de preservar un 80 explícito") y en la Clarificación #8 de
   S138. La UI (`compaction-settings-card.tsx:14-49`) deja elegir 50–95, así que
   80 es una opción legítima y visible que hoy no se respeta salvo en `balanced`.
3. **La UI no distingue "usar política" de "valor manual".**
   `use-historia-settings.ts:24-46` solo guarda `compactionThreshold` y
   `contextPolicy`; `ContextPolicyCard` (`context-policy-card.tsx`) y
   `CompactionSettingsCard` (`compaction-settings-card.tsx`) son controles
   planos sin estado "automático" ni reset por campo. El manifiesto expone los
   caps resueltos (`context.ts:67-75` `ContextBudgetDTO`, `context-manifest-view.tsx:41-57`),
   pero no dice si un cap viene de la política o de un override, ni si se recortó.

### Restricciones

- **Hexagonal y `shared/` puro.** Toda la aritmética de overrides y la
  resolución de "valor explícito vs política" viven en
  `@workspace/shared/lib/context-policy.ts` (puro, sin I/O ni dependencias); los
  servicios de `application/` consumen el plan. Nada de Drizzle/Express en
  `domain/`/`application/` (salvo la excepción `error-handler` ya documentada).
  `shared/` no importa React, Express, Drizzle ni zod.
- **Sin dependencias nuevas.**
- **Migración aditiva.** Las columnas nuevas se añaden con `ADD COLUMN`; no se
  rehace la tabla `conversations` ni se tocan índices/FKs existentes. No se
  cambia `EXPORT_SCHEMA_VERSION` (sigue en 1).
- **Compatibilidad exacta.** Las conversaciones y exports antiguos con
  `compactionThreshold: 80` **siguen significando "usar la política"**; un valor
  `!= 80` antiguo **sigue ganando** a la política. Sin overrides, el plan, el
  manifiesto y la compactación son **bit-iguales** a S138 (paridad). No se tocan
  los contratos de S136/S137/S139/S143 (retrieval, tokenizer, embeddings).
- **Nunca bloquear el chat por presupuesto.** Los overrides se claman y generan
  warning; el único fallo duro sigue siendo el invariante `CONTEXT_TOO_LARGE` de
  la compactación. Nunca superar la ventana efectiva.
- **500 líneas / aislamiento de features / i18n en-es.** Los controles nuevos
  viven en `components/conversation/` y las cadenas en `shared/i18n` (en/es).
  La UI **no recalcula** presupuesto: consume valores efectivos de la API/manifiesto.
- **Sin red en tests/eval.** Todo determinista; los fixtures usan los factories
  de `evals/fixtures/context-policy.ts`.

### Opciones consideradas

| Opción | Ventajas | Costes | ¿Elegida? |
| ------ | -------- | ------ | --------- |
| **A. Overrides absolutos + columnas dedicadas + flag de umbral explícito** | Una sola fuente de verdad en shared; `null`/`false` = "usar política"; migración 100 % aditiva (`ADD COLUMN`, sin rebuild); el campo `compactionThreshold: number` y todos los DTO/export existentes no cambian de tipo; export/rama/plantilla copian columnas como el resto | N columnas nuevas (4); ligera asimetría conceptual (secciones = nullable, umbral = valor + boolean) | **Sí** |
| B. Overrides como porcentajes de la ventana | Consistente con el umbral (que es %); reescala al cambiar la ventana | El umbral es % porque dispara compactación; los caps de sección son **tokens** en todo el dominio (`ContextBudgetDTO.memory` etc.); un % obliga a redondear y re-derivar en cada ventana, con más casos de recorte; el manifiesto y la eval ya hablan en tokens | No |
| C. Overrides en `settings` JSON o claves KV | Sin columnas nuevas | Dos fuentes de verdad; branch/export/template copian columnas, no JSON/KV; más fácil desincronizar (mismo argumento que S138 §opción B/C) | No |
| D. Umbral explícito vía `compaction_threshold` **nullable** (`null` = usar política) | Modelo unificado (los 4 controles "null = automático") | SQLite requiere **rebuild** de la tabla para anular el NOT NULL; ripple amplio: entidad/DTO/Zod/export pasan de `number` a `number | null`; mayor riesgo de regresión en paridad | No (documentada) |
| E. Umbral explícito vía columna nueva `compaction_override` (deprecar `compaction_threshold`) | Modelo unificado sin rebuild | Dos columnas para el mismo concepto; lectura/escritura dual; export sigue mapeando el campo viejo; más código y más ambigüedad | No (documentada) |
| F. Sentinel (`0`/`-1`) para "sin umbral explícito" | Sin columnas | Choca con el rango legítimo 50–95 y con la validación; propenso a bugs y a exportar sentinels | No |

**Descarte explícito de B/C:** los presupuestos de sección ya se expresan en
tokens absolutos en todo el dominio (plan, `ContextBudgetDTO`, manifiesto,
compactación); un porcentaje añadiría redondeo y re-derivación sin beneficio. Y
los overrides son una propiedad de conversación (como `contextPolicy` y
`compactionThreshold`), no global ni KV.

**Descarte explícito de D/E:** aunque D es el modelo conceptualmente más limpio,
SQLite no permite anular el NOT NULL sin reconstruir la tabla
(`CREATE new → INSERT → DROP → RENAME`), lo que toca índices y FKs y aumenta el
riesgo de esta slice; E deja dos columnas conviviendo. El flag (A) consigue la
misma semántica con una migración trivial y mantiene intacto el tipo
`compactionThreshold: number` en toda la cadena. Se deja D/E documentado por si
en el futuro se hace una limpieza mayor del esquema.

### Decisión

Se elige **A**. Resumen de las decisiones (detalle por punto abajo):

1. **Overrides.** Tres secciones — `memory`, `summaryOutput`, `summaryMemory` —
   en **tokens absolutos**, `null` = "usar política", precedencia override >
   política, reset a `null`, rangos compartidos y clamp+warning (nunca error
   duro). No se ofrece override de "mensajes" (residuo que gestiona la
   compactación) ni de reserva de salida (eso es `maxTokens`/`workingWindow`).
2. **Persistencia.** Columnas dedicadas `memory_override`,
   `summary_output_override`, `summary_memory_override` (migration `0024`,
   aditiva) + `compaction_threshold_explicit` (boolean, default 0). Se propagan
   por export/import/rama/plantilla.
3. **Umbral 80 explícito.** Flag booleano `compaction_threshold_explicit`:
   `true` = valor manual que siempre gana (aunque sea 80); `false`/ausente =
   "usar política". Backfill `explicit = (compaction_threshold != 80)`. En
   export antiguo sin flag se deriva igual.
4. **Caps/coherencia.** `resolveContextBudget` acepta `overrides` y expone en el
   plan los valores aplicados + si se recortaron; `resolveEffectiveCompaction`
   acepta el flag; una única fuente de verdad en shared con aritmética entera
   determinista. La suma `memory + summaryOutput + outputReserve` nunca supera
   la ventana (clamp con orden determinista y marca de recorte).
5. **UI.** Componente nuevo `context-overrides-card.tsx` + estado en
   `use-historia-settings.ts`; modo "usar política" vs manual, reset por campo,
   warning accesible (`aria-live`, labels, error asociado) si un override se
   recorta o no cabe; i18n en/es. No recalcula: lee valores efectivos del
   manifiesto/detalle.
6. **API/DTO.** DTOs aditivos en `ConversationDetail`,
   `ConversationSettingsUpdate`, `ContextBudgetDTO`/manifiesto y `ExportSettings`;
   sin secretos; Zod en rutas.
7. **Eval.** Fixtures deterministas para overrides, recorte por ventana pequeña,
   precedencia/reset, 80 explícito en fast/deep, round-trip export/import/rama/plantilla,
   paridad sin overrides y compatibilidad con datos antiguos.
8. **Fuera de alcance.** RAG, reranking, memoria entre conversaciones, tokenizer,
   catálogo de modelos, cambios de S136/S137/S143, release/version bump.

#### 1. Overrides por sección

Tres secciones admiten override. Las secciones restantes **no** son overrideables,
y por motivos distintos:
- **`messages`** es el **residuo** que absorbe la ventana sobrante y que la
  compactación ya recorta (`context-compaction.service.ts:215-259`): no tiene un
  cap fijo que ajustar, solo "lo que queda".
- **Reserva de salida** ya tiene su control dedicado (`maxTokens`/`workingWindow`,
  S131), no un override nuevo.
- **`system`** (definición del personaje, cards, persona) y **`lorebook`** no
  forman parte del plan de `resolveContextBudget` (que solo presupuesta memoria,
  resumen y memoria-en-resumen; ver `context-policy.ts:80-90`): no son secciones
  de presupuesto por conversación. El lorebook tiene su **propio** presupuesto a
  nivel de personaje (`tokenBudget`, `lorebook.entity.ts:10,75`, default 400),
  se activa aparte y se reporta en el manifiesto como `overBudget`
  (`context.ts:117-123`), fuera del presupuesto de contexto de la conversación.
  Por eso no se ofrece override de `system` ni de `lorebook` aquí.
- **`summaryMemory`** es una llamada aparte (prompt del resumen), no consume la
  ventana del chat, así que su override no participa en la suma de la ventana.

- **Tokens absolutos**, no porcentajes: todo el dominio (plan,
  `ContextBudgetDTO`, manifiesto, compactación) ya razona en tokens.
- **`null` = "usar política"**, valor numérico = override manual.
- **Precedencia:** `override > política > default`. Un override presente
  reemplaza el `policy.<section>` correspondiente (y su `fallback`).
- **Reset:** borrar el override (poner `null`) vuelve a la política; para el
  umbral, el reset es `compactionThresholdExplicit: false` (→ par canónico
  `80/false`, §3), que vuelve al default de la política (70/80/90 según
  `contextPolicy`), no a un 80 fijo.
- **Rangos** (constantes compartidas `CONTEXT_OVERRIDE_LIMITS`):
  `memory: 0–8192`, `summaryOutput: 0–4096`, `summaryMemory: 0–8192`.
  `0` = desactivar esa sección (caso legítimo: "sin memoria" o "sin resumen").
  Los topes dan margen sobre los máximos de `deep` (4096/2048/4096) sin admitir
  valores absurdos; se claman en shared, en el use case y en Zod.
- **Suma que no desborda:** con ventana conocida, se clama
  `memory + summaryOutput + outputReserve ≤ window` con orden determinista
  (primero `summaryOutput` contra `window − outputReserve − memory`, luego
  `memory` contra `window − outputReserve`). Cada sección recortada se marca en
  el plan → manifiesto → warning de UI. Nunca se rechaza el envío por esto.
- **Ventana desconocida (`null`):** el override absoluto se usa tal cual
  (clampado a [min,max]); no hay ratio que aplicar ni suma que comprobar. La UI
  muestra el aviso existente `contextBudgetWindowUnknown` más una nota de
  "override aplicado como valor fijo". Comportamiento idéntico al de hoy para
  los fallbacks de política.
- **Ventana pequeña:** los overrides se recortan y se avisa; el residuo para
  mensajes puede quedar en 0 y la compactación recorta (no falla salvo el
  invariante `CONTEXT_TOO_LARGE` ya existente).

#### 2. Persistencia

- **Migración `0024_context_overrides.sql`** (aditiva, sin rebuild):
  ```sql
  ALTER TABLE `conversations` ADD `memory_override` integer;
  ALTER TABLE `conversations` ADD `summary_output_override` integer;
  ALTER TABLE `conversations` ADD `summary_memory_override` integer;
  ALTER TABLE `conversations` ADD `compaction_threshold_explicit` integer DEFAULT 0 NOT NULL;
  UPDATE `conversations`
     SET `compaction_threshold_explicit` = 1
   WHERE `compaction_threshold` IS NOT NULL AND `compaction_threshold` != 80;
  ```
  Test de migración: filas antiguas con `compaction_threshold = 80` → flag 0;
  con `= 85` → flag 1; overrides nuevos `NULL`.
- **Esquema Drizzle** (`conversations.schema.ts`): tres columnas `integer(...)`
  nullable y `compactionThresholdExplicit: integer("compaction_threshold_explicit").notNull().default(0)`;
  snapshot `meta/0024_snapshot.json` y journal con `db:generate`.
- **Entidad** (`conversation.entity.ts`): `ConversationProps` gana
  `memoryOverride?: number | null`, `summaryOutputOverride?: number | null`,
  `summaryMemoryOverride?: number | null`, `compactionThresholdExplicit?: boolean`.
  `create` normaliza: overrides `?? null` (y `clampContextOverride` si es
  número) y flag `?? false`. Getters expuestos; `withX` si hace falta.
- **Export/import:** `ExportSettings` gana los cuatro campos opcionales
  (`compactionThresholdExplicit?: boolean`, y los tres overrides `number | null`).
  `EXPORT_SCHEMA_VERSION` **no** cambia. Un export antiguo sin los campos
  importa: overrides `null` y
  `explicit = (compactionThreshold != null && compactionThreshold !== 80)`.
  `DEFAULT_EXPORT_SETTINGS` añade los defaults (`false` y `null`).
- **Ramas:** `branch-conversation` copia los cuatro campos del origen (junto a
  `contextPolicy`/`compactionThreshold`, ya copiados en `branch-conversation.use-case.ts:79-80`).
- **Plantillas:** `apply-settings-template` (`toSettingsUpdate`) mapea y
  normaliza los cuatro campos; un override inválido se clama, un flag ausente se
  deriva del valor, sin abortar el apply.
- **No se guarda en `settings`** ni en KV: son propiedades de conversación.

#### 3. Umbral 80 explícito

- **Flag `compaction_threshold_explicit`** (boolean, default 0). Regla única:
  - `explicit = true` y `compactionThreshold` numérico → ese valor gana siempre
    (aunque sea 80); target = `resolveCompactionTarget(threshold)` (umbral − 20,
    mínimo 30), como hoy para un explícito `!= 80`.
  - `explicit = false`/ausente → se usan `policy.compaction.threshold/target`
    (fast 70/50, balanced 80/60, deep 90/70).
- **`hasStoredCompactionThreshold`** se sustituye por
  `hasExplicitCompactionThreshold(threshold, explicit)` que devuelve
  `explicit === true && threshold != null`; `resolveEffectiveCompaction({ policy,
  compactionThreshold, compactionThresholdExplicit })` usa esa regla. El contrato
  de S138 "valor `!= 80` gana" queda como caso particular del backfill (los
  explícitos antiguos `!= 80` pasan a flag 1).
- **Compatibilidad exacta:**
  - Conversaciones existentes: `80` → flag 0 (usa política); `!= 80` → flag 1
    (gana). Semántica idéntica a S138 hoy.
  - Exports antiguos (v1) sin flag: `compactionThreshold: 80` → flag 0;
    `: 85` → flag 1. Idéntico a hoy.
  - Exports nuevos: emiten `compactionThresholdExplicit` explícito; un 80 con
    flag `true` re-importa como explícito y **gana** en `fast`/`deep`.
- **Sin `EXPORT_SCHEMA_VERSION`**: el formato sigue siendo v1; el campo nuevo es
  aditivo y opcional, y los lectores antiguos lo ignoran (su comportamiento con
  `compactionThreshold` no cambia).
- **Canonicalización de `compactionThreshold` cuando `explicit = false`.** Un
  lector antiguo del export v1 ignora el flag y aplica la regla S138 (`!= 80`
  gana); por tanto no se puede dejar un 85 residual con `explicit=false` porque
  ese lector lo interpretaría como explícito. **Invariante canónico:**
  `compactionThresholdExplicit = false ⇒ compactionThreshold = 80` (default
  legado). Se normaliza/persiste en cuatro puntos (una única regla compartida
  `canonicalizeCompactionExplicit(threshold, explicit)` en
  `context-policy.ts`):
  1. **Entidad** (`Conversation.create` y `withCompactionThreshold`): flag
     `false` ⇒ threshold `80`; flag `true` ⇒ conserva el valor clampado (50–95,
     incluido 80).
  2. **Use case** (`update-conversation-settings`): aplica la misma normalización
     sobre el input antes de persistir.
  3. **Import** (`import-character`): el flag derivado (§ abajo) + canonicalización
     ⇒ un export v1 `80` sin flag queda `80/flag=false`; `85` queda `85/flag=true`.
  4. **`apply-settings-template`**: idem, sin abortar el apply.
  El export siempre emite el par coherente (`80/false` o `valor/true`), de modo
  que un lector S138 (o un rollback a una versión anterior) ve exactamente
  "usar política" o "umbral explícito".
- **Semántica del `PATCH /api/conversations/:id/settings`** para el par
  `compactionThreshold` / `compactionThresholdExplicit`:
  - **Solo `compactionThreshold`** (flag ausente; cliente legacy pre-S144): se
    **deriva** `explicit = (clamp(threshold) !== 80)`. Un `85` ⇒ flag `true`; un
    `80` ⇒ flag `false` (canonicalizado a 80). Preserva el contrato S138.
  - **Solo `compactionThresholdExplicit`** (flag sin valor): si `true`, conserva
    el umbral actual (clampado); si `false`, fuerza `compactionThreshold = 80`.
  - **Ambos**: el flag manda; `false` ⇒ fuerza `80`, `true` ⇒ conserva el valor
    clampado.
  - **Reset** ("usar política"): equivale a `compactionThresholdExplicit: false`
    (solo o con cualquier valor), que deja el par canónico `80/false`.
- **Descarte de D/E** (nullable o columna nueva): ver tabla de opciones. El flag
  evita el rebuild de SQLite y mantiene `compactionThreshold: number` estable en
  entidad/DTO/Zod/export, reduciendo la superficie de regresión.

#### 4. Límites/caps y coherencia

- **Constantes compartidas** en `context-policy.ts`:
  ```ts
  export const CONTEXT_OVERRIDE_LIMITS = {
    memory: { min: 0, max: 8192 },
    summaryOutput: { min: 0, max: 4096 },
    summaryMemory: { min: 0, max: 8192 },
  }
  export const clampContextOverride = (section, value) => // integer clamp a [min,max]
  ```
- **Firma** (aditiva, backward-compatible):
  ```ts
  interface ContextSectionOverrides {
    memory?: number | null
    summaryOutput?: number | null
    summaryMemory?: number | null
  }
  resolveContextBudget({ policy, contextWindow, workingWindow, maxTokens, overrides? })
    → ContextBudgetPlan
  ```
  El plan gana un campo aditivo `overrides` con la resolución por sección
  (`requested`, `applied`, `clipped`) para el manifiesto y la UI, y
  `compactionThreshold`/`compactionTarget` siguen siendo los **efectivos**.
- **Determinismo y redondeo:** los overrides son enteros; `sectionBudget` para
  política se mantiene exactamente igual (`memory`/`summaryMemory` con `round`,
  `summaryOutput` con `floor`, S138 §7). La ruta de override es clamp entero
  puro, sin punto flotante. `resolveContextBudget` llama a `resolveEffectiveWindow`
  como hoy.
- **Única fuente de verdad:** `memory-retrieval` (`resolveMemoryBudget`),
  `context-compaction`, `context-compiler` y `generate-summary` pasan los
  overrides de la conversación a `resolveContextBudget` y consumen el plan; no
  re-derivan el override en ninguna capa. La validación de rango vive en shared
  (`clampContextOverride`), en el use case (normalización defensiva) y en Zod
  (rechazo temprano); los tres usan los mismos límites de shared.
- **Dos niveles de validación, sin contradicción** (aplica a overrides y al
  umbral):
  - **Frontera HTTP (rechazo):** el Zod del `PATCH` valida el **rango del input**
    (p. ej. `min`/`max` de `CONTEXT_OVERRIDE_LIMITS`) y responde 400 ante un valor
    fuera de rango. Es una validación de *forma* del payload, no de presupuesto.
  - **Resolución de presupuesto (clamp, nunca bloquea):** `clampContextOverride`
    (shared) y el use case re-clampan de forma **defensiva** cualquier valor que
    llegue por otras vías (entidad cargada, import, plantilla, datos antiguos), y
    `resolveContextBudget` recorta contra la **ventana efectiva** con `clipped:
    true` + warning. Un override válido en rango pero que no cabe en la ventana
    **no** se rechaza: se recorta y se avisa, igual que un umbral válido (50–95)
    nunca se rechaza. La UI repite los límites (min/max) en el input y muestra el
    warning de recorte; no bloquea el guardado ni el envío.
  En resumen: *fuera de rango* → 400 en la API; *en rango pero no cabe* → clamp +
  warning en shared/use case/UI, nunca un error que bloquee el chat.
- **Orden de resolución del clamp de suma** (determinista, con ventana conocida):
  1. `memoryRaw = clamp(memoryOverride, memory.limits)` (o `sectionBudget` si null)
  2. `summaryOutputRaw = clamp(summaryOutputOverride, ...)` (o `sectionBudget`)
  3. `summaryOutput = min(summaryOutputRaw, max(0, window − outputReserve − memoryRaw))`
  4. `memory = min(memoryRaw, max(0, window − outputReserve))`
  5. `clipped = value !== raw` para cada sección.

#### 5. UI

- **Componente nuevo** `context-overrides-card.tsx` en
  `components/conversation/` (para no agrandar `settings-panel.tsx`, hoy 483
  líneas, ni `context-policy-card.tsx`). Tres filas (memoria, salida de resumen,
  memoria-en-resumen), cada una con: toggle "usar política" vs "manual", input
  numérico (min/max de shared), y botón reset por campo. `CompactionSettingsCard`
  gana el mismo patrón de "usar política vs manual" para el umbral.
- **Estado** en `use-historia-settings.ts`: añade `memoryOverride`,
  `summaryOutputOverride`, `summaryMemoryOverride` y
  `compactionThresholdExplicit`; `buildUpdate` difiere cada campo solo si cambió
  y manda `null` al resetear un override y `false` al resetear el flag. El
  "valor por defecto" mostrado en modo "usar política" se calcula del
  `contextPolicy` actual (no es fijo).
- **La UI no recalcula:** los valores efectivos y las marcas de recorte vienen
  del `ConversationDetail` (overrides guardados) y del `manifest.budget` /
  `manifest.compaction` (valores resueltos y `clipped`). El desglose de
  `context-manifest-view.tsx` muestra si cada cap es "política" o "manual" y si
  se recortó.
- **Accesibilidad:** labels asociados a inputs, `aria-live="polite"` para los
  warnings de recorte/sin ventana, error asociado (`aria-describedby`) cuando un
  valor sale de rango, `tabular-nums` para cifras. Todo en en/es vía
  `useTranslation`.
- **Warnings** (no bloqueantes, coherentes con S121/S122): override recortado
  por ventana pequeña, override que no cabe (suma), ventana desconocida con
  override fijo. Reutiliza/amplía `chat.contextBudgetCapWarning` y
  `chat.contextBudgetWindowUnknown`.

#### 6. Manifiesto/API

- `ConversationDetail` gana: `compactionThresholdExplicit: boolean`,
  `memoryOverride: number | null`, `summaryOutputOverride: number | null`,
  `summaryMemoryOverride: number | null`.
- `ConversationSettingsUpdate` gana los cuatro campos opcionales
  (`compactionThresholdExplicit?: boolean`, overrides `number | null`).
- Zod en `conversation.routes.ts`:
  `compactionThresholdExplicit: z.boolean().optional()`,
  `memoryOverride: z.number().int().min(0).max(8192).nullable().optional()`,
  `summaryOutputOverride: z.number().int().min(0).max(4096).nullable().optional()`,
  `summaryMemoryOverride: z.number().int().min(0).max(8192).nullable().optional()`
  (límites importados de `CONTEXT_OVERRIDE_LIMITS`).
- `UpdateConversationSettingsUseCase` normaliza (clampa overrides, aplica
  `canonicalizeCompactionExplicit` para el par umbral/flag con la derivación
  legacy del PATCH) y repite la defensa de rango aunque la ruta ya filtre.
- `ContextBudgetDTO` gana `overrides?: { memory?: OverrideResolution;
  summaryOutput?: OverrideResolution; summaryMemory?: OverrideResolution }` con
  `{ requested: number; applied: number; clipped: boolean }`; `manifest.compaction`
  gana `explicit: boolean`. Aditivo; sin secretos (números y booleanos).
- `ExportSettings` gana los cuatro campos opcionales (ver §2).
- `ExportSettingsSchema` en `character.routes.ts` añade
  `compactionThresholdExplicit: z.boolean().optional()` y los tres overrides
  `.nullable().optional()`; el import de export antiguo deriva el flag (§3).

#### 7. Eval

Ver "Plan de eval" abajo.

#### 8. Fuera de alcance

- RAG completo sobre mensajes/lorebooks, reranking y memoria entre
  conversaciones (S137 solo cubrió memoria; S138 lo dejó fuera).
- Tokenizer real por proveedor → **S139** (no se toca su contrato).
- Catálogo/modelos, selección automática de modelo por política.
- Cambios en embeddings/reindexado → **S143** (no se toca).
- Cambios en los contratos de S136/S137 (ranking/orden/motivos de selección).
- Release/version bump (se acumula bajo `[Unreleased]`).

### Clarificaciones confirmadas (2026-12-19)

Confirmadas por el usuario al aprobar el RFC; priman sobre cualquier redacción
genérica de arriba:

1. **Flag booleano `compaction_threshold_explicit`.** Se elige el flag (opción A)
   frente al umbral nullable y a la columna nueva + deprecar: migración aditiva
   sin rebuild, `compactionThreshold: number` estable y canonicalización
   `explicit=false ⇒ threshold=80` para lectores antiguos.
2. **Persistencia en columnas nullable dedicadas.** Tres columnas
   (`memory_override`, `summary_output_override`, `summary_memory_override`),
   `null` = usar política; no se usa JSON ni KV en `settings`.
3. **Overrides en tokens absolutos.** No porcentajes de ventana.
4. **Rangos `0–8192` / `0–4096` y `0` = desactivar sección.** `memory` y
   `summaryMemory` 0–8192; `summaryOutput` 0–4096; `0` desactiva la sección
   (sin memoria / sin resumen); fuera de rango → 400 en API; en rango pero sin
   caber → clamp + warning.

## Plan de eval

Obligatorio: cambia el presupuesto y el comportamiento del prompt.

- **Fixtures:** ampliar `packages/backend/evals/fixtures/context-policy.ts` con
  conversaciones deterministas (factories existentes) que combinan:
  - Ventana pequeña (4 000), media (8 000) y grande (32 000).
  - Sin ventana (`contextWindow: null`).
  - Muchas memorias elegibles (40–60) y pocas (0–5), con y sin resumen y lorebook.
  - Overrides por sección: `null` (sin override), valor dentro de rango, valor
    que desborda la ventana (para medir recorte), y `0` (desactivar sección).
  - Umbral: `compactionThreshold = 80` con `explicit: false/true`, en
    `fast`/`balanced`/`deep`.
- **Escenarios:**
  1. **Paridad sin overrides:** `balanced` (o cualquier política) sin overrides
     → **bit-igual** al baseline S138 (`resolveContextBudget` actual), en plan,
     manifiesto y selección de memoria.
  2. **Overrides aplicados:** `memoryOverride`/`summaryOutputOverride`/
     `summaryMemoryOverride` ganan a la política y el plan devuelve el valor
     exacto; el manifiesto marca `clipped: false`.
  3. **Recorte por ventana pequeña:** override cuya suma con la reserva supera la
     ventana → se clama en el orden definido, `clipped: true`, y
     `memory + summaryOutput + outputReserve ≤ window` siempre.
  4. **Ventana desconocida:** overrides se usan tal cual (clampados a [min,max]);
     no hay error.
  5. **Precedencia/reset:** override presente > política; `null` vuelve a la
     política (mismo plan que sin override).
  6. **80 explícito:** `compactionThreshold = 80, explicit = true` en `fast`/`deep`
     → umbral efectivo 80 y target 60 (`resolveCompactionTarget(80)`); con
     `explicit = false` → 70/90.
  7. **Round-trip:** export → import (y branch, y apply-settings-template)
     preserva overrides y flag; export antiguo (`compactionThreshold: 80`, sin
     flag) importa como "usar política"; `: 85` importa como explícito.
  8. **Reset y legibilidad por lector S138:** `compactionThresholdExplicit: false`
     (solo, o con cualquier valor) deja el par canónico `80/false` en
     entidad/export; el export resultante (umbral `80`, flag `false`) se re-lee
     con la regla S138 (`!= 80` gana) y se interpreta como "usar política"
     (fast/deep → 70/90). Un `PATCH` con solo `compactionThreshold` reproduce la
     derivación legacy (`85` → explícito, `80` → política).
- **Métricas:** presupuesto efectivo por sección vs override, `clipped`,
  `estimatedInputTokens` vs ventana (nunca overflow), umbral/target efectivo,
  determinismo (dos ejecuciones iguales), recall/irrelevantes de S136 reutilizados,
  y par canónico `80/false` tras reset (invariante de canonicalización).
- **Baseline:** `resolveContextBudget` y `resolveEffectiveCompaction` actuales
  (sin overrides ni flag), que son el estado S138 en verde.
- **Umbral:** paridad exacta sin overrides (0 diffs); overrides respetados
  exactamente cuando no desbordan; suma nunca supera la ventana; `80 explícito`
  gana en `fast`/`deep`; round-trip sin pérdida; el reset produce siempre el par
  canónico `80/false` legible por un lector S138 como "usar política";
  determinismo. Los umbrales de S136/S137 (recall ≥ 0,8, irrelevantes ≤ 0,2)
  siguen en verde sin overrides.

## Criterios de aceptación

- [x] `context-policy.ts` (shared) expone `CONTEXT_OVERRIDE_LIMITS`,
      `clampContextOverride`, `hasExplicitCompactionThreshold`,
      `canonicalizeCompactionExplicit` y
      `resolveContextBudget({ ..., overrides })` / `resolveEffectiveCompaction({ ...,
      compactionThresholdExplicit })` puros y deterministas; el plan expone
      `overrides` (requested/applied/clipped) y `compactionThreshold`/`target`
      efectivos.
- [x] Migración `0024` añade las 3 columnas de override + el flag con backfill
      (`!= 80 → 1`, `80 → 0`) y test de migración; no hay rebuild de tabla.
- [x] `Conversation`/Drizzle/DTO/export/rama/plantilla propagan los 4 campos;
      `EXPORT_SCHEMA_VERSION` no cambia; export antiguo importa con
      `explicit = (threshold != 80)` y overrides `null`; el par
      `compactionThreshold`/`compactionThresholdExplicit` se canonicaliza
      (`false ⇒ 80`) en entidad/use case/import/apply-template.
- [x] `PATCH /api/conversations/:id/settings` resuelve el par umbral/flag:
      solo `compactionThreshold` deriva `explicit = (clamp != 80)` (compat S138),
      el flag manda cuando viene, y el reset (`explicit=false`) deja el par
      canónico `80/false`; el export resultante es legible por un lector S138
      como "usar política".
- [x] `memory-retrieval`, `context-compaction`, `context-compiler` y
      `generate-summary` pasan los overrides al plan y consumen el resultado; sin
      overrides el plan es **bit-igual** al baseline S138 (paridad en plan,
      manifiesto y selección de memoria).
- [x] `PATCH /api/conversations/:id/settings` acepta los 4 campos (Zod con límites
      de shared), rechaza valores fuera de rango y normaliza en el use case.
- [x] `ConversationDetail`, `ContextBudgetDTO`/`manifest.compaction` y
      `ExportSettings` exponen los campos aditivos sin secretos.
- [x] UI: `context-overrides-card.tsx` + estado en `use-historia-settings.ts`;
      modo "usar política" vs manual, reset por campo, warnings accesibles
      (`aria-live`, labels, error asociado) si se recorta/no cabe; i18n en/es;
      la UI no recalcula presupuesto.
- [x] `80` explícito en `fast`/`deep` gana (umbral 80, target 60); sin flag se
      usan los defaults de la política (test de regresión del límite 80).
- [x] La suma de secciones + reserva nunca supera la ventana (test de overflow con
      override grande y ventana pequeña); con ventana `null` los overrides se usan
      como valor fijo.
- [x] Eval de overrides/umbral en verde con los umbrales del plan de eval.
- [x] `pnpm check`, tests backend/frontend, `pnpm build`, `pnpm audit --prod` y
      `pnpm eval` pasan (`pnpm check` 5/5 typecheck+lint y arch 7/7; tests
      backend 193/1451, eval 7/150, frontend 101/564; `pnpm build` 4/4;
      `pnpm audit --prod` sin vulnerabilidades).
- [x] `CHANGELOG` bajo `[Unreleased]`, en inglés; sin bump de versión.

## Red tests

- **Comando:** `pnpm --filter @workspace/backend exec vitest run src/application/services/context-overrides.test.ts` · `pnpm --filter @workspace/backend exec vitest run src/infrastructure/database/migrations/migration-0024.test.ts` · `pnpm --filter @workspace/backend exec vitest run src/application/use-cases/conversation/update-conversation-settings.use-case.test.ts src/infrastructure/adapters/primary/routes/conversation-settings.routes.test.ts` · `pnpm --filter @workspace/backend eval` · `pnpm --filter @workspace/frontend exec vitest run src/components/conversation/context-overrides-card.test.tsx`
- **Fallo esperado:** funcionalidad S144 ausente (helpers/overrides/flag/migración/DTOs/UI/eval), no errores de sintaxis de los tests.
- **Salida relevante:**
  - `context-overrides.test.ts`: 10 failed / 5 passed (15). `CONTEXT_OVERRIDE_LIMITS`/`clampContextOverride`/`canonicalizeCompactionExplicit` ausentes; `resolveContextBudget` ignora `overrides`; `resolveEffectiveCompaction` con `80` explícito en `fast` devuelve `{threshold:70,target:50}` en vez de `{80,60}`.
  - `migration-0024.test.ts`: 4 failed / 1 passed. Faltan columnas `memory_override`/`compaction_threshold_explicit`; `SqliteError: no such column: compaction_threshold_explicit`.
  - `update-conversation-settings` + `conversation-settings.routes`: 16 failed / 37 passed (53). No canonicaliza/persiste los campos; la ruta no valida el rango (devuelve 200/`{}` en vez de 400).
  - `eval`: 21 failed / 129 passed (150) — `context-assembly` sin `explicit` y `context-overrides.eval.test.ts` con overrides ignorados, recorte/ventana, 80 explícito, round-trip y canonicalización (p. ej. `compactionThreshold` 85 en vez de 80 con `explicit=false`).
  - Frontend: la suite de `context-overrides-card.test.tsx` falla al resolver `./context-overrides-card` (archivo ausente); el resto de la suite frontend tiene 9 fallos nuevos en 4 archivos (card, hook, `settings-panel`, `context-manifest-view`).
  - Tests verdes inesperados: solo controles de paridad/regresión válidos (plan S138 sin overrides, umbrales de política sin flag, columnas/índices existentes antes de la migración, recall S136/S137 y determinismo).

| Área | Test rojo esperado |
| ---- | ------------------ |
| Shared | `CONTEXT_OVERRIDE_LIMITS`/`clampContextOverride`/`hasExplicitCompactionThreshold`/`canonicalizeCompactionExplicit` no existen; `resolveContextBudget` ignora `overrides`; `resolveEffectiveCompaction` no distingue 80 explícito. |
| Migración | Columnas `*_override`/`compaction_threshold_explicit` no existen; backfill del flag incorrecto. |
| Repositorio/entidad | `Conversation` no expone overrides/flag; `updateSettings` no los persiste ni canonicaliza (`false ⇒ 80`); `ConversationDetail` no los devuelve. |
| Retrieval/compactación/resumen | `resolveMemoryBudget`/`context-compaction`/`generate-summary` no aplican el override; el 80 explícito no gana en `fast`/`deep`. |
| Compiler/manifiesto | `budget.overrides`/`manifest.compaction.explicit` no existen. |
| UI | Falta `context-overrides-card.tsx`; `use-historia-settings` no maneja overrides/flag; el desglose no distingue política/manual ni recorte. |
| Eval | Eval de overrides falla: override no gana, suma supera la ventana o 80 explícito no se respeta. |

## Decisiones

Decisiones tomadas durante la implementación y su justificación. Si cambia el
RFC, explica por qué.

- **`clampContextOverride` redondea y clampa.** Normaliza con `Math.round` y
  limita al rango compartido de cada sección (`memory`/`summaryMemory` 0–8192,
  `summaryOutput` 0–4096); `+Infinity` cae al máximo y el resto de no finitos
  (incluido `NaN`) al mínimo (0 = desactivar sección). Decisión del orquestador
  para mantener la ruta de override en enteros deterministas sin punto flotante.
- **Sin overrides no se añade la clave `overrides` al plan.** El plan omite
  `overrides` cuando ninguna sección tiene override, de modo que es `toEqual`
  al plan de S138 y la paridad bit-igual no depende de un objeto vacío.
- **Resolución por sección.** `requested` es el valor ya clampado a los límites
  compartidos; `applied` es el valor tras el recorte por ventana; `clipped` es
  `true` solo si la ventana recortó el valor aplicado. El recorte mantiene el
  orden determinista `summaryOutput` → `memory` y
  `memory + summaryOutput + outputReserve ≤ window`. `summaryMemory` no
  participa en la suma de la ventana (su llamada es aparte): su resolución lleva
  `requested === applied === clamped` y `clipped: false`.
- **Canonicalización `explicit=false ⇒ threshold=80`.** La regla compartida
  `canonicalizeCompactionExplicit` se aplica en la entidad (`Conversation.create`
  y `withCompactionThreshold`), use case (`update-conversation-settings`),
  import (`import-character`) y plantilla (`apply-settings-template`), y el
  repositorio persiste el par canónico. Un lector S138/rollback interpreta el
  par `80/false` como "usar política". Contrato de `Conversation.create`: si
  `compactionThresholdExplicit` no se pasa, se asume `false` y un umbral no-80
  se canonicaliza a `80/false`; los llamadores deben pasar el flag (ver MINOR
  #1 en `Deferred`).
- **Semántica del `PATCH` de settings.** Solo `compactionThreshold` (cliente
  legacy): deriva `explicit = (clamp !== 80)`. Solo `compactionThresholdExplicit`:
  `true` conserva el umbral actual clampado, `false` fuerza `80`. Ambos: manda
  el flag (`false ⇒ 80`, `true ⇒ valor clampado`). Reset: `explicit: false`
  (solo o acompañado) deja siempre el par canónico `80/false`.
- **Export de conversaciones incluye `definition`.** Al exportar solo
  conversaciones, `export-character` incluye también la definición del personaje
  para que el export sea re-importable (round-trip). Es un cambio aditivo fuera
  del alcance estricto del RFC (que solo hablaba de los 4 campos); documentado
  aquí por el MINOR #2 del review. `EXPORT_SCHEMA_VERSION` permanece en `1`.
- **Migración `0024_context_overrides`.** Generada con Drizzle, renombrada a
  `0024_context_overrides.sql` y con el backfill
  `compaction_threshold_explicit = (compaction_threshold != 80)`. En el snapshot
  `0024_snapshot.json` se restauró el índice
  `memory_embeddings_memory_id_unique` que Drizzle había marcado para eliminar,
  para no colar un `DROP` ajeno a la slice; el journal mantiene el índice 24.
- **UI sin aritmética duplicada.** `context-overrides-card` consume props
  (overrides, presupuestos efectivos, resoluciones y ventana) y delega el cálculo
  en shared/API; `settings-panel` usa `resolveContextBudget` compartido (y
  `getContextPolicy`) para mostrar el valor por defecto de la política, sin
  duplicar la aritmética. El archivo queda en 496/500 líneas (ver NIT #6 en
  `Deferred`).
- **Lint en eval.** Se eliminaron las variables sin usar `character`/`version`
  en los evals por indicación del orquestador; sin cambio de comportamiento.

## Verificación

- **Tests:** `pnpm --filter @workspace/backend test` → **193 archivos / 1451
  tests** pasados.
- **Eval:** `pnpm --filter @workspace/backend eval` → **7 archivos / 150 tests**
  pasados.
- **Frontend:** `pnpm --filter @workspace/frontend exec vitest run` → **101
  archivos / 564 tests** pasados.
- **`pnpm check`:** `pnpm check:arch` **7/7**; typecheck **5/5** paquetes
  correctos; lint **5/5** paquetes correctos.
- **`pnpm build`:** **4/4 tareas** correctas (`Saved release 1.59.0`; sin
  cambios en `release.json`).
- **`pnpm audit --prod`:** sin vulnerabilidades conocidas.
- **Release dry-run:** no aplica; el diff no cambia `package.json`, lockfile,
  dependencias, packaging ni módulos nativos. Auditoría completa en
  `docs/10-slices/S144-release.md` (READY WITH NOTES).
- **CI:** `Checks` verde en el PR #185 (2m45s); squash merge en `be622f2`.
- **Prueba manual:** no realizada; el contrato está cubierto por tests unitarios,
  de integración y de UI.

## Review

- **Estado:** PASS WITH NOTES
- **Informe:** `docs/10-slices/S144-review.md` (revisor `slice-reviewer`,
  2026-12-19; sin BLOCKER ni MAJOR).
- **Bloqueantes resueltos:** ninguno.
- **Notas no bloqueantes:** ver `Deferred`.

## Deferred

Notas y nits del review que no bloquean el slice:

- **MINOR #1 — contrato de `Conversation.create`:** omitir
  `compactionThresholdExplicit` equivale a `false` y canonicaliza un umbral
  no-80 a `80/false`. Es el invariante canónico intencional y todos los caminos
  de producción pasan el flag; queda documentado como contrato de la entidad y
  en `Decisiones` para evitar que un llamador futuro pise el valor.
- **MINOR #2 — export de conversaciones incluye `definition`:** cambio aditivo
  fuera del alcance estricto del RFC, necesario para que el export sea
  re-importable; documentado en `Decisiones`.
- **NIT #3 — literales `80` en `import-character`:** `import-character` usa el
  literal `80` en lugar de `DEFAULT_COMPACTION_THRESHOLD` (consistencia
  cosmética, sin efecto funcional).
- **NIT #4 — `ExportSettingsSchema` permisivo a propósito:** en
  `character.routes.ts` los overrides no validan rango/entero (a diferencia del
  PATCH); el import clampa vía entidad sin abortar, por lo que no rechaza con
  400. Aceptado; merece un comentario explicativo en el futuro.
- **NIT #5 — `NaN` en `clampContextOverride`:** un `NaN` defensivo cae a `min`
  (0 = desactivar sección); inalcanzable con Zod `.int()` y guards de `null`,
  pero conviene revisarlo si se amplía la frontera de entrada.
- **NIT #6 — `settings-panel.tsx` en 496/500 líneas:** usa `resolveContextBudget`
  compartido (no aritmética duplicada, coherente con el RFC §5) para el valor
  por defecto de política; el archivo queda cerca del límite de 500 líneas.
- **NIT #7 — newline final de `meta/_journal.json`:** cosmético, generado por
  `drizzle-kit generate`.
- **Release/bump:** fuera de este slice; `package.json` sigue en `1.59.0` y la
  entrada queda bajo `[Unreleased]`. La auditoría de preparación de release está
  en `docs/10-slices/S144-release.md` (READY WITH NOTES → MERGED en `be622f2`).

## Commits

1. `5698fcd` `test(context): add S144 red tests for overrides and explicit threshold`
2. `c6a80b0` `feat(context): add section overrides and explicit threshold 80`
3. `135d64c` `docs(slice): add S144 docs, review and release readiness`
4. `be622f2` `feat(context): add section overrides and explicit threshold 80 (#185)` (squash merge)
5. `8809949` `docs(slice): mark S144 complete after merge (#186)`
