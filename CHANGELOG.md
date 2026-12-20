# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- **Embeddings**: automatic reindex retries for transient provider errors
  (network, timeout, 408, 429 and 5xx) with bounded exponential backoff and
  jitter, structured error classification (transient, permanent and invalid
  response) and per-profile policies: interactive retrieval/eager calls stay
  bounded with a short deadline and do not retry long timeouts, while background
  reindex uses the full profile. Retry diagnostics are logged with
  provider/model/attempt/error metadata only, never memory text, vectors or API
  keys. Retrying is configurable globally in `settings`, the Embeddings section
  and the UI (`embeddings_retry_enabled` and `embeddings_retry_max_attempts`),
  with defaults of enabled and 3 attempts.
- **Embeddings**: remote embedding target guardrails. Target locality is
  resolved from the effective URL (instance URL, global URL or `OLLAMA_BASE_URL`)
  rather than the provider name, and switching to a remote target that triggers
  an automatic reindex now requires backend confirmation: the API responds with
  `409` (`REMOTE_REINDEX_CONFIRMATION_REQUIRED`) and the pending memory count in
  `details.pendingMemories`, and the new optional `confirmRemoteReindex` flag
  (handled by the accessible confirmation dialog in the Embeddings section)
  completes the switch. Remote reindexes are capped per run by
  `embeddings_reindex_remote_limit` (default 200, editable in the Embeddings
  section); a capped run finishes as `completed` with the remaining `missing`
  count and `limitReached: true`, and the manual Reindex button continues from
  there. DTO and settings fields are additive, no migration is required,
  `EXPORT_SCHEMA_VERSION` stays unchanged and the existing retrieval/fallback
  thresholds are untouched.
- **Messages**: opt-in semantic recall over message history (message RAG,
  phase 1) behind its own `embeddings_message_rag_enabled` setting (default
  off) that shares the embedding target with the existing embedding pipeline.
  Messages are split deterministically into token-bounded chunks after OOC
  stripping, without new dependencies. The derived `message_embeddings` table
  (additive migration `0025_message_embeddings`, not exported;
  `EXPORT_SCHEMA_VERSION` unchanged) stores offsets and versioned hashes but no
  duplicated message text, and is populated by background, eager and lazy
  best-effort indexing with conditional writes, full-set replacement and a
  single-flight scheduler with resume and cancellation. Retrieval runs in the
  shared context loader with a 1-second query deadline, summary dedupe, a
  bounded budget and one chunk per message, and adds a `recalled` section to
  the system prompt after the summary, integrated with compaction and preview;
  when disabled, without vectors, or on provider failure, prompts and manifests
  fall back unchanged. Remote targets require confirmation (`409`
  `REMOTE_MESSAGE_RAG_CONFIRMATION_REQUIRED` with `details.pendingMessages`)
  and cap each run in messages (default 200, with `limitReached`). The
  Embeddings section gains the toggle, limit, status, polling and confirmation
  dialog, History shows a read-only status card, the manifest shows the
  selection and budget, and the additive API exposes
  `POST /api/settings/embeddings/message-rag/reindex`; DTOs, state and logs
  never contain message text, vectors or API keys. No version bump and no new
  dependencies.

## [1.60.0] - 2026-12-19

### Added

- **Context**: per-conversation manual overrides for memory, summary output and
  summary memory (`memoryOverride`, `summaryOutputOverride`,
  `summaryMemoryOverride`; `null` follows the policy, `0` disables the section)
  with policy override precedence, per-field reset and range validation.
  Compaction can now store an explicit threshold flag, so a hand-picked 80 wins
  over the `fast`/`deep` defaults while legacy 80 values still mean "use
  policy". The additive migration `0024_context_overrides` adds the columns and
  backfills the flag; exports, imports, branches and settings templates preserve
  the new fields (`EXPORT_SCHEMA_VERSION` stays 1), the conversation settings
  DTO, manifest and context budget expose the applied resolutions, and the
  History panel adds the override controls plus policy/manual and clipped
  indicators.
- **Memory**: changing the embedding target (provider, instance or active model)
  now queues a single background reindex with persisted progress in `settings`,
  restart recovery, per-memory failure counts and the S137 result contract; the
  Embeddings section shows the reindex status, counters and a bounded polling
  loop, and the embedding config DTO exposes the reindex state without memory
  text, vectors or API keys. No migration, no new dependencies, and the S136/S137
  thresholds are unchanged.

### Changed

- **Context**: context and tokenizer contracts are stricter:
  `CleanStreamOutput.content` is optional, `ContextTokenEstimate.toolTokens` is
  required, `TokenCalibrationPort.getLastUsage`/`recordUsage` are required, and
  `GenerateSummaryUseCase` takes its optional tail dependencies as
  `GenerateSummaryDeps`.
- **Context**: summary chunking is no longer quadratic; the chunk boundaries and
  token budget are unchanged.
- **Backend**: the send, continue and regenerate reply use cases take their
  dependencies as typed per-use-case objects (`SendMessageDeps`,
  `ContinueConversationDeps`, `RegenerateReplyDeps`), and the constructor wiring
  left unread after S140 is removed; no behavior change.
- **Memory**: embedding index status is aggregated in one query for the global
  configuration and per-conversation status also uses one query; the manual
  reindex is single-flight and reuses an in-flight run, and disabling embeddings
  cancels a running reindex and leaves the state idle.

### Fixed

- **Chat**: OpenAI-compatible no longer caches `includeUsageSupported = false`
  after a 404 (for example a wrong base URL), usage-only chunks are typed
  correctly, and the context usage badge no longer relies on a hidden test-only
  node.
- **Context**: summary chunking no longer repeats a token-count probe at a
  chunk boundary already known not to fit; chunk boundaries and token budget
  are unchanged.
- **Memory**: an edit made while an embedding is being computed no longer
  persists a vector for the stale text, in the eager path and in the reindex;
  reindex logs no longer include raw error messages or stacks, and a corrupt
  persisted reindex state falls back to idle.
- **Memory**: embedding reindex scheduling is hardened: saving a new embedding
  target now deterministically reports `pending` until the deferred background
  run starts, a resumed `pending` run keeps `errorCode: null` instead of being
  marked `interrupted`, and `activeRun` is always released after success or
  failure; the 4-minute polling cap is documented as the canonical bound.

### Removed

- **Context**: `rawEstimatedInputTokens` is no longer part of the public
  `ContextManifestDTO`; it is still used internally for calibration, so clients
  should not rely on it.

## [1.59.0] - 2026-12-06

### Added

- **Memory**: memories have a type (`fact`, `episode`, `thread`) that can be set
  when creating or editing a memory, shown as a badge, filtered in the list and
  included as `[type]` in the prompt; existing memories and older exports
  default to `fact`.
- **Memory**: deterministic lexical retrieval selects which memories reach the
  prompt by actor in the pending message, main actor, keyword hits, effective
  priority, type and recency, under a token budget derived from the effective
  window, with a stable order and no new dependencies.
- **Context**: the manifest lists the memory selection per memory (included or
  omitted, score and reason: actor, keyword, priority, thread, budget, decay or
  not relevant) and the context preview renders it.
- **Evaluation**: retrieval eval over three labeled conversations covering actor
  noise, keyword-only matches, budget cuts, decayed memories and score ties,
  alongside the existing context assembly eval.
- **Memory**: opt-in semantic retrieval via embeddings, local-first (Ollama) by
  default and remote (OpenAI-compatible) only by explicit choice, configured
  from an Embeddings section in the provider manager with a privacy warning for
  remote providers.
- **Memory**: hybrid retrieval fuses the lexical score with the cosine
  similarity of the memory vector (weight 2.0, threshold 0.55) and adds the
  `semantic` and `hybrid` selection reasons; disabled embeddings or a failing
  provider keep the lexical result unchanged.
- **Memory**: derived `memory_embeddings` table (migration 0022, cascade on
  delete, little-endian `Float32Array` BLOB) invalidated by text hash, provider,
  model and dimension, with eager best-effort indexing, lazy embedding on
  retrieval and a manual global reindex in batches of 16 reporting
  `indexed`/`missing`/`failed`. Vectors never travel in export/import.
- **Context**: the manifest exposes `memories.embedding` (`enabled`, provider,
  model, `indexed`, `missing`) so the preview can explain semantic retrieval.
- **Evaluation**: vector retrieval eval with a deterministic offline embedding
  fake covering paraphrases, partial synonymy, false proximity, provider
  fallback and budget cuts, plus the S136 fixtures as regression baseline.
- **Context**: per-conversation context policies (`fast`, `balanced`, `deep`)
  split the effective window deterministically between memory, summary and
  summary-memory and set the default compaction threshold; the additive
  migration `0023_context_policy` defaults to `balanced`, the policy travels in
  export/import, branches and settings templates, and History gets a selector
  while the context manifest shows the per-section breakdown with dismissible
  warnings.
- **Context**: real per-provider token counting: exact local counts for the
  OpenAI families via `gpt-tokenizer`, provider-reported usage from Ollama and
  OpenAI-compatible responses, and a calibrated, conservative fallback for the
  rest; the context preview shows the tokenizer source, the tools/format tokens
  and the last provider usage.
- **Context**: script-aware fallback for CJK, emoji, Arabic and other complex
  scripts, plus an in-memory calibration cache keyed by conversation, provider,
  instance and model.

### Changed

- **Memory**: duplicate CREATE proposals with the same normalized actor and title
  are applied as an update, and `apply`/`apply-all` return
  `{ memories, created, updated, discarded }` so the UI can report what
  happened.
- **Memory**: the unique index is `(conversation_id, actor, title)`, so two
  actors can keep a memory with the same title while one actor still cannot
  duplicate it.
- **Context**: the prompt memory line shows the type, and the proposal tool and
  fallback block accept an optional `type` that the server normalizes to `fact`.
- **Settings**: the embedding target (provider, instance, model and active
  dimension) persists in `settings` and is exposed through
  `/api/settings/embeddings` without secrets; a `POST` to
  `/api/settings/embeddings/reindex` reindexes every conversation.
- **Memory**: prompt memory selection accepts optional semantic scores while
  keeping the S136 order, budget and reasons; `selectMemoriesForPrompt` stays
  synchronous and an async orchestrator resolves the semantic signal.
- **Context**: `balanced` keeps the previous chat and compaction budgets;
  `summaryOutput` floors the ratio (573 at 5735) and the summary prompt caps its
  memory section (12%, 256–2048); the summary uses the same lexical or hybrid
  retrieval as the chat, with the last user turn as query and the player
  character included in `mainActors`.
- **Context**: `80` remains the legacy default compaction threshold, so only a
  stored value other than `80` counts as an explicit override; `fast` and `deep`
  apply their own 70/90 defaults otherwise.
- **Context**: compaction, summary chunking, lorebook and memory budgets, the
  manifest and the preview use the resolved token counter instead of `chars/3`;
  exact counts can compact earlier and change how many memories or lorebook
  entries fit, while the S136/S137 selection rules and the S138 policies are
  unchanged.
- **Chat**: OpenAI-compatible requests ask for usage on a best-effort basis and
  retry without `stream_options` when the server rejects it.

### Fixed

- **Chat**: regenerating or continuing a reply keeps the lexical memory signal
  by using the last user message of the history as the retrieval query.
- **Memory**: a memory below the decay threshold stays out of the prompt even
  when its actor or a keyword appears in the message.
- **Memory**: the embedding provider and instance pair is validated on the
  server, so a local provider cannot point at a remote instance and leak memory
  text; `hasApiKey` also checks the inherited global API key.
- **Memory**: the active embedding dimension is written after the first
  successful embed (not only after a reindex), cleared when the target changes,
  and the reindex rejects vectors whose length does not match it.
- **Context**: the summary retrieval queries with the last user intervention,
  includes the player character in `mainActors`, and normalizes the policy
  through the conversation entity while preserving `INVALID_CONTEXT_POLICY` for
  invalid values.
- **Context**: calibration records the raw (uncalibrated) prompt estimate, so the
  ratio converges to the observed/raw relation instead of its square root.
- **Context**: tool schemas and chat-template overhead are counted, and the
  multilingual fallback no longer underestimates CJK, emoji or Arabic text.

### Tests

- Backend coverage for the memory entity, migration 0021, repository, lexical
  retrieval, consolidation, prompt and tool schema, proposal normalization and
  export/import; frontend coverage for the type controls, filters and selection
  preview; regression tests for regenerate/continue and the `thread` decay
  boundary.
- Backend coverage for the embedding adapters, migration 0022, the BLOB
  round-trip, the embedding service, hybrid retrieval, the config/reindex API
  and its use cases; frontend coverage for the embedding settings section;
  vector eval for paraphrases with the S136 fixtures as regression.
- Backend and eval coverage for the context-policy budgets, migration 0023,
  legacy exports, compaction thresholds 70/80/90 and 80/85, net mode, the
  summary-memory cap and the summary retrieval; frontend coverage for the policy
  selector and the manifest budget breakdown and warnings.

## [1.58.1] - 2026-11-21

### Added

- **Tooling**: Context7 MCP for versioned library documentation and a
  `modern-web-guidance` skill/CLI for web platform guidance.
- **Tooling**: `backend-database-review` skill with a hexagonal Drizzle/SQLite
  checklist.
- **Docs**: S135 modern web and backend/database audit reports.

### Changed

- **Characters**: card preview, import and update fallbacks (description and
  greeting) follow the request `Accept-Language` instead of always using
  English.
- **Context**: the working-window boundary is shared by the effective-window
  resolver and the conversation settings cleanup, so a window that leaves
  exactly the reply reserve is accepted consistently.
- **Lorebooks**: the shelf order uses `created_at, id` for stable pagination.
- **Website**: the committed release snapshot is refreshed to 1.58.0.

### Fixed

- **Chat**: pressing Enter during an IME composition no longer sends the
  message; the input also has an accessible name.
- **Lorebooks**: reordering entries rejects ids from another book and
  duplicates instead of silently updating them.
- **Cards**: exported `extensions.rm` omits `subtitle`/`instructions` when they
  are null and clears stale imported values, so clearing a field in the editor
  survives the export.
- **Lorebooks**: the key list input resyncs when the selected version changes
  while preserving a trailing comma during typing.
- **Frontend**: reduced-motion preferences, text wrapping and image
  loading/decoding hints are applied consistently.
- **Tooling**: removed the unused `MAX_CARD_JSON_BYTES` constant.
- **Website**: release fetch script messages are in English.

## [1.58.0] - 2026-11-21

### Added

- **Lorebooks**: complete library with standalone book creation, in-use/unused
  filters and a detail page with Identity, Settings, Entries, Versions, Link and
  Danger sections.
- **Lorebooks**: full version history; previous versions are read-only and can be
  restored as a new version.
- **Lorebooks**: usage by version grouped by character ("In use by" and
  "History"), with real character and version counts on the shelf.
- **Lorebooks**: link a book to a character from the book itself, creating a new
  character version.
- **Lorebooks**: soft delete with a warning; character versions that used the
  book keep working and the book is restored by importing it again.
- **Lorebooks**: standalone import and export per book and version in CCv3 and ST
  native, with `origin_id`/`source_key` matching, an import preview and explicit
  history reconstruction. Export per version carries `extensions.rm.originId`
  additively and preserves unknown keys.
- **Chat**: alternate-greeting picker at conversation start, applied to the first
  message of the new conversation.
- **Models**: each model resolves its context window and its output limit with
  provenance and confidence (manual override, server introspection, provider
  catalog, curated LiteLLM table, size heuristic and default value) and computes
  a safe working window that reserves the output plus a 5 % safety margin.
- **Models**: curated catalog vendored from LiteLLM, with provider-prefix aliases
  and a refresh script
  (`pnpm --filter @workspace/backend catalog:refresh`).
- **Models**: manual overrides per app, model and instance in `settings`, an
  in-memory cache for probes (15 min) and the
  `GET /api/providers/:id/capabilities` endpoint.
- **Settings**: the Model dialog shows the resolved window, the output limit,
  the provenance, the confidence and the safe working window, with an "Apply
  detected" button.
- **Context**: the preview shows a per-section manifest with estimated tokens,
  included or omitted sources and the reason; sending and the preview share the
  same compiler.
- **Evaluation**: deterministic evaluation bench for context assembly
  (`pnpm eval`), with no network or real providers.
- **Context**: the conversation stores the applied working window in its own
  field, separate from the model's raw window, which is kept intact.
- **Characters**: import and export of SillyTavern-compatible character cards in
  JSON and PNG (V1/V2/V3, `chara`/`ccv3` chunks with `ccv3` taking precedence),
  preserving unknown fields so no data is lost on the round trip.
- **Characters**: native card fields (personality, scenario, example messages,
  alternate greetings, creator notes, tags, creator, card version, gender,
  pronouns and tagline), with a creator-notes panel, tag/gender/pronoun chips,
  alternate greetings and tagline in the UI; creator notes are never sent to the
  model.
- **Lorebooks**: lorebooks embedded in the card and standalone (CCv3 and
  SillyTavern native format) linked to the character, with activation by primary
  and secondary keys, selective logic, constant entries, insertion order,
  position, case sensitivity, whole words, scan depth, token budget and bounded
  recursion.
- **Context**: `system_prompt`/`post_history_instructions` card overrides;
  `system_prompt` replaces only the persona block and keeps the rest of the
  prompt scaffolding.
- **Characters**: standalone lorebook import and export, and a "Create" modal
  with Character/Lorebook tabs.
- **Compatibility**: SillyTavern compatibility is implemented clean-room from the
  public V2/V3 specifications, with size limits, PNG validation and no user
  regexes or network calls.
- **Library**: the sidebar groups Characters, Lorebooks and Played characters,
  and the "Create" dialog offers two equally weighted tiles (Character and
  Lorebook) without tabs.
- **Characters**: sectioned page with Identity, Card, Knowledge cards, Lorebook
  and Versions, sticky navigation, a save bar and a single save per version.
- **Lorebooks**: immutable book versions; each character version pins a specific
  version and older versions are read-only.
- **Characters**: card contract `GET/PUT /api/characters/:id/card` with
  `extensions.rm`, which round-trips the subtitle, instructions, knowledge cards,
  version number and the lorebook reference.
- **Lorebooks**: `/lorebooks`, `/lorebooks/new` and `/lorebooks/:id` pages with a
  version selector, and creation of a standalone book with its first version.
- **Library**: own card-first visual layer (cold paper, violet ink, cover
  typography and subtle grain) for the shell, the character list, the Create
  dialog, the character pages and the lorebook shelf.
- **Characters**: list cards show tags, creator and current lorebook; the detail
  page exposes new conversation, RM/card export, deletion, JSON card inspector
  and the versions view.
- **Lorebooks**: export of a standalone book from its detail page, All/In
  use/Unused filters on the shelf and collapsible entries with all their fields.

### Changed

- **Lorebooks**: the shelf paginates and filters in SQL and shows real usage
  ("Used by N characters · M versions" or "Unused").
- **Library**: the character and lorebook listings use shelf cards, vertical
  section navigation, a summary rail and a save bar; the profile image form
  becomes a compact row while editing.
- **Lorebooks**: entry editing uses the full editor (keys, position, priority,
  selective logic and flags) instead of the reduced form.
- **Dependencies**: Astro 7.4.7 and `@astrojs/node` 11.1.12 (security patches),
  Vite 8.3.8 and a stable `@emnapi` override to keep `astro check` compatible
  with the language server.
- **Models**: `GET /api/providers/:id/model-context` keeps its contract and now
  returns only what the live probe detects: it does not use the curated table,
  the heuristic, default values or an expired cache.
- **Settings**: "Detect" refreshes the backend cache and re-reads the suggestion;
  on OpenAI-compatible providers it only refreshes the resolution, with no
  empty-detection notice.
- **Dependencies**: `@types/better-sqlite3` 9.6.0 (types only; the
  `better-sqlite3` runtime stays on 13.0.3).
- **Compaction**: compaction and the preview use the applied working window when
  it exists and no longer subtract the response reserve twice; conversations
  without a working window keep the previous behaviour.
- **Context**: assembly places `personality`, `scenario` and `mes_example` in
  their section, lorebook entries before/after the character and
  `post_history_instructions` at the end; without that data the prompt does not
  change.
- **Context**: the manifest exposes how many lorebook entries were dropped for
  budget reasons (`lorebook.overBudget`).
- **Characters**: the "Tarjetas" section is renamed to "Fichas" (EN: "Knowledge
  cards") across the UI.
- **Context**: the prompt and the preview use the lorebook version linked to the
  character version, not the live book.
- **Characters**: importing a card or a lorebook creates its first version and
  links it to the character version, so the prompt and the exported card already
  see that book.

### Fixed

- **Lorebooks**: the character detail resolves linked lorebook versions in
  batches instead of one lookup per version, and version entries expose stable
  synthetic ids so snapshots round-trip between the editor and the API.
- **Lorebooks**: importing a deleted book with different content gives the new
  book a fresh `origin_id` (including `extensions.rm.originId`) instead of
  reusing the imported one.
- **Lorebooks**: the "Export lorebook" button now downloads the book from its
  detail page; it used to render without an associated action.
- **Characters**: the detail page restores start conversation, export, delete,
  view versions and inspect JSON card, which were only reachable from the list's
  context menu.
- **Lorebooks**: editing a book shows every field of each entry again (keys,
  position, priority, selective logic and flags), and a save error no longer
  replaces the page with the "not found" state.
- **Characters**: the card preview while creating a character uses the original
  image (no reduced variant), updates as soon as the image is cropped and stays
  sharp on desktop and mobile.
- **Settings**: "Apply detected" explicitly overwrites a manual window and stores
  the model's raw window together with the safe working window; "Detect" also
  updates when there is a manual value.
- **Settings**: switching models no longer erases a hand-written window; only the
  automatically detected value is replaced.
- **Models**: a successful probe that returns no data no longer keeps a stale
  claim in the cache.
- **Models**: editing or deleting a provider instance invalidates the cached
  capabilities of that instance.
- **Context**: conversations use the character version they were created with,
  like the preview; before, sending could use the latest version after editing
  the character.
- **Settings**: "Apply detected" no longer reserves the output twice; the
  response limit is only sent when it is a positive value; imported or template
  working windows that do not fit are dropped safely.
- **Characters**: the 15 MB limit on the card and lorebook routes applies before
  the global 1 MB limit, so large cards no longer fail with 413.
- **Characters**: the `chara`/`ccv3` PNG chunks require standard base64 of UTF-8
  JSON; a non-base64 payload is rejected with `INVALID_CARD_PNG` instead of being
  interpreted as JSON.
- **Characters**: editing a lorebook keeps the book settings, the unknown fields,
  `sourceId` and the numeric position, so saving does not degrade the imported
  format.
- **Lorebooks**: editing a book no longer alters existing conversations, which
  keep the version they were created with.
- **Characters**: imports of existing cards and lorebooks no longer lose the book
  in the prompt or in the exported card.

## [1.57.2] - 2026-11-05

### Fixed

- **Summaries**: "Generate summary now" without new messages shows a localized
  yellow notice instead of a red error (`NO_NEW_MESSAGES`).
- **Chat**: entering or returning to a conversation leaves the scroll at the end
  of the last message; loading older messages no longer triggers on entry and the
  anchor measures the actual heights of recent messages.

## [1.57.1] - 2026-10-29

### Fixed

- **Summaries**: the list no longer overflows on mobile; the generate button
  takes the available width and the model name is truncated on the cards.
- **Compaction**: a manual summary now runs a real compaction and refreshes the
  indicator; the summary budget is computed from the available space and, if the
  response reserve does not fit, it is reduced for that send with a notice. If
  the summary still does not fit it is trimmed or dropped instead of blocking the
  chat with `CONTEXT_TOO_LARGE`.
- **Continue**: a synthetic continuation instruction is added so the model does
  not return empty or too-short responses.
- **Chat**: entering a conversation anchors the scroll to the last message,
  without the gap from the scroller spacer.
- **PWA**: `color-scheme` is declared and the light/dark `theme-color` variants
  are synced before the first paint so the status bar and the initial background
  follow the theme. The Android bottom navigation bar is controlled by the
  system/Chrome and cannot be changed from the web.

## [1.57.0] - 2026-10-28

### Added

- **Automatic compaction**: before sending, the app estimates the context and,
  on reaching the configured threshold, summarizes the oldest messages and keeps
  the recent ones that fit. Long transcripts are chunked, there is a fallback to
  trimming with a notice and a clear error if the system prompt does not fit. The
  visible history is not deleted and the manual summary stays available.
- **Context**: each conversation stores its context window. On Ollama it is
  detected automatically with `/api/show`; on OpenAI-compatible providers and
  unknown models it is chosen with quick settings (4k, 8k, 16k, 32k, 128k) or a
  manual value. The window travels in exports, settings templates and branches.
- **Chat**: the header shows a context usage indicator that includes the text you
  are typing, warns as you approach the compaction threshold and offers the
  breakdown (system, messages, response reserve and total) in the preview.
- **Settings**: the Model section warns about small windows and about a response
  reserve (`maxTokens`) that does not fit the configured window. The History
  section lets you choose the compaction threshold (50-95 %, 80 % by default).

### Changed

- **API**: the v1 REST/SSE contract is documented in `docs/13-api-contract.md`;
  events keep their names and `done` uses `{ "message": … }` in send, continue and
  regenerate.
- **Architecture**: context preparation, compaction, the provider, streaming and
  proposals are unified in an internal `ChatEngine` shared by the three response
  flows.
- **Settings**: `summaryFrequency` and `recentMessageCount` no longer appear in
  the UI. The engine decides how many messages to send based on the token budget;
  the database and export columns are kept for compatibility.
- **Summaries**: manual generation leaves the two most recent messages
  unsummarized so the next send keeps literal context.

### Fixed

- **Chat**: the context indicator discards stale responses and the preview limits
  rendering to the last 100 messages, keeping the full token count.
- **Settings**: `maxTokens` is capped at 200 000 and `contextWindow` at
  2 000 000; they are also trimmed when importing characters or applying
  templates.
- **Accessibility**: the "Compacting context…" notice no longer duplicates the
  screen reader announcement.

## [1.56.2] - 2026-10-28

### Fixed

- **Package startup**: the launcher detects whether the app is already running
  and opens that instance instead of launching another one. If the default port
  3001 is taken by another application it uses the next free one; an explicit
  `PORT` that is taken fails with a clear message.
- **Shutdown and restart**: restart uses `execve` on POSIX (same PID, session and
  terminal) and an attached process on Windows, so Ctrl+C and closing the console
  stop the app instead of leaving it in the background.
- **Chat**: the user message bubble no longer shrinks on large screens; the
  message container takes the available width and the bubble keeps its 80 %
  limit.

## [1.56.1] - 2026-10-28

### Fixed

- **Updates**: the package no longer includes the `versions/` entry that the path
  validator rejected, so new packages can be applied from 1.55.0. The validator
  also accepts that entry for compatibility.

## [1.56.0] - 2026-10-28

### Changed

- **Updates**: the state distinguishes the running version from the installed
  one and exposes `restartRequired`; the restart button only appears when it is
  needed. After restarting, a success notice shows the new version and, if the app
  does not come back, an error with retry.

### Fixed

- **Updates**: the panel syncs with the backend when it opens, so it no longer
  reuses a stale `job` from the cache or shows the restart button after having
  restarted.
- **Character editor**: the card list grows with the available window height on
  large screens, instead of staying at a fixed 384 px maximum. On small screens
  that value is still the minimum.
- **PWA**: the `html` background follows the active theme, so the PWA bottom safe
  area no longer shows white in dark mode.

## [1.55.0] - 2026-10-28

### Changed

- **Character prompt**: it states that the story is private fiction, asks to stay
  in character, forbids writing the user character's actions or dialogue, allows
  mature themes when the scene calls for them and limits the pace to 2-4
  paragraphs.
- **Response language**: the character replies in the language of the user's last
  message (unless the character Instructions say otherwise), with the UI language
  as a fallback.
- **Summary and title**: their instructions are generated in the UI language; the
  summary follows the conversation language and the title falls back to the UI
  language when the conversation is too short.
- **Memory proposals**: the prompt defines what a memory is, when to propose, how
  to avoid duplicates, the actor, the priority scale and the conversation
  language. UPDATE keeps the omitted fields and DELETE only needs the id; invalid
  proposals are dropped individually and the fallback block is cleared even with
  tool calling.
- **Memory proposals (UI)**: UPDATEs show a diff against the current memory and
  discourage accepting empty changes; DELETEs show the memory that will be deleted
  and ask for confirmation, also when using **Accept all**. The priority legend,
  the Create/Update/Delete labels and the edit form validation are added.

### Fixed

- **Memory proposals**: an UPDATE whose values already match the memory is
  dropped on the server (also in auto mode) without modifying `updatedAt`.
  Proposals are saved before the `done` event, and a response that only carries a
  tool call no longer loses them: they stay pending even if the turn returns
  `EMPTY_RESPONSE`.

## [1.54.9] - 2026-10-27

### Changed

- **Assets**: deleting an image no longer walks every conversation;
  `existsByAssetId` resolves the reference with an `EXISTS` query.
- **SQLite**: a 5 s `busy_timeout` and a 16 MB cache; WAL, foreign keys and
  `synchronous` stay unchanged.

### Removed

- **Dead code**: `findByIdWithMessages` and its DTO are removed, with no
  production callers; its mocks are cleaned up too.

## [1.54.8] - 2026-10-27

### Security

- **Site CSP**: every page publishes a CSP with `script-src 'self'` and hashes,
  including the inline scripts Starlight injects. The theme/language bootstrap
  is external and `_headers` adds HSTS and `frame-ancestors 'none'`.

### Changed

- **Character pagination**: `GET /api/characters` accepts `limit`/`offset` and
  the home page loads in pages with a **Load more** button.
- **Bounded lists**: conversations are filtered by the loaded characters and
  capped at 500; memories and summaries are also capped at 500 by default.
  Unbounded list loads are avoided.

## [1.54.7] - 2026-10-27

### Security

- **CSRF protection in the API**: state-changing requests from another origin
  are rejected before the body is parsed, including those without a body
  (`/api/updates/backup`, `/api/lan/enable`, restart, rollback, etc.). `Origin`
  and `Sec-Fetch-Site` are validated, with support for the development proxy,
  LAN and Tailscale.

### Fixed

- **API errors**: malformed JSON returns 400 `INVALID_JSON`, oversized payloads
  return 413 `PAYLOAD_TOO_LARGE` and unsupported encodings return 415. Unknown
  `/api` routes return a JSON 404 instead of Astro's HTML, and root validation
  messages no longer start with `": "`.
- **Conversations by character**: an `INNER JOIN` in
  `ConversationRepository.listByCharacterId` removes the N+1 when exporting
  characters or applying a settings template.

### Changed

- **Maintenance guardrails**: `AGENTS.md` documents the Dependabot policy, the
  security and performance invariants, the release dry run and artifact
  verification. CI runs `pnpm audit --prod`.
- **Chat performance**: streaming re-renders only its own bubble, existing
  messages are memoized and their content is parsed once per message.
  `chat.tsx` was split into `chat-streaming-bubbles.tsx` to stay within the
  500-line limit.
- **Backups**: only assets are copied; the live SQLite database, its WAL/SHM
  sidecars and the logs are left out. The 10 most recent backups are kept.

## [1.54.6] - 2026-10-27

### Changed

- **Astro formatting**: `prettier-plugin-astro` 1.x, based on the Astro 7 Rust
  compiler. The `.astro` files were reformatted and `astroCompressHTML: "jsx"`
  was pinned so formatting does not alter rendered spacing. No behaviour
  changes.

## [1.54.5] - 2026-10-27

### Changed

- **Logging and UUID**: pino 10, pino-http 11, pino-pretty 13 and uuid 14. The
  joint upgrade aligns the pino-http types; uuid 14 is ESM and already ships
  types, so `@types/uuid` is removed. No changes to log format, redaction or
  rotation.

## [1.54.4] - 2026-10-27

### Changed

- **better-sqlite3 13**: the database is migrated to the N-API version. It ships
  prebuilt binaries for Windows, Linux and macOS (x64/arm64), removes
  `prebuild-install` and keeps the compilation fallback. No schema changes or
  migrations.

## [1.54.3] - 2026-10-27

### Changed

- **Express 5**: the backend is migrated from Express 4.22 to 5.3. The
  `validate` middleware now defines an own property on the request to replace
  `req.query`, which is a read-only getter in Express 5. The query parser is
  explicit in `simple` mode; there are no route or API changes.

## [1.54.2] - 2026-10-27

### Changed

- **Dependency updates**: React 19.3, `lucide-react` 1.61, `@base-ui/react` 1.9,
  `@shadcn/react` 0.3, Radix Slot 1.5, Prettier 3.9, `turbo` 2.11, `shadcn`
  4.22 and the rest of the Dependabot patch/minor updates. The majors (Express
  5, `better-sqlite3` 13, `pino` 10, `uuid` 14, TypeScript 7) are left for
  later slices.
- **Dependabot**: the weekly groups now only include patch/minor updates;
  majors arrive as individual PRs so they can be reviewed one by one.

### Security

- **Transitive dependencies**: overrides for `undici` 8.12.3, `source-map-js`
  1.2.2 and `postcss-selector-parser` 7.1.7. `pnpm audit --prod` reports no
  known vulnerabilities.

## [1.54.1] - 2026-10-27

### Changed

- **Local data permissions**: on Linux and macOS the process uses `umask 077`,
  the `data/`, `backups/` and log folders are left at `700`, and the SQLite
  database (including WAL/SHM) at `600`. On Windows the system account
  protection and BitLocker are kept.
- **Security documentation**: full-disk encryption is explained, along with the
  fact that backups are plain text and that API keys must be rotated if the
  device or a copy is lost. App-level encryption (passphrase/SQLCipher) is
  discarded for this local-first usage model.

## [1.54.0] - 2026-10-27

### Changed

- **Security headers and CSP**: the backend listens on `127.0.0.1` by default,
  uses `helmet`, sends `frame-ancestors 'none'` and `Permissions-Policy`, and
  marks `/api` responses as `no-store`. Astro generates a CSP with
  `script-src 'self'`; the theme/service-worker scripts moved to
  `/rm-bootstrap.js` so no inline scripts are needed.
- **Dependabot for npm/pnpm**: weekly updates grouped by production and
  development dependencies, in addition to the GitHub actions.

## [1.53.0] - 2026-10-27

### Added

- **Ed25519-signed releases**: every release publishes `SHA256SUMS.sig` and the
  updater verifies the signature with an embedded public key before trusting
  the checksum. A release without a signature or with an invalid signature is
  rejected. Key rotation is documented in `docs/12-release-signing.md`.

## [1.52.0] - 2026-10-27

### Added

- **Chat history pagination**: a conversation opens with the last 50 messages
  and loads earlier pages automatically when approaching the start, keeping the
  scroll position. It includes a manual button, a spinner and a retry on
  network failure. New endpoint `GET /api/conversations/:id/messages` with a
  position-based cursor.

### Changed

- **Memory staleness**: turns since the last update are computed in the
  backend, so the memory list no longer depends on loading the whole history in
  the client.
- **Lighter rewind**: the response returns only the ids of the deleted messages;
  the client truncates the messages it already has and refreshes memories,
  proposals and summaries.
- **Chat opening**: the detail uses version summaries instead of loading every
  character version and card.

## [1.51.2] - 2026-10-27

### Changed

- **Zod 4**: the validation layer is updated to 4.6.7, with modernized schemas
  (`z.looseObject` and `z.url`) and the same API error codes.
- **OpenAI SDK 7**: the adapter is updated to 7.44.0 while keeping Chat
  Completions to stay compatible with Ollama, LM Studio, vLLM and compatible
  endpoints.
- **Vitest 5**: the test runner is updated to 5.0.5 in the backend and the
  frontend, with Vite 8 declared explicitly and the frontend config adapted to
  `import.meta.dirname`.

## [1.51.1] - 2026-10-27

### Changed

- **Drizzle ORM 0.45.4 and drizzle-kit 0.31.11**: upgrade of the persistence
  layer and the migration tool. There are no schema changes or new migrations:
  `db:generate` detects no differences and the existing history applies
  correctly to a temporary database. The production audit no longer reports
  Drizzle's high-severity vulnerability.

## [1.51.0] - 2026-10-27

### Changed

- **Database performance**: new indexes for messages, summaries, memory
  proposals, versions, cards and conversations. Character and conversation
  listings use batch queries instead of N+1, generation loads only the recent
  window and memory staleness only queries timestamps. Summary generation with
  previous history reads only the new messages, and the title uses the most
  recent summary plus the last 20 messages.

### Fixed

- **Last message of a conversation**: `findLastByConversationId` now sorts
  descending and returns the last message, not the first one.

## [1.50.2] - 2026-10-27

### Fixed

- **Portable package without build tooling**: the dependency scanner mistook
  Astro JSDoc examples for real imports and bundled Astro, Vite and their native
  binaries. The package is back to ~63 MB (from ~95 MB) and the smoke test
  confirms it starts with its bundled runtime.

## [1.50.1] - 2026-10-27

### Changed

- **Node.js 24.22.1**: `.nvmrc` pins the latest patched LTS; CI, release, deploy
  and the runtime copied into the portable package use that same version. The
  minimum for development rises to 22.23.4, and packaging aborts if the local
  runtime does not match `.nvmrc`.
- **Runtime and build dependencies**: Express 4.22.3 with body-parser 1.20.9,
  proxy-addr 2.0.8 and qs 6.16.1; Astro 7.4.2 with `@astrojs/node` 11.1.9. The
  `shadcn` CLI and `zod` are no longer production dependencies of `packages/ui`
  because they are not used at runtime.

### Fixed

- **Provider keys are no longer exposed by the API**: listing, creating and
  updating instances returns a DTO without `apiKey`; the key stays only in the
  internal record used by the adapters. The form's `console.log` that printed
  the key in development is also removed.
- **Verified updates**: every release publishes `SHA256SUMS` and the updater
  compares the hash before extracting. If the checksum is missing, the hash does
  not match or the archive contains paths outside the version, the update is
  rejected. The tag is also validated as a semantic version before being used
  in paths.

## [1.50.0] - 2026-10-27

### Added

- **Re-crop saved images**: the character profile picture, the chat custom
  image and the chat background can be re-cropped from their original asset
  without selecting the file again. Animated GIFs keep their original file.
- **Inactivity notice for the phone link**: when the watchdog turns the link off
  after the configured idle time, the app shows a one-time notice and the Phone
  dialog explains the automatic disable. Inactivity still counts only remote
  use.

## [1.49.0] - 2026-10-26

### Changed

- **Conversation titles follow the summary and the conversation language**:
  after every summary — automatic or manual — the auto title is regenerated and
  pushed through a new `title-generated` event. The prompt now asks for the same
  language as the conversation, with the UI locale only as a fallback, instead
  of hardcoding Spanish.

## [1.48.0] - 2026-10-26

### Added

- **Memory regression tests**: the memory and memory-proposal use cases
  (create, update, list, list proposals, apply and apply-all) and their HTTP
  routes now have tests, including validation and the missing-memory 404.
- **Public website (roleplay-manager.com)**: new `packages/website` Astro site
  with a bilingual landing (EN/ES), OS-aware download selector, `/download`
  page and release snapshot fetched from GitHub.
- **Bilingual documentation**: `/docs` and `/es/docs` now use Starlight, with
  installation guides, AI providers, characters and branches, memory and
  summaries, phone access, data and updates, troubleshooting, glossary and
  development documentation.
- **Real app screenshots and social cards**: the landing now uses localized
  captures for the welcome, chat, library and phone sections, plus 1200×630
  Open Graph images for English and Spanish. The English library and both mobile
  Alice conversations were recaptured with the correct UI language.
- **Custom 404 and docs download CTA**: a bilingual 404 with the mascot and a
  locale-aware download link in the Starlight header.
- **Website deploy workflow**: GitHub Actions builds and deploys the site to
  Cloudflare Pages on website changes; a release relaunches it so the download
  snapshot stays current.
- **Production site**: `roleplay-manager.com` is live with HTTPS, HSTS and a
  `www` → apex redirect.

### Changed

- **Neutral Spanish**: public documentation, landing copy and in-app tutorials
  now use neutral Spanish (tuteo, «equipo», «Wi-Fi», «versión», «incidencia»)
  instead of voseo and regional wording.

### Fixed

- **Manual conversation titles are preserved**: automatic title generation now
  leaves an existing manual title untouched; the explicit “Regenerate
  automatically” action still replaces it.
- **Accessible controls**: icon-only controls (send, continue, alternative
  arrows, model combobox, edit actions) now have translated accessible names,
  assistant actions and destructive buttons meet the contrast threshold in
  light and dark mode, and the image dropzone exposes its visible hint.
- **Loading and error states**: the character library, personas and providers
  show an explicit error with a retry action instead of an empty state, inline
  errors are announced, and the providers screen has a loading state.
- **Logs download link**: the link is always relative, so server and client
  markup match and remote clients download through their own origin.
- **Mobile steps spacing**: the first step in “From download to first scene”
  now keeps the same top padding as the other steps, so the separator is no
  longer too close to “01”.

## [1.47.0] - 2026-10-14

### Added

- **Reply format rules in the system prompt**: asterisks are reserved for
  actions, Markdown (headings, bold, lists, tables, code blocks) is banned
  except for the `memory_proposals` block, and emojis are off unless the
  character Instructions say otherwise. Replies must start and end directly,
  with at most one blank line between paragraphs.
- **Deterministic reply cleanup**: generated replies are normalized before
  they are stored — padded edges, excess blank lines, heading/bold/bullet
  markers and emojis are removed (emojis survive when the character
  Instructions mention them), while `*actions*` are respected. User text is
  trimmed, the live stream hides leading blank lines, and the message renderer
  trims legacy rows.

## [1.46.2] - 2026-10-14

### Fixed

- **Chat images now load on remote clients (LAN, Tailscale, tunnels)**: asset
  URLs embedded in server-rendered markup are always relative, so every client
  resolves them through its own origin and the same-origin `/api` proxy instead
  of the packaged app's `http://localhost:<port>`.

## [1.46.1] - 2026-10-13

### Removed

- **Press launch kit retired**: the announcement drafts, artwork and README
  screenshots added in #17 were reverted before release; the material stays in
  the git history.

### Fixed

- **Character export no longer fails with a validation error**: the export
  route's schema now derives its accepted sections from the shared list, so
  `conversations.images` — sent by the dialog since S31 but rejected by the API —
  is valid again.

## [1.46.0] - 2026-10-13

### Added

- **Settings templates now carry the custom chat image**: exporting
  `standaloneSettings` includes the image id plus its binary, and applying the
  template recreates the asset on the destination character (or reuses a local
  one, warning when it cannot be resolved). `null` removes the image.
- **PWA install previews and shortcuts**: the manifest declares real screenshots
  (character library, visual-novel chat and a phone shot) for Chrome's rich
  install dialog, plus quick shortcuts on the installed icon (Tutorials,
  Providers, Logs). `display_override` was left out on purpose: with no
  window-controls-overlay UI it would not change anything visible.
- **Export and import personas**: each persona plate has an Export action that
  downloads a standalone `player-character-export` JSON file, and the header has
  an Import button with a drop-or-pick dialog (kind, schema version and fields
  validated with translated messages; duplicates are allowed, like characters).

### Changed

- **Providers & Player characters redesign** (PM.27, closes the Ink & Violet
  rollout): both screens get display headings with a lede; providers show the
  current model in an ink plate, each card carries an icon plate, a state-dot
  chip and hairline-divided sections (instances are rows now, no card nested in
  a card), and personas become plates with a Dela Gothic monogram, quiet
  actions and a mascot empty state.

### Fixed

- **The chat opens anchored to the last message**: the scroller's trailing
  spacer left a ~400px gap under the last message when a conversation loaded;
  the end is now aligned just above the composer.
- **Stop sequences are no longer double-encoded when saving settings** (a bug
  since S5: the JSON column was stringified twice, which corrupted conversations
  — and crashed their chat — whenever `stopSequences` was sent, including every
  "Apply settings" run). Corrupted rows heal on read; no migration needed.
- The persona card actions no longer overflow in Spanish: Editar, Exportar and
  Eliminar now live in an **Options** dropdown menu (the same component the rest
  of the app uses for action lists), leaving a single button in the card footer.
- **Memory-proposal blocks from local models no longer get lost or leak into the
  chat**: extraction tolerates drifted labels (caps, hyphens, spaces),
  unterminated blocks (a response cut mid-block), trailing commas, prose around
  the array, an object wrapper and lower-cased operations — every block is
  stripped, and a warning with a sample is logged when one cannot be read.

## [1.45.0] - 2026-10-12

### Added

- **Roll back to a previous version**: the updates panel now offers returning to
  the `versions/<v>` folder the last update left on disk, with a confirmation
  step and the same restart guidance. Going forward again is the regular update
  flow, and your data is never touched.
- **Install button for the PWA**: the welcome screen and the Phone menu offer
  the native install prompt when the browser captured it (Chrome/Android) and
  link to the tutorial on iOS. A minimal pass-through service worker is now
  registered so Chrome Android can offer a real (WebAPK) install.

### Fixed

- The PWA tutorial claimed the app could be installed over the home network:
  installation needs a secure connection (HTTPS), so it only works with the
  Tailscale address. Both tutorials now say so.

## [1.44.0] - 2026-10-12

### Added

- **Tutorials screen** (`/tutorials`): nine step-by-step guides for the tricky
  parts — phone access with Tailscale, installing the app on the phone, home
  network access, AI providers, creating/exporting/importing characters,
  conversation branches, memories & summaries, customizing the chat, and your
  data & updates.
- Cards grouped by category with a search box; each guide opens in a dialog
  with numbered steps, tips and a button that jumps to the matching feature.
  Guides are **bilingual** (es/en) and directly linkable
  (`/tutorials?t=branches`).
- New **Help** section in the sidebar and a link from the welcome screen.

### Changed

- `/tutorials` renders inside the app shell even before onboarding is finished,
  so the welcome-screen link works.

## [1.43.0] - 2026-10-12

### Added

- **Memories grouped by actor**: the dynamic-memory section now shows a
  collapsible section per actor — initial avatar, count, and the _Character_ /
  _You_ badges when they can be resolved — ordered with the conversation's
  character first and remembered per conversation.
- **Search inside the section**: filters by actor, title or description and
  auto-expands the groups with matches without overwriting your saved
  open/closed state.

### Changed

- Memory cards no longer repeat the actor (it heads the group) and lead with the
  priority badge; the section header summarises the totals.

## [1.42.0] - 2026-10-12

### Added

- **Application logs on disk, with a viewer**: pino now writes rotating files
  to `data/logs` (5 MB × 5, ≈30 MB at most) next to the console output, and
  **System → Logs** shows the most recent entries with a level filter
  (all / info+ / warnings+ / errors), auto-refresh, copy and a download button
  for the whole history.
  - Credentials are redacted (`authorization`, `cookie`, `x-api-key`,
    `set-cookie`) before anything reaches the disk.
  - `LOG_DIR` overrides the folder (defaults to `<DATA_DIR>/logs`).

### Fixed

- The portable package now ships `pino` and its transport (`pino-roll`): with
  the new file logging they must exist at runtime, because the logger loads its
  transport by name and spawns a worker. The package smoke test checks that the
  rotating log file is written inside the portable folder.

## [1.41.0] - 2026-10-12

### Added

- **Fullscreen focus mode for the chat**: pick _Pantalla completa_ in the
  conversation settings menu and the chat overlays the whole app — sidebar,
  header and padding included — with the background image stretched edge to
  edge and only the messages, their context menus and the composer visible.
  Leave it with the floating button or `Escape`, and the composer turns
  translucent so the background reaches the bottom.

### Fixed

- The avatar link in the chat header had a hardcoded Spanish label; it is
  translated now.

### Changed

- The chat header lives in its own component (`chat-header.tsx`).

## [1.40.5] - 2026-10-12

### Fixed

- The **character edit header** no longer overflows on small screens: below
  640px the title and the actions stack, and the buttons wrap, so _Delete_ and
  _Save changes_ stay inside the card (at 320px the page used to scroll
  sideways by 179px and the title broke into two squeezed lines).

## [1.40.4] - 2026-10-12

### Fixed

- **The Windows package now extracts with Windows' built-in zip tool.** bsdtar
  archived the stage as `.`, which prefixed every entry with `./`, and Explorer
  drops such entries (it showed the zip as invalid; 7-Zip and `tar` worked
  around it). The zip is now created listing the top-level entries explicitly,
  and the package smoke test fails if a `./` prefix ever comes back.
- The **v1.40.3 Windows asset was rebuilt** with the same fix (identical app
  content) and its release notes were updated, so that version can be extracted
  too.

## [1.40.3] - 2026-10-12

### Fixed

- The release workflow no longer fails when two pushes land close together:
  runs are **serialized** (`concurrency`, queued instead of cancelled) and the
  publish step is **idempotent**, so a race cannot produce a
  `release already exists` error after a successful publication.

## [1.40.2] - 2026-10-12

### Added

- **Contribution flow**: a `CI` workflow now runs the quality gates, tests and
  build on every pull request (and on `master` after a merge), plus
  pull-request and issue templates.
- **`master` is protected**: changes only land through pull requests that pass
  the `Checks` job; force-pushes and deletions are blocked, merges are
  squash-only and the branch is deleted on merge. Discussions are enabled for
  questions and ideas.

### Changed

- `CONTRIBUTING.md`, `AGENTS.md` and both READMEs document the
  branch → PR → checks → squash-merge flow, and ask contributors not to bump
  the version or edit the changelog.

## [1.40.1] - 2026-10-09

### Changed

- **Release pipeline maintenance**: the GitHub Actions that build and publish
  the portable packages now run on their Node 24 releases (`checkout` v7,
  `setup-node` v7, `upload-artifact` v7, `download-artifact` v8 and
  `pnpm/action-setup` v6), and every runner is pinned to an explicit image
  (`ubuntu-26.04`, `windows-2025`, `macos-26`), so a `-latest` label
  migration cannot change the build OS unnoticed.
- Weekly **Dependabot** updates keep the workflow actions current.

## [1.40.0] - 2026-10-09

### Added

- **Delight and finish pass (S62)**: new messages settle in with a soft
  entrance, the streaming caret is now an ink brush stroke, and the mascot
  appears in the empty chat, the no-results search and the character
  not-found state.
- **Mobile platform layer**: safe-area support for notched phones (shell
  header, chat composer and chat height), 16px inputs on touch screens so
  iOS does not zoom, no tap highlight, no long-press selection on controls,
  no pull-to-refresh bounce, and `viewport-fit=cover`.
- **`DESIGN.md`** at the repo root plus a `.impeccable/design.json` sidecar:
  the built design system is now documented with machine-readable tokens
  (colours, typography, radii, components), a motion vocabulary and named
  rules such as _The Ink-Before-Chrome_ and _The Flat-by-Default_.

### Changed

- Every animation and transition is damped for users who ask for reduced
  motion.
- The active sidebar item exposes `aria-current="page"` and the browser
  `theme-color` follows the app's real light/dark mode instead of the
  system preference.

## [1.39.0] - 2026-10-09

### Added

- **Per-conversation chat appearance (S61)**: every conversation now stores its
  **message style** — _bubble_ (classic), _document_ (full-width prose) or
  _visual novel_ (name plates over the chat background) — plus **dialogue
  colours** for the character and for you, chosen from a palette or reset to
  the theme. Branches inherit the look, and it travels in character exports
  and settings templates.
- A new **Chat appearance** block in the conversation Customization dialog
  with style cards and colour swatches.
- Out-of-character comments (`//…//`) render as a legible monospace pill in
  every style and both modes.

### Changed

- Character dialogue is tinted with its colour in every style; your dialogue
  colour applies in _document_ and _visual novel_.
- Custom dialogue colours are lifted slightly in dark mode so mid tones stay
  readable.

### Fixed

- The conversation settings endpoint (and the settings-template schema) now
  accept the new appearance fields instead of silently dropping them; a route
  regression test covers the contract.

## [1.38.0] - 2026-10-09

### Added

- **Library and app shell redesign** (S60): the characters screen is now a
  story shelf — a typographic page head with a lede, a search/sort toolbar
  with a live count badge, image-led cards with a 16:10 cover, a violet
  version chip and a hover lift, a dashed «Create character» card in the
  grid, and the character's initial as the cover placeholder when there is
  no picture. The empty shelf shows the mascot with a create call to action.
- **`MascotPose`**: a brand component that draws a named mascot pose and
  falls back to the available art, ready for the extra pose files.
- The sidebar highlights the active section and uses the display face for
  the product name; the header is now sticky with a subtle blur.

### Changed

- Empty-state copy: «Tu estantería está vacía» / "Your shelf is empty", and
  the library carries a lede explaining what each character keeps.

### Fixed

- The update notice's «See updates» action renders an anchor again without
  breaking button semantics (`nativeButton={false}`), removing a Base UI
  console error.

## [1.37.1] - 2026-10-09

### Changed

- **All code comments are now written in English** across the monorepo
  (backend, frontend, shared and ui): Spanish JSDoc and inline comments were
  translated, and comments that only restated the code were removed. The
  convention is recorded in `AGENTS.md`: English names and comments, comments
  used sparingly to explain _why_, no JSX narration comments and configuration
  files preferred as their home.

## [1.37.0] - 2026-10-09

### Added

- **New visual identity «Ink & Violet»** — first slice of the redesign (S59):
  cool paper light mode and ink-night dark mode built around the mascot's
  violet. **Sakura** and **Midnight** join the theme picker — five worlds in
  total, each with complete light and dark variants — and the palette,
  radii, selection, caret and scrollbars are rebuilt from the new tokens.
  Character dialogue colours are defined per world (`--dialogue-char` /
  `--dialogue-user`) for the upcoming chat work.
- **New typography**: Dela Gothic One for the wordmark, Zen Maru Gothic for
  headings and Zen Kaku Gothic New for body text, self-hosted with Fontsource
  (latin subsets); Geist stays as fallback.
- **Redesigned welcome screen**: a title-spread cover with the mascot and a
  world picker with live colour swatches, plus a one-shot golden sparkle when
  starting.

### Changed

- **Welcome copy and theme labels**: the default theme is now «Ink & Violet» /
  «Tinta y violeta», and the first-run button reads «Start writing» /
  «Empezar a escribir»; the screen carries the product tagline and a
  local-first note. Existing theme ids are preserved, so stored preferences
  keep working.

## [1.36.2] - 2026-10-08

### Changed

- **Rewritten, bilingual README**: `README.md` (English) with a language switcher to the new [README.es.md](README.es.md), covering what the app is, its features, the end-user install (portable packages for Windows, Linux and macOS), development setup, phone access, updates and documentation links.
- Fixed stale details in `CONTRIBUTING.md` (backend port and pnpm version).

## [1.36.1] - 2026-10-08

### Fixed

- The **Phone dialog** no longer grows past the viewport on short screens: the whole dialog scrolls (85% of the visible height) so the QR, the hints and the _Link settings_ section stay reachable on a phone or in a small window.

## [1.36.0] - 2026-10-08

### Added

- **Link settings for phone access** (Tailscale and home network), in a collapsible _Link settings_ section of the Phone dialog and persisted per mode:
  - _Turn on when the app starts_ — the link comes up by itself when you open the app.
  - _Turn off when the app closes_ (Tailscale only) — `tailscale serve` would otherwise keep serving after the app is gone.
  - _Turn off after inactivity_ — cuts the link after 15/30/60/120 minutes without requests coming from the phone (using the app on the PC does not count); enabling the link restarts the countdown.

### Changed

- Restarting the app keeps the link on: only a real close (Ctrl+C, closing the console) triggers the shutdown rule, and the idle timeout can be adjusted at any time, even while the link is active.
- Auto-enable on start runs in the packaged app only (a dev server restarts constantly and would keep turning the link back on).

## [1.35.1] - 2026-10-08

### Fixed

- **Restarting no longer opens a new browser tab.** The running app carries the launcher's "open the browser" order (`RM_OPEN_BROWSER`) in its environment, and the restart passed it on to the new process. Now `RM_NO_BROWSER` wins over it (the server ignores a stale `RM_OPEN_BROWSER`), and the restart drops the inherited variable before relaunching. The tab that asked for the restart keeps reloading itself, as before.

## [1.35.0] - 2026-10-08

### Added

- The app can be **installed as a PWA**: web app manifest, opaque install icons (192/512 plus a maskable one) and the meta tags iOS needs. Installed, it opens in its own window with its own icon and name.
  - Installable from `localhost` (desktop) and over HTTPS (Tailscale). Plain LAN IPs are not a secure context, so the install option will not show up there — that is expected.
  - No service worker on purpose: there is no offline mode (the app needs the server, and a stale cache must never serve an old shell after an update).

## [1.34.0] - 2026-10-08

### Added

- The app now has a **face**: the mascot is the favicon (16/32/48 plus Apple touch icon), the sidebar mark and the welcome illustration. Every image is generated from the original art with `pnpm brand:generate` (~38 KB for the whole set).

### Changed

- The sidebar logo is a 24px head crop and the welcome screen shows the full mascot; the old generic SVG mark and the Astro favicon are gone.
- The release smoke test now checks that the packaged app serves the brand images.

## [1.33.0] - 2026-10-08

### Added

- **Linux and macOS packages**: every release now publishes five portable packages (`win-x64`, `linux-x64`, `linux-arm64`, `mac-arm64`, `mac-x64`), each with its bundled Node runtime and its launcher (`start.sh` on unix, `start.cmd` on Windows). Linux/macOS ship as `.tar.gz` (preserves the executable bit); Windows keeps `.zip`.
- The release CI builds and **smoke-tests each package on its own OS** (Windows, Ubuntu, Ubuntu ARM, macOS Apple Silicon and macOS Intel) before publishing.

### Changed

- `pnpm package:win` is now `pnpm package:app` (`scripts/package.mjs`): it packages the platform it runs on.
- The updater picks the asset for the current OS/architecture (`-linux-arm64.tar.gz`, `-mac-arm64.tar.gz`, …), refreshes the launcher of its platform and restarts through it (`sh start.sh` on unix).

## [1.32.2] - 2026-10-07

### Changed

- Provider state is now **shared** (`lib/stores/provider.store.ts`): the chat's model selector and the providers screen use the same store, so they stay in sync and no longer duplicate the instance management logic. The provider UI moved to `components/shared/provider/`, the image inputs/cropper to `components/shared/images/`, and the memory/summary panels now live with the conversation feature (only the chat uses them).
- `pnpm check:arch` gained a **seventh** check: no imports between feature folders under `components/` (shared UI goes to `components/shared/**`, shared logic to `lib/`).

## [1.32.1] - 2026-10-07

### Added

- `pnpm check:arch` now runs **six** checks: generic hooks in `lib/hooks/` must be feature-agnostic, and no frontend module may be orphaned (not imported by any non-test file). Unused imports were already covered by ESLint.

### Changed

- Hook conventions are explicit and enforced: generic hooks live in `lib/hooks/` (no imports from stores/API/components/pages) and feature hooks live next to their components (`components/<feature>/use-<kebab>.ts`). `use-chat-streaming` moved to `components/conversation/`, and `use-mobile.ts` now exports `useMobile` (was `useIsMobile`) to match its file name.

## [1.32.0] - 2026-10-07

### Added

- The updates panel now offers **Restart now** once an update is installed: the app relaunches itself (the packaged launcher starts the new version) and the tab reconnects on its own. Only available in the packaged app.

### Changed

- The updater **retries transient network failures** (3 attempts with backoff) when reading the release and downloading the package, and reports the underlying cause (for example `getaddrinfo ENOTFOUND ...`) instead of a bare `fetch failed`. The job shows the retry attempt while it waits.
- The server retries binding its port for a few seconds, so restarting does not clash with the previous process.

## [1.31.5] - 2026-10-07

### Fixed

- The packaged launcher no longer shows _"Windows cannot find the file ..."_ when opening the browser: Node escaped the inner quotes when spawning `cmd.exe`, and `cmd` does not understand that escaping, so `start` got a broken argument. The command is now passed verbatim (`windowsVerbatimArguments`).

## [1.31.4] - 2026-10-07

### Changed

- The packaged launcher no longer opens the browser before the app is ready: it passes `RM_OPEN_BROWSER` to the server, which opens it **once it is listening**. The "can't reach this site" flash is gone. `RM_NO_BROWSER` still disables it.
- The `README.txt` shipped in the package is now **bilingual** (English first, then Spanish, with a header noting it) and uses proper Spanish accents (UTF-8 with BOM).

## [1.31.3] - 2026-10-07

### Fixed

- `pnpm package:win` no longer fails when `npm_execpath` points to a pnpm that cannot be spawned directly (as on GitHub Actions runners); it falls back to the `pnpm` on `PATH`. Together with the `bsdtar` fix (1.31.2) this makes the release pipeline run end to end.

> **First published release.** It includes the automated-release workflow (1.31.1) and the CI packaging fixes (1.31.2 + 1.31.3).

## [1.31.2] - 2026-10-07

### Fixed

- `pnpm package:win` and the package smoke test now use Windows' bundled **bsdtar** (`System32\tar.exe`) explicitly. When a GNU `tar` (for example Git's) came first in `PATH` — as on GitHub Actions runners — packaging failed because GNU tar reads `C:\...` paths as a remote host (`Cannot connect to C: resolve failed`). This was the first CI run's failure.

## [1.31.1] - 2026-10-07

### Added

- Releases are now **published automatically**: a push to `master` that bumps the version in `package.json` builds and publishes the release for that version, as long as it does not exist yet (pushes that do not change the version are ignored). Pushing a `v*` tag still works, and a manual run (`workflow_dispatch`) is a dry run unless the `publish` input is enabled.

## [1.31.0] - 2026-10-07

### Added

- The packaged app now **updates itself from published releases**: it reads the latest GitHub Release, shows its notes, downloads the Windows x64 package with progress, installs it into `versions/<version>` and switches the `current` pointer. The previous version stays on disk for rollback and the app asks to restart. It is enabled automatically when the app runs from the portable package (`RM_PACKAGED_ROOT`); developers keep the git-based adapter.
- `version.json` in the package now records the GitHub `repository` the updater follows.

### Changed

- The updates panel shows the release notes and the download progress, and explains the new "no package for this platform" state.
- The portable `README.txt` documents the built-in updater.

## [1.30.0] - 2026-10-07

### Added

- A GitHub Actions **release workflow** publishes the portable Windows x64 package on version tags (`v*`): it verifies the tag matches `package.json`, runs the quality gates and tests, packages, smoke-tests the artifact and creates the release with the CHANGELOG notes. A manual run (`workflow_dispatch`) builds and validates without publishing.
- Reusable scripts: `scripts/smoke-package.mjs` (validates the packaged artifact with the bundled runtime and a stripped `PATH`) and `scripts/release-notes.mjs` (extracts the CHANGELOG section for the release notes).

## [1.29.0] - 2026-10-07

### Added

- `pnpm package:win` builds a **portable Windows x64 package** (zip) with a bundled Node runtime: the app runs as a single process, requires no Node/pnpm on the user's machine and keeps its data (`data/`, `backups/`) inside the folder.

### Fixed

- The production server now actually runs: the backend is bundled with esbuild (native modules stay external), migrations are shipped and configurable with `MIGRATIONS_DIR`, and the stale `tsconfig.build.json` and `start` script were removed.

## [1.28.0] - 2026-10-07

### Added

- Production builds can now run as a **single process**: the Astro app is built in `middleware` mode and mounted inside Express, so one port serves the UI and the API (set `WEB_HANDLER_PATH`; the static build is served by the host, with `WEB_CLIENT_DIR` derived automatically). Development is unchanged.
- The server-side API base can be set at runtime with `PUBLIC_API_URL`, so the single process can listen on any port.

## [1.27.0] - 2026-10-07

### Added

- New **Updates** screen (System → Updates) with a **sidebar badge** and a **one-time notice** on the characters screen when the tracked branch has new commits. It shows the current and latest versions plus the new commits.
- Applying an update runs `git pull --ff-only` and `pnpm install` in the background with per-step progress (backup → pull → install), blocks a dirty working tree and asks to restart the app afterwards.
- **Backups**: an automatic one before updating (SQLite online backup + copy of the data folder) and a manual "create a backup now" action.

## [1.26.0] - 2026-10-06

### Added

- The Phone dialog now has a **Home network** tab (next to Tailscale) for connecting the phone on the same Wi-Fi: a toggle, its own QR/link, an address selector when the PC has several network interfaces, a copy button that also works over plain HTTP, and notes about trusted networks and the Windows firewall. It is off by default and is served by a small backend proxy (`LAN_PORT`, default 4322) that forwards to the local app, so the frontend itself stays bound to localhost.
- The header status dot lights up when either mode (Tailscale or Home network) is active.

## [1.25.4] - 2026-10-06

### Fixed

- The tunnel status dot no longer causes a React hydration mismatch: the cached status is loaded after mount instead of during the first render (which did not match the server-rendered HTML).
- Provider instance rows keep their edit/delete actions inside the card when the "Selected" badge is shown on narrow screens: the badge now wraps and the content can shrink.
- The chat now fills the available height on every screen: it uses `dvh` with the exact header and padding offsets, so there is no blank strip below and the message list keeps its internal scrolling.

## [1.25.3] - 2026-10-06

### Fixed

- Running `pnpm build` while `pnpm dev` is up no longer breaks the running dev server: the dev and build dependency-optimizer caches are now separate (`node_modules/.vite-dev` and `node_modules/.vite-build`). Previously the build clobbered the dev server's optimized deps, so pages loaded without hydration (504 "Outdated Optimize Dep") until the dev server was restarted.

## [1.25.2] - 2026-10-06

### Fixed

- The phone dialog no longer overflows horizontally: the URL row could force the grid column wider than the dialog and the content bled past the right padding. The content wrapper is now `min-w-0`, so the URL truncates properly and every edge keeps its 16 px padding.
- The Astro dev server now allows the Tailscale hostname (`server.allowedHosts: [".ts.net"]`), so opening the app from the phone through `tailscale serve` no longer fails with "Blocked request. This host is not allowed."

## [1.25.1] - 2026-10-06

### Fixed

- Enabling the phone connection now detects when Tailscale Serve is not enabled on the tailnet and shows the one-time activation link right in the dialog (new `TUNNEL_SERVE_NOT_ENABLED` error) instead of a generic 502 after a 15-second wait. The `serve` command timeout is shorter (10 s) and command output is kept on failures to build actionable errors.

## [1.25.0] - 2026-10-06

### Added

- New **Phone** menu to share the app with your devices through a private Tailscale network (Tailscale Serve) and open it on your phone: a connection toggle, a QR code with the private URL, a copy-link button and a first-run guide (Tailscale missing or signed out). Nothing is exposed to the internet and the user never runs commands; the backend drives the Tailscale CLI (`TUNNEL_TARGET_URL` decides what is shared, `TAILSCALE_BIN` overrides the binary path).
- Tunnel endpoints (`GET /api/tunnel`, `POST /api/tunnel/enable|disable`) with typed domain errors translated in the UI.
- Base UI `switch` primitive in `@workspace/ui` and `react-qr-code` for the QR.

### Deferred

- Auto-enable on start, auto-disable on close, inactivity auto-off and the PWA manifest.

## [1.24.0] - 2026-10-06

### Added

- The frontend now serves `/api/*` itself and proxies it to the backend through an Astro middleware, so the browser only talks to a single origin. This is the prerequisite for remote access (a single tunnel of the frontend port exposes the whole app) and also enables LAN access when the server binds beyond localhost. JSON, multipart uploads and SSE streaming are forwarded without buffering; the backend target can be overridden with the server-only `API_PROXY_TARGET` variable.
- Asset URLs (`img src`) are now relative, so images load through the same origin.

### Changed

- Browser API calls use same-origin `/api` paths; SSR keeps calling the backend directly. `PUBLIC_API_URL` still overrides both.

## [1.23.0] - 2026-10-06

### Added

- New `conversations.images` export section ("Conversation images", enabled by default): conversation-scoped images (custom profile image and chat background) travel once per unique asset in a top-level `conversationImages` map, while conversations reference them by id. Fit and overlay travel too.
- On import, each unique image is recreated once with the right variant set (union when used as both profile and background) and every branch referencing it is remapped to the same new asset.

### Fixed

- Custom profile images are now exported with their binary (previously only the id travelled, leaving broken references on import). References whose binary is missing are cleared to `null` instead of pointing to a non-existent asset.

## [1.22.0] - 2026-10-06

### Added

- Optional per-conversation chat background (PM.3 + PM.5, phase A): set from Customization with upload + cropper (16:9), **Cover/Contain** fit, a 0–100 overlay slider with live preview and a "Remove background" action. There is no default background, and branches inherit the background, fit and overlay.
- New `large` (1920 px) asset variant and per-usage variant sets: profile images generate `thumbnail/small/medium`, backgrounds generate `small/medium/large`. The chat renders the background behind the messages with responsive `srcset`/`sizes` and never requests the original on phones.
- `POST /api/conversations/:id/customization/background` endpoint. The backfill and its `--report` mode now understand background usage and report background bytes/savings.

### Fixed

- Conversation images are only deleted when no other conversation references them, so replacing or removing an image no longer breaks branches that share it.
- Streaming requests (`send`, `regenerate`, `continue`) now send `Accept-Language`, so the LLM prompt follows the UI language there too.

## [1.21.0] - 2026-10-06

### Added

- "Apply settings…" action in the character context menu: an exported settings template (`standaloneSettings`) can now be applied to all conversations of a character. It reuses the existing settings validation/clamping, keeps the destination provider and model with a warning when the template's instance does not exist in this installation, and reports translated warnings.
- `POST /api/characters/:id/settings-imports` endpoint and a pure `parseSettingsTemplate` parser with localized errors.

## [1.20.1] - 2026-10-06

### Changed

- The profile image upload limit and the allowed MIME list now come from a single shared source (`@workspace/shared/lib/image`). The backend `.env` (`MAX_PROFILE_IMAGE_BYTES`) still overrides the runtime limit; the frontend pre-check and its helper text are derived from the shared default.

## [1.20.0] - 2026-10-06

### Added

- `--report` mode for the asset variants command (`pnpm --filter @workspace/backend assets:backfill-variants -- --report`): read-only per-asset byte sizes for the original and each variant, plus what a character card and a chat avatar would download today and the aggregate savings percentages.

### Changed

- Profile image upload limit raised from 3 MB to 15 MB, both in the frontend validation and in the backend `MAX_PROFILE_IMAGE_BYTES` default. The decoded-pixel guard (40 MP) still protects processing.

## [1.19.0] - 2026-10-05

### Added

- Local WebP profile-image variants (`thumbnail` 128 px, `small` 384 px, `medium` 768 px) generated with Sharp for character profile uploads, chat custom-image uploads and imported characters. Original files remain unchanged and remain the source for editing/export.
- `GET /api/characters/:id/assets/:assetId?variant=...` serves an optimized variant with immutable browser caching; the existing URL still serves the original. Character cards use responsive `srcset`/`sizes`; chat avatars and edit previews use thumbnails.
- Idempotent asset backfill command: `pnpm --filter @workspace/backend assets:backfill-variants` (`--dry-run` reports planned variant count and bytes).
- Image decoded-pixel guard (`MAX_PROFILE_IMAGE_PIXELS`, default 40 MP) in addition to the existing upload byte limit. GIFs preserve animation and are served without static variants.

### Changed

- Character asset metadata records original image dimensions for accurate responsive source descriptors.

## [1.18.0] - 2026-08-12

### Added

- Welcome screen (PM.13): on the first launch the app asks for language, theme and color mode before entering. It is decided server-side from an `rm_onboarded` cookie (no flash of the app) and remembers the choice.
- Top menubar (PM.14): the header now has **Theme** (themes + mode) and **Language** (English/Spanish) menus, built on a new Base UI `menubar` component in `@workspace/ui`. The old icon switchers were removed.
- `setLocale` accepts `{ reload: false }` so the welcome screen can switch language instantly without reloading.

### Changed

- Language and theme selection moved from icon buttons to the top menubar.

## [1.17.1] - 2026-08-12

### Fixed

- Hardcoded accessibility labels now follow the UI language: the persona selector in the chat settings and the inference parameter sliders no longer announce Spanish/English fixed labels regardless of the selected language.

## [1.17.0] - 2026-08-12

### Added

- The LLM system prompt now follows the UI language: the frontend sends `Accept-Language` with every API request and the backend builds the prompt from translated `prompt.*` templates (English and Spanish), so the context preview is readable in the user's language.
- i18n of the character area (PM.11, phase 3): list, cards, context menu, form, export/import dialogs and image tools are translated into English and Spanish.
- i18n of memory (list, proposals, mode and auto-degradation), summaries and providers (manager, cards, instances, instance dialog, model combobox), plus translated page titles.
- New `characters`, `memory`, `summaries`, `providers`, `pages` and `prompt` namespaces in the shared dictionaries; `common` gains `saveChanges`, `error` and `untitled`.

### Changed

- Dates in summaries follow the UI locale instead of a hardcoded `es-ES`.
- `parseCharacterExport` reports its errors in the UI language.

## [1.16.0] - 2026-08-12

### Added

- i18n of the chat and conversation area (PM.11, phase 2): message bubbles and their context menu, the message input, confirmation dialogs, the context preview, the chat settings panel (History / Model / Customization / Persona), the model selector, the inference and summary cards and the customization tab are translated into English and Spanish.
- New `chat` and `settings` namespaces in the shared dictionaries (with `one`/`other` plurals for messages, characters, memories and summaries).
- The chat island receives the locale as a prop (Astro islands are independent React trees) and the conversation page resolves it from the `language` cookie.

### Fixed

- Stale tests: the character card menu label ("Conversación más reciente") and the theme registry test (`labelKey`).

## [1.15.0] - 2026-08-12

### Added

- i18n infrastructure (PM.11, phase 1): typed dictionaries in `@workspace/shared/i18n` (English as the base locale and source of truth for keys, Spanish typed against it), a pure `translate()` with `{param}` interpolation and `one`/`other` plurals, and an `I18nProvider` + `useTranslation` with `t`/`tRaw`.
- Language switcher in the app header, next to the theme picker. The language is stored in `localStorage` and in a `language` cookie so the server renders `<html lang>` and the right locale (the previously prerendered pages now render on demand). Because Astro islands are independent React trees, the translated islands receive `locale` as a prop and switching the language reloads the page.
- Pilot migration: the app shell/sidebar, the character list (toolbar, search, sort, empty states, toasts) and the "Personajes jugados" screen are translated.
- Backend error messages are now translated by `error.code` (new `errors.*` namespace) with a fallback to the raw backend message.
- Tests: dictionary key parity, `translate` (interpolation, plurals, fallback), the provider (persistence, cookie, `lang`) and the error helper.

### Changed

- The theme and mode labels are i18n keys instead of hardcoded strings.
- The default language is English; Spanish is available from the new switcher.

## [1.14.1] - 2026-08-12

### Fixed

- The player character selected in a conversation was never saved: the `PATCH /api/conversations/:id/settings` validation schema did not accept `playerCharacterId`, so the field was silently dropped and the AI never received the persona. The schema now accepts it (set/clear); verified end-to-end (the conversation stores it and the prompt context includes the `## Personaje del usuario` section).
- Chat bubbles collapsed line breaks, rendering multi-paragraph messages as a single line. `BubbleContent` now uses `whitespace-pre-wrap`, so newlines are preserved.

### Changed

- The "Personajes jugados" screen moved from `/settings/player-characters` to `/player-characters`, and its sidebar entry now lives under "Personajes" instead of "Sistema" (it is not a system setting).

## [1.14.0] - 2026-08-12

### Added

- User-played characters (PM.15): a new "Personajes jugados" settings screen (next to Proveedores) to create, edit and delete personas — a name and a description, with no versioning — and a new "Persona" option in the conversation settings to pick one per chat (or "Ninguna").
- The selected persona is included in the system prompt as a `## Personaje del usuario` section, so the AI knows who you are playing and addresses you accordingly. Branches inherit the origin's persona.
- `GET/POST/PUT/DELETE /api/player-characters` endpoints, the `PlayerCharacter` entity and repository, and Drizzle migration `0011_youthful_post.sql` (`player_characters` table plus `conversations.player_character_id`, a foreign key with `ON DELETE SET NULL` so deleting a persona never breaks a conversation).
- `ConversationSettingsUpdate.playerCharacterId` (set/clear, validated) and `ConversationDetail.playerCharacterId`.
- Tests: player character CRUD, prompt inclusion, the settings screen and the conversation selector.

## [1.13.2] - 2026-08-12

### Fixed

- Low-contrast text inside the user's own chat bubbles: italic action segments (`*…*`) and out-of-character segments (`//…//`) used `muted-foreground` and emerald colors meant for muted surfaces, which became unreadable on the `primary` bubble background in dark mode (and in the Bosque/Océano themes). Inside user bubbles they now inherit the bubble's own text color — actions keep the italics, OOC keeps the monospace — while assistant bubbles keep the previous subdued styling. Regression tests added for both roles.

## [1.13.1] - 2026-08-12

### Fixed

- `pnpm build` failed with `[NoAdapterInstalled]`: the dynamic routes (`characters/[id]`, `conversations/[id]`) render on demand but Astro had no adapter configured. Added `@astrojs/node` in `standalone` mode, so the build now emits a runnable Node server (`dist/server/entry.mjs`) alongside the prerendered pages in `dist/client/`. Verified by building and serving `/` from the built server (HTTP 200).

### Added

- `PRODUCT.md` at the repo root: the confirmed product record (users, purpose, positioning, operating context, capabilities, constraints and principles) for future design and product work.

## [1.13.0] - 2026-08-12

### Added

- Predefined color themes (PM.12): "Predeterminado", "Bosque" (green) and "Océano" (blue), each with composed light and dark variants defined as semantic token blocks under `[data-theme="…"]` / `[data-theme="…"].dark`. Switching a theme remaps the existing roles, so every Tailwind utility keeps working unchanged.
- Light / dark / system mode: the `.dark` class is now actually applied, follows the OS preference in "system" mode, persists in `localStorage`, and is applied before paint by an inline anti-flash script in `base.astro`.
- Theme switcher in the app header (palette icon) with "Tema" and "Modo" groups.
- Browser surfaces themed from the palette: `color-scheme`, `::selection` and `caret-color`.
- Tests for the theme registry and the theme provider (apply, persist, system preference, stored values, invalid values).

### Changed

- `sonner`'s `Toaster` receives the resolved theme as a prop instead of reading `next-themes` (which was never wired).

### Removed

- The unused `next-themes` dependency from `@workspace/ui`.

## [1.12.0] - 2026-08-12

### Added

- Swipe-to-regenerate (PM.16 follow-up): swiping an assistant bubble in the advance direction (left) when there is no newer alternative left now regenerates the message, as a shortcut to the context menu's "Regenerar". It only applies to the last assistant message and reuses the existing regenerate flow.

## [1.11.0] - 2026-08-12

### Added

- Swipe navigation for assistant message bubbles (PM.16): on touch devices, swiping a bubble left/right cycles its regeneration history (next/previous alternative), mirroring the `‹`/`›` footer controls. The gesture respects vertical scrolling (`touch-action: pan-y` + axis lock), only activates for touch pointers, and gives drag feedback before snapping back.
- New `useSwipeNavigation` hook (Pointer Events) with directional locking (no feedback/action when there is no alternative in that direction).
- Tests for the hook (8 cases) and for the message bubble wiring.

### Removed

- `chat-view.tsx` and `message-list.tsx`, which were dead code (the conversation page uses `Chat`; nothing imported them).

## [1.10.1] - 2026-08-12

### Fixed

- Character list header broke on small phone screens (≤320px): the title wrapped onto two lines and the "Importar personaje" / "Crear personaje" buttons were squeezed against it. The header now stacks vertically on mobile (title first, full-width buttons below) and returns to the single-row layout from `sm` upwards.

## [1.10.0] - 2026-08-12

### Added

- Character list toolbar (PM.18): a search bar (name and subtitle, case- and accent-insensitive, with result count and a "no matches" state) and a sort `Select` with four options — recency (newest/oldest) and last activity (newest/oldest, falling back to creation date when a character has no conversations). The default keeps the S18 recency order.
- The character cards are now laid out in a responsive CSS-columns masonry grid, so cards of different heights fit without gaps.
- New pure helper `lib/sort-characters.ts` (`sortCharacters` + `CharacterSortKey`) and tests for the search, the sort options and the no-results state.

### Changed

- `use-character-list` no longer sorts internally; sorting is applied by the list through the new helper and the toolbar state.

## [1.9.0] - 2026-08-12

### Added

- Character import (PM.8): a JSON exported through the S17 export manager can be imported in two ways — dropping it anywhere over the character list (an overlay invites you to drop the file) or via a new "Importar personaje" button next to "Crear personaje", which opens a dialog with a drop area and a file picker.
- New `POST /api/characters/imports` endpoint and `ImportCharacterUseCase`, which rebuilds the full round-trip: character + versions (with cards) + profile image (base64, re-created as a fresh asset) + conversations with messages, dynamic memories and summaries (all ids regenerated, `versionId`/message references remapped). It validates `kind`/`schemaVersion` and requires the character definition to be present.
- The character list is now sorted by recency (`max(createdAt, lastActivityAt)`, newest first), so the most recently created or most recently active character appears first and a freshly imported character lands at the top.
- Tests for `ImportCharacterUseCase`, for the JSON parser, the import dialog, the drag & drop overlay and the list sorting.

### Changed

- The JSON body parser limit is raised to 25 MB **only** for `POST /api/characters/imports` (global limit stays at 1 MB) so exports carrying a base64 image or long conversations can be imported.

## [1.8.0] - 2026-08-12

### Added

- Character export manager (PM.10 + PM.9): a new "Exportar…" action in the character card context menu opens a dialog with a hierarchical checkbox tree to pick what to export — definition (current version, cards included), profile image, version history, conversations and branches (with messages, dynamic memories, summaries and conversation settings), or a standalone settings template meant to be applied to another character. The backend assembles the selection and the frontend downloads it as a versioned JSON file (`schemaVersion: 1`, `kind: "character-export"`).
- New `POST /api/characters/:id/exports` endpoint and `ExportCharacterUseCase`, with backend-side hierarchy validation: a child section (e.g. `conversations.memories`) requires its parent (`conversations`), so a future import module can validate the file the same way.
- New `Checkbox` primitive in `@workspace/ui` (Base UI `Checkbox`).
- Tests for `ExportCharacterUseCase` (section combinations, hierarchy, base64 toggle, standalone fallback) and for the export dialog (tree defaults, strict hierarchy, select/deselect all, download).

## [1.7.1] - 2026-08-12

### Changed

- Character card layout tightened: cards use the `size="sm"` variant, the dark overlay over the cover image was removed for a cleaner look, and the footer spacing was reduced.

## [1.7.0] - 2026-08-12

### Added

- Story branches (PM.7): a new "Crear rama" action (Split icon) in the message context menu lets you start a new conversation from any message except the first one. The branch copies the messages up to and including the selected one (keeping only the displayed content, without regeneration history), copies the dynamic memories and the summaries whose range falls inside the branch (summary message references are remapped), inherits the origin's local settings (model, provider, instance, inference parameters, memory settings, custom profile image), and opens as a new untitled conversation.
- New `POST /api/conversations/:id/branches` endpoint and `BranchConversationUseCase`, which rejects branching from the first message.
- Tests for `BranchConversationUseCase` (message/memory/summary copy semantics, settings inheritance, summary range filtering, error cases).

## [1.6.1] - 2026-08-12

### Fixed

- Creating a character no longer starts at version 2. The create flow deferred the profile-image upload to a second `PUT /api/characters/:id` call, which went through `UpdateCharacterUseCase` and created a new version, so every character created with an image ended up at v2. New `PATCH /api/characters/:id/profile-image` (and `UpdateCharacterProfileImageUseCase`) attaches the image to the current version in place, without creating a new version; the frontend uses it during creation.

## [1.6.0] - 2026-08-12

### Added

- Unified character screen (PM.6): characters and their conversations are now grouped in a single card grid. Each card shows a large profile image, the character name, subtitle, current version, creation date, and last activity date.
- Clicking a card image opens the most recent conversation for that character; if there is none, a conversation is created with the current version and the chat is opened.
- Right-clicking a card opens a `ContextMenu` with: "Ir a la más reciente", a "Conversaciones" submenu (sorted by most recent), a "Nueva conversación" submenu where you pick a version (lazy-loaded), "Editar personaje", and "Eliminar personaje" (with confirmation dialog).
- Tests for the new card (rendering, image click, context menu actions, delete dialog) and for the list orchestrator (rendering, navigation, conversation creation).

### Removed

- The `/conversations` page and its sidebar entry are gone; conversations are reached from the character card. `pages/conversations/index.astro`, `conversation-list.tsx`, and `conversation-card.tsx` were deleted.
- The archive conversation feature (front + back): no UI, no `archive`/`unarchive` endpoints, no DB column. `Conversation.status` was removed from the domain entity, shared DTOs, and the `conversations` table (migration `0010_reflective_lord_hawal.sql`). Use cases that previously blocked operations on archived conversations no longer guard on status, and `ArchiveConversationUseCase` (plus its tests) was deleted.
- `ConversationArchivedError` and `ConversationAlreadyActiveError` from the backend error set.

### Changed

- `GET /api/conversations` no longer accepts a `status` query parameter (it returns all conversations).
- The `ConversationStatus` type was removed from `@workspace/shared`; `ConversationSummary` and `ConversationDetail` no longer expose `status`.

## [1.5.0] - 2026-08-06

### Changed

- Chat settings panel rebuilt for small screens: the right-side Sheet with three tabs is replaced by a `DropdownMenu` trigger whose items (Historia, Modelo, Personalización) each open a dedicated responsive `Dialog`. Content is unchanged; only the container changed.
- The "Restablecer valores" / "Aplicar cambios" footer now lives inside the Historia and Modelo dialogs; both are scoped to their own fields (Historia persists `summaryFrequency` / `recentMessageCount`, Modelo persists the inference parameters). Personalización keeps its own save flow.
- The "last opened tab" (`settings-tab`) is no longer persisted.

### Added

- New `DropdownMenu` primitive in `@workspace/ui` (Base UI `Menu`).
- The Historia accordion now remembers only the open items (`settings-accordion`); it defaults to all closed.

## [1.4.0] - 2026-08-06

### Added

- Per-conversation profile image override (PM.4): a new "Personalización" tab in the chat settings panel lets you replace the profile picture for a single conversation without creating a new character version.
- New `POST /api/conversations/:id/customization/profile-image` endpoint (multipart upload, reuses the filesystem asset storage and the 3 MB limit).
- `PATCH /api/conversations/:id/settings` now accepts `customProfileImageAssetId` (set/clear), validating that the referenced asset exists.
- Replacing or clearing the override garbage-collects the previous asset file and row; if the character is deleted (cascade), the effective image falls back to `null` without breaking the UI.
- Drizzle migration `0009_silly_the_hunter.sql` adds `custom_profile_image_asset_id` to `conversations`.
- Tests for the upload use case, the effective-image helper, and the Personalización tab.

### Changed

- DTO field renamed `characterProfileImageAssetId` → `profileImageAssetId` on `ConversationSummary` and `ConversationDetail`; frontend consumers updated accordingly.
- Chat settings now show three tabs: Historia / Modelo / Personalización.

## [1.3.2] - 2026-08-05

### Added

- Square image cropper (PM.2): selecting or dropping an image in the character form now opens a crop dialog. Users can pan and zoom to frame a square profile photo before it is uploaded.
- New `ImageCropperDialog` component (`react-easy-crop` based) with configurable aspect ratio (default `1` = square).
- Canvas-based crop utilities (`getCroppedImg`, `fileToDataUrl`, `blobToFile`) that produce a PNG `File` for the existing upload flow.

### Changed

- The dropzone no longer uploads the raw file directly; it routes the file through the crop dialog first. The rest of the upload flow (immediate upload on edit, deferred upload on create) is unchanged.

## [1.3.1] - 2026-08-05

### Added

- Drag & drop profile image dropzone in the character form (also supports click-to-select). Always visible in the "General" tab for both create and edit.
- New-character flow: the selected file is held in state and uploaded after the character is created, then the character is updated with the new asset id.
- The dropzone is structured so a cropper step (PM.2) can be added later.

### Removed

- The legacy `profileImage: string` (URL/data-URI) field is gone from all DTOs, the `CharacterVersion` entity, the character and conversation surfaces, and the database. `profileImageAssetId` is now the only image reference (offline-first: no external links).
- Dropped `profile_image` column from `character_versions` (migration `0008_superb_spencer_smythe.sql`).
- Removed the URL text input from the character form.

## [1.3.0] - 2026-08-04

### Added

- Profile image upload and storage: users can now upload PNG/JPEG/WEBP/GIF images (up to 3 MB) as profile photos. Files are stored on disk under `./data/characters/<characterId>/` with metadata in a new `character_assets` table.
- New `POST /api/characters/:id/assets` endpoint for multipart file upload (busboy-based).
- New `GET /api/characters/:id/assets/:assetId` endpoint for serving stored images.
- `profileImageAssetId` field on `CharacterVersionDTO`, `CreateCharacterInput`, and `UpdateCharacterInput` — backward compatible (existing URL-based `profileImage` still works).
- Profile image picker in the character form: file input with preview, upload button, and clear button (only shown when editing an existing character).
- Character card, chat header, conversation card, and chat-view surfaces now render the uploaded asset URL when `profileImageAssetId` is present, falling back to the `profileImage` URL.
- Drizzle migration `0007_sour_silverclaw.sql` adds `character_assets` table and `profile_image_asset_id` column to `character_versions`.
- New environment variables: `DATA_DIR` (default `./data`) and `MAX_PROFILE_IMAGE_BYTES` (default 3 MB).
- Backend tests for image validation, filesystem storage, upload/get use cases, and multipart parsing.

## [1.2.0] - 2026-08-04

### Added

- Memory list shows the **effective (decayed) importance** in a color-coded badge: still in the prompt (outline), excluded from the prompt (secondary), or deletion candidate (destructive). Hover shows the stored importance and turns elapsed since the last update.
- Memory list **auto-refreshes after each new message**, so silent-mode sweeps are visible without reopening the panel.
- Shared memory-decay helpers (`@workspace/shared/lib/memory-decay`) used by both backend and frontend, keeping the decay math in a single place.
- Automated tests for the decay flow: policy math, prompt filtering, silent/manual/off sweep integration, and frontend store/display logic.

### Changed

- Decay turns now count only **user messages**; assistant replies no longer wear memories down twice as fast.
- Decay settings inputs in the settings panel stack vertically instead of squeezing into three columns (previously released as a fix).

## [1.1.0] - 2026-07-31

### Added

- S10 — Memory decay (auto-degradation of dynamic memories): memories lose -1 importance every N turns without being updated (configurable per conversation, default 10 turns). Memories whose effective importance falls at or below the threshold (default 3) are excluded from the prompt and become candidates for deletion.
- Per-conversation decay settings: silent/manual/off mode, importance threshold (1-10), turns before deleting below-threshold memories (default 30), and turns per -1 importance.
- Silent mode: automatic sweep after each message. Manual mode: "Run cleanup now" button that deletes all candidates, plus individual memory deletion. Off mode: no deletion, prompt filtering stays active.
- Endpoint `POST /api/conversations/:id/memories/decay` (manual sweep).
- Memory list refreshes automatically after a sweep and shows the last cleanup timestamp and count.

## [1.0.0] - 2026-07-31

### Added

- S1 — Configure default provider (AI provider registry and initial setup).
- S2 — Character management + app shell (character CRUD, navigation, and layout).
- S3 — Send and receive messages (SSE streaming, generation state).
- S4 — Character editing and conversation loading.
- S5 — Regenerate, edit, rewind, delete, continue, and response alternative cycling.
- S6 — Dynamic memory with Auto/Manual modes.
- S7 — Summaries (synopsis) of long conversations.
- S8 — Context (prompt) inspection and conversation titles.
- S9 — Cross-cutting polish for v1.0 (16 tasks: UX, bugs, validation, sorting, responsive).

### Changed

- Project license: AGPL-3.0-or-later.
- Install and startup scripts for end users (`scripts/install.*` and `scripts/start.*`).

### Fixed

- Regeneration history: persistence of the original content and version counter (S9.10.5).
- Hydration mismatch in the `usePersistedValue` hook (chat draft).
- Providers screen: O-llama error on load and general UX (S9.6).
