import { describe, expect, it } from "vitest"

import { resolveContextBudget, resolveEffectiveCompaction } from "@workspace/shared/lib/context-policy"
import {
  DEFAULT_EXPORT_SETTINGS,
  EXPORT_SCHEMA_VERSION,
  type CharacterExport,
  type ExportSettings,
} from "@workspace/shared/types/export"
import type { ConversationSettingsUpdate } from "@workspace/shared/types/conversation"

import { ContextCompiler } from "../src/application/services/context-compiler.service"
import { selectMemoriesForPrompt } from "../src/application/services/memory-retrieval.service"
import { ExportCharacterUseCase } from "../src/application/use-cases/character/export-character.use-case"
import { ImportCharacterUseCase } from "../src/application/use-cases/character/import-character.use-case"
import { ApplySettingsTemplateUseCase } from "../src/application/use-cases/character/apply-settings-template.use-case"
import { BranchConversationUseCase } from "../src/application/use-cases/conversation/branch-conversation.use-case"
import { UpdateConversationSettingsUseCase } from "../src/application/use-cases/conversation/update-conversation-settings.use-case"
import type { CharacterAssetRepository, CharacterAssetStorage } from "../src/domain/ports/character-asset.repository"
import type { CharacterRepository } from "../src/domain/ports/character.repository"
import type { ConversationRepository } from "../src/domain/ports/conversation.repository"
import type { MemoryRepository } from "../src/domain/ports/memory.repository"
import type { MessageRepository } from "../src/domain/ports/message.repository"
import type { PlayerCharacterRepository } from "../src/domain/ports/player-character.repository"
import type { ProviderInstanceRepository } from "../src/domain/ports/provider-instance.repository"
import type { ProviderRegistry } from "../src/domain/ports/provider.port"
import type { SummaryRepository } from "../src/domain/ports/summary.repository"
import type { Logger } from "../src/domain/ports/logger.port"
import type { CharacterAssetWriter } from "../src/application/services/store-character-asset.service"
import { Conversation } from "../src/domain/entities/conversation.entity"
import { PromptContextBuilderImpl } from "../src/infrastructure/adapters/secondary/prompt-context-builder/prompt-context-builder.impl"
import {
  contextOverridesFixtures,
  contextPolicyFixtures,
  makeCharacter,
  makeCharacterVersion,
  makeMessage,
  makePolicyConversation,
  type ContextPolicyEvalFixture,
} from "./fixtures/context-policy"
import {
  memoryRetrievalFixtures,
  type MemoryRetrievalEvalFixture,
} from "./fixtures/memory-retrieval"

type EvalPolicy = "fast" | "balanced" | "deep"

interface BaselineSectionConfig {
  ratio: number
  min: number
  max: number
  fallback: number
}

const baselinePolicyConfig: Record<
  EvalPolicy,
  {
    memory: BaselineSectionConfig
    summaryOutput: BaselineSectionConfig
    summaryMemory: BaselineSectionConfig
    compaction: { threshold: number; target: number }
  }
> = {
  fast: {
    memory: { ratio: 0.06, min: 128, max: 1_024, fallback: 256 },
    summaryOutput: { ratio: 0.05, min: 128, max: 512, fallback: 128 },
    summaryMemory: { ratio: 0.06, min: 128, max: 1_024, fallback: 256 },
    compaction: { threshold: 70, target: 50 },
  },
  balanced: {
    memory: { ratio: 0.12, min: 256, max: 2_048, fallback: 512 },
    summaryOutput: { ratio: 0.1, min: 256, max: 1_024, fallback: 256 },
    summaryMemory: { ratio: 0.12, min: 256, max: 2_048, fallback: 512 },
    compaction: { threshold: 80, target: 60 },
  },
  deep: {
    memory: { ratio: 0.18, min: 256, max: 4_096, fallback: 1_024 },
    summaryOutput: { ratio: 0.15, min: 256, max: 2_048, fallback: 512 },
    summaryMemory: { ratio: 0.18, min: 256, max: 4_096, fallback: 1_024 },
    compaction: { threshold: 90, target: 70 },
  },
}

const baselineSection = (
  section: BaselineSectionConfig,
  window: number | null,
  rounding: "round" | "floor",
): number => {
  if (window === null) return section.fallback
  const raw = window * section.ratio
  const value = rounding === "floor" ? Math.floor(raw) : Math.round(raw)
  return Math.min(section.max, Math.max(section.min, value))
}

const baselinePlan = (
  policy: EvalPolicy,
  contextWindow: number | null,
  maxTokens: number | null,
) => {
  const window =
    contextWindow !== null && contextWindow > 0 ? contextWindow : null
  const outputReserve = maxTokens ?? 2_048
  const config = baselinePolicyConfig[policy]
  return {
    window,
    outputReserve,
    memoryBudget: baselineSection(config.memory, window, "round"),
    summaryOutputBudget: baselineSection(config.summaryOutput, window, "floor"),
    summaryMemoryBudget: baselineSection(config.summaryMemory, window, "round"),
    compactionThreshold: config.compaction.threshold,
    compactionTarget: config.compaction.target,
  }
}

const selectFixture = (fixture: ContextPolicyEvalFixture) =>
  selectMemoriesForPrompt({
    conversation: fixture.conversation,
    memories: fixture.memories,
    messages: fixture.messages
      .filter((message) => message.role === "user")
      .map((message) => ({ role: "user", createdAt: message.createdAt })),
    pendingMessage: fixture.pendingMessage.content,
    mainActors: [fixture.character.name, fixture.playerCharacter.name],
  })

const compileFixture = async (fixture: ContextPolicyEvalFixture) => {
  const selection = selectFixture(fixture)
  const compiler = new ContextCompiler(new PromptContextBuilderImpl())
  const { manifest } = await compiler.compile({
    conversation: fixture.conversation,
    characterVersion: fixture.characterVersion,
    messages: [...fixture.messages, fixture.pendingMessage],
    pendingCount: 1,
    excludedCount: 0,
    memories: fixture.memories,
    promptMemories: selection.memories,
    memorySelection: selection.selection,
    summary: fixture.summary,
    playerCharacter: {
      name: fixture.playerCharacter.name,
      description: fixture.playerCharacter.description,
    },
    lorebook: fixture.lorebook,
    locale: "en",
    outputReserve: fixture.conversation.maxTokens,
    compaction: { needed: false, applied: false },
  })
  return { manifest, selection }
}

const namedOverrideFixture = (name: string): ContextPolicyEvalFixture => {
  const fixture = contextOverridesFixtures.find((item) => item.name === name)
  if (!fixture) throw new Error(`Missing fixture: ${name}`)
  return fixture
}

const overridesOf = (fixture: ContextPolicyEvalFixture) => ({
  memory: fixture.conversation.memoryOverride,
  summaryOutput: fixture.conversation.summaryOutputOverride,
  summaryMemory: fixture.conversation.summaryMemoryOverride,
})

const planForConversation = (fixture: ContextPolicyEvalFixture) => {
  const conversation = fixture.conversation
  return resolveContextBudget({
    policy: conversation.contextPolicy,
    contextWindow: conversation.contextWindow,
    workingWindow: conversation.workingWindow,
    maxTokens: conversation.maxTokens,
    overrides: overridesOf(fixture),
  })
}

const metrics = (
  fixture: MemoryRetrievalEvalFixture,
  includedIds: string[],
) => {
  const included = new Set(includedIds)
  const relevant = new Set(fixture.relevantIds)
  const irrelevant = new Set(fixture.irrelevantIds)
  const hits = [...relevant].filter((id) => included.has(id)).length
  const noise = [...included].filter((id) => irrelevant.has(id)).length

  return {
    recall: relevant.size === 0 ? 1 : hits / relevant.size,
    irrelevantRate: included.size === 0 ? 0 : noise / included.size,
  }
}

const characterVersionDTO = {
  id: "ver-1",
  characterId: "char-1",
  name: "Lyra",
  subtitle: null,
  profileImageAssetId: null,
  description: "Guardián del bosque.",
  instructions: null,
  greeting: "Hola.",
  versionNumber: 1,
  createdAt: "2026-11-28T12:00:00.000Z",
  cards: [],
}

const emptyMessageRepository = (): MessageRepository => ({
  create: async (message) => message,
  findByConversationId: async () => [],
  findById: async () => null,
  findLastByConversationId: async () => null,
  update: async (message) => message,
  deleteById: async () => {},
  deleteAfterPosition: async () => {},
  clearAlternatives: async () => {},
  findByIds: async () => [],
})

const emptyMemoryRepository = (): MemoryRepository =>
  ({
    findById: async () => null,
    findByIds: async () => [],
    findByConversationId: async () => [],
    create: async (memory) => memory,
    update: async (memory) => memory,
    deleteById: async () => {},
  }) as MemoryRepository

const emptySummaryRepository = (): SummaryRepository => ({
  findById: async () => null,
  findByConversationId: async () => [],
  findLatestByConversationId: async () => null,
  create: async (summary) => summary,
  update: async (summary) => summary,
  deleteById: async () => {},
  deleteByIds: async () => {},
})

const characterRepository = (): CharacterRepository => {
  const character = makeCharacter()
  const version = makeCharacterVersion()
  return {
    createWithFirstVersion: async (created, firstVersion) => ({
      character: created,
      version: firstVersion,
    }),
    findById: async () => ({ character, currentVersion: version }),
    list: async () => [character],
    update: async (item) => item,
    delete: async () => {},
    findVersionById: async () => version,
    findVersionsByCharacterId: async () => [version],
    findMaxVersionNumber: async () => 1,
    saveVersion: async (item) => item,
    updateProfileImageAssetId: async () => {},
  }
}

const assetRepository = (): CharacterAssetRepository => ({
  create: async () => {},
  findById: async () => null,
  findByCharacterId: async () => [],
  deleteById: async () => {},
})

const assetStorage = (): CharacterAssetStorage => ({
  write: async () => {},
  read: async () => {
    throw new Error("not used")
  },
  delete: async () => {},
})

const conversationRepositoryFor = (
  conversations: Conversation[],
  options: {
    create?: (conversation: Conversation) => Promise<Conversation>
    findById?: (id: string) => Promise<Conversation | null>
    updateSettings?: (
      id: string,
      settings: ConversationSettingsUpdate,
    ) => Promise<Conversation>
  } = {},
): ConversationRepository => ({
  create:
    options.create ??
    (async (conversation) => conversation),
  findById:
    options.findById ??
    (async (id) => conversations.find((item) => item.id === id) ?? null),
  list: async () => conversations,
  listByCharacterId: async () => conversations,
  listByCharacterIds: async () => conversations,
  existsByAssetId: async () => false,
  update: async (conversation) => conversation,
  updateSettings:
    options.updateSettings ??
    (async () => conversations[0] as Conversation),
  clearProviderInstanceId: async () => {},
})

const exportConversationSettings = async (
  conversation: Conversation,
): Promise<ExportSettings> => {
  const useCase = new ExportCharacterUseCase(
    characterRepository(),
    conversationRepositoryFor([conversation]),
    emptyMessageRepository(),
    emptyMemoryRepository(),
    emptySummaryRepository(),
    assetRepository(),
    assetStorage(),
  )
  const result = await useCase.execute({
    characterId: "char-1",
    sections: ["conversations", "conversations.settings"],
  })
  if (!result.conversations?.[0]?.settings) {
    throw new Error("Export did not produce settings")
  }
  return result.conversations[0].settings
}

const importPayload = async (payload: CharacterExport): Promise<Conversation> => {
  const created: Conversation[] = []
  const useCase = new ImportCharacterUseCase(
    characterRepository(),
    conversationRepositoryFor([], {
      create: async (conversation) => {
        created.push(conversation)
        return conversation
      },
    }),
    emptyMessageRepository(),
    emptyMemoryRepository(),
    emptySummaryRepository(),
    { store: async () => ({ id: "asset-1" }) } as unknown as CharacterAssetWriter,
  )
  await useCase.execute({ payload })
  if (created.length === 0) throw new Error("Import did not create a conversation")
  return created[0]
}

const legacyPayload = (threshold: number): CharacterExport => {
  const legacySettings: Record<string, unknown> = {
    ...DEFAULT_EXPORT_SETTINGS,
  }
  delete legacySettings.compactionThresholdExplicit
  delete legacySettings.memoryOverride
  delete legacySettings.summaryOutputOverride
  delete legacySettings.summaryMemoryOverride
  return {
    schemaVersion: 1,
    kind: "character-export",
    exportedAt: "2026-12-19T12:00:00.000Z",
    character: {
      id: "old-char",
      name: "Lyra",
      createdAt: "2026-11-28T12:00:00.000Z",
      updatedAt: "2026-11-28T12:00:00.000Z",
    },
    definition: characterVersionDTO,
    conversations: [
      {
        id: "old-conv",
        title: null,
        versionId: "ver-1",
        createdAt: "2026-12-19T12:00:00.000Z",
        updatedAt: "2026-12-19T12:00:00.000Z",
        settings: {
          ...legacySettings,
          compactionThreshold: threshold,
        } as never,
      },
    ],
  }
}

const updateSettingsUseCase = () => {
  const captured: { settings?: ConversationSettingsUpdate } = {}
  const conversationHolder: { current?: Conversation } = {}
  const repo = conversationRepositoryFor([], {
    findById: async () => conversationHolder.current ?? null,
    updateSettings: async (_id, settings) => {
      captured.settings = settings
      return conversationHolder.current as Conversation
    },
  })
  const useCase = new UpdateConversationSettingsUseCase(
    repo,
    characterRepository(),
    {
      getAdapter: async () => null,
      createAdapter: () => {
        throw new Error("not used")
      },
      listRegistered: () => [],
    } as ProviderRegistry,
    {
      create: async () => ({}) as never,
      findById: async () => null,
      list: async () => [],
      delete: async () => {},
      update: async () => ({}) as never,
    } as ProviderInstanceRepository,
    {
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
      child: () => {
        throw new Error("not used")
      },
    } as Logger,
    assetRepository(),
    assetStorage(),
    {
      findById: async () => null,
      list: async () => [],
      create: async (item) => item,
      update: async (item) => item,
      delete: async () => {},
    } as PlayerCharacterRepository,
  )
  return {
    useCase,
    captured,
    setConversation: (conversation: Conversation) => {
      conversationHolder.current = conversation
    },
  }
}

describe("context overrides eval: parity without overrides", () => {
  it.each(
    contextPolicyFixtures.map((fixture) => [fixture.name, fixture] as const),
  )("%s: keeps the S138 plan and manifest unchanged", async (_name, fixture) => {
    const conversation = fixture.conversation
    const plan = resolveContextBudget({
      policy: conversation.contextPolicy,
      contextWindow: conversation.contextWindow,
      workingWindow: conversation.workingWindow,
      maxTokens: conversation.maxTokens,
    })
    const baseline = baselinePlan(
      conversation.contextPolicy,
      conversation.contextWindow,
      conversation.maxTokens,
    )

    expect(plan).toEqual(baseline)

    const { manifest, selection } = await compileFixture(fixture)
    expect(selection.budget).toBe(baseline.memoryBudget)
    expect(selection.tokens).toBeLessThanOrEqual(baseline.memoryBudget)
    expect(manifest.budget).toEqual({
      window: baseline.window,
      outputReserve: baseline.outputReserve,
      memory: baseline.memoryBudget,
      summaryOutput: baseline.summaryOutputBudget,
      summaryMemory: baseline.summaryMemoryBudget,
      compactionThreshold: baseline.compactionThreshold,
      compactionTarget: baseline.compactionTarget,
    })
    expect(manifest.compaction).toEqual({
      needed: false,
      applied: false,
      threshold: baseline.compactionThreshold,
      explicit: false,
    })
  })

  it("is deterministic across two runs", async () => {
    const fixture = contextPolicyFixtures[0]
    const conversation = fixture.conversation
    const input = {
      policy: conversation.contextPolicy,
      contextWindow: conversation.contextWindow,
      workingWindow: conversation.workingWindow,
      maxTokens: conversation.maxTokens,
    }
    expect(resolveContextBudget(input)).toEqual(resolveContextBudget(input))

    const first = selectFixture(fixture)
    const second = selectFixture(fixture)
    expect(second.selection).toEqual(first.selection)
    expect(second.memories.map((memory) => memory.id)).toEqual(
      first.memories.map((memory) => memory.id),
    )
  })

  it.each(
    memoryRetrievalFixtures.map(
      (fixture) => [fixture.name, fixture] as const,
    ),
  )("%s: keeps S136 recall and irrelevant rates without overrides", (_name, fixture) => {
    const selection = selectMemoriesForPrompt({
      conversation: fixture.conversation,
      memories: fixture.memories,
      messages: fixture.messages
        .filter((message) => message.role === "user")
        .map((message) => ({ role: "user", createdAt: message.createdAt })),
      pendingMessage: fixture.pendingMessage.content,
      mainActors: [fixture.character.name, fixture.playerCharacter.name],
    })
    const { recall, irrelevantRate } = metrics(
      fixture,
      selection.memories.map((memory) => memory.id),
    )

    expect(recall).toBeGreaterThanOrEqual(0.8)
    expect(irrelevantRate).toBeLessThanOrEqual(0.2)
  })
})

describe("context overrides eval: overrides, clipping and unknown window", () => {
  it("applies in-range overrides exactly and marks them unclipped in the manifest", async () => {
    const fixture = namedOverrideFixture("balanced 8k in-range overrides")
    const plan = planForConversation(fixture)

    expect(plan).toMatchObject({
      memoryBudget: 1_500,
      summaryOutputBudget: 600,
      summaryMemoryBudget: 900,
      overrides: {
        memory: { requested: 1_500, applied: 1_500, clipped: false },
        summaryOutput: { requested: 600, applied: 600, clipped: false },
        summaryMemory: { requested: 900, applied: 900, clipped: false },
      },
    })

    const { manifest, selection } = await compileFixture(fixture)
    expect(selection.budget).toBe(1_500)
    expect(manifest.budget.overrides).toEqual({
      memory: { requested: 1_500, applied: 1_500, clipped: false },
      summaryOutput: { requested: 600, applied: 600, clipped: false },
      summaryMemory: { requested: 900, applied: 900, clipped: false },
    })
  })

  it("disables sections with a 0 override", () => {
    const fixture = namedOverrideFixture("balanced 8k zero overrides")
    const plan = planForConversation(fixture)

    expect(plan).toMatchObject({
      memoryBudget: 0,
      summaryOutputBudget: 0,
      summaryMemoryBudget: 0,
      overrides: {
        memory: { requested: 0, applied: 0, clipped: false },
        summaryOutput: { requested: 0, applied: 0, clipped: false },
        summaryMemory: { requested: 0, applied: 0, clipped: false },
      },
    })
  })

  it("clips overrides on a small window and never overflows", async () => {
    const fixture = namedOverrideFixture("balanced 4k overflow overrides")
    const plan = planForConversation(fixture)

    expect(plan).toMatchObject({
      window: 4_000,
      outputReserve: 500,
      memoryBudget: 3_000,
      summaryOutputBudget: 500,
      summaryMemoryBudget: 500,
      overrides: {
        memory: { requested: 3_000, applied: 3_000, clipped: false },
        summaryOutput: { requested: 3_000, applied: 500, clipped: true },
        summaryMemory: { requested: 500, applied: 500, clipped: false },
      },
    })
    expect(
      plan.memoryBudget + plan.summaryOutputBudget + plan.outputReserve,
    ).toBeLessThanOrEqual(plan.window ?? 0)

    const { manifest } = await compileFixture(fixture)
    expect(manifest.budget.overrides?.summaryOutput).toEqual({
      requested: 3_000,
      applied: 500,
      clipped: true,
    })
  })

  it("uses clamped overrides as fixed values when the window is unknown", () => {
    const fixture = namedOverrideFixture("deep 8k unknown window fixed overrides")
    const plan = planForConversation(fixture)

    expect(plan).toMatchObject({
      window: null,
      memoryBudget: 700,
      summaryOutputBudget: 400,
      summaryMemoryBudget: 600,
      overrides: {
        memory: { requested: 700, applied: 700, clipped: false },
        summaryOutput: { requested: 400, applied: 400, clipped: false },
        summaryMemory: { requested: 600, applied: 600, clipped: false },
      },
    })

    const clamped = resolveContextBudget({
      policy: "balanced",
      contextWindow: null,
      overrides: { memory: 9999, summaryOutput: 5000, summaryMemory: 9000 },
    })
    expect(clamped).toMatchObject({
      window: null,
      memoryBudget: 8192,
      summaryOutputBudget: 4096,
      summaryMemoryBudget: 8192,
    })
  })

  it("lets overrides win and resetting to null equals the policy plan", () => {
    const fixture = namedOverrideFixture("balanced 8k in-range overrides")
    const conversation = fixture.conversation
    const overridden = planForConversation(fixture)
    expect(overridden.memoryBudget).toBe(1_500)
    expect(overridden.memoryBudget).toBeGreaterThan(960)

    const withoutOverrides = resolveContextBudget({
      policy: conversation.contextPolicy,
      contextWindow: conversation.contextWindow,
      workingWindow: conversation.workingWindow,
      maxTokens: conversation.maxTokens,
    })
    const reset = resolveContextBudget({
      policy: conversation.contextPolicy,
      contextWindow: conversation.contextWindow,
      workingWindow: conversation.workingWindow,
      maxTokens: conversation.maxTokens,
      overrides: {
        memory: null,
        summaryOutput: null,
        summaryMemory: null,
      },
    })

    expect(reset).toEqual(withoutOverrides)
    expect(reset).toMatchObject({
      memoryBudget: 960,
      summaryOutputBudget: 800,
      summaryMemoryBudget: 960,
    })
  })
})

describe("context overrides eval: explicit compaction threshold", () => {
  it.each([
    ["fast 8k explicit 80", { threshold: 80, target: 60 }],
    ["deep 8k explicit 80", { threshold: 80, target: 60 }],
  ] as const)("%s wins with 80 explicit", async (name, expected) => {
    const fixture = namedOverrideFixture(name)
    const conversation = fixture.conversation

    expect(
      resolveEffectiveCompaction({
        policy: conversation.contextPolicy,
        compactionThreshold: conversation.compactionThreshold,
        compactionThresholdExplicit: conversation.compactionThresholdExplicit,
      }),
    ).toEqual(expected)

    const { manifest } = await compileFixture(fixture)
    expect(manifest.compaction).toMatchObject({
      threshold: expected.threshold,
      explicit: true,
    })
    expect(manifest.budget).toMatchObject({
      compactionThreshold: expected.threshold,
      compactionTarget: expected.target,
    })
  })

  it.each([
    ["fast 8k policy 80", { threshold: 70, target: 50 }],
    ["deep 8k policy 80", { threshold: 90, target: 70 }],
  ] as const)("%s uses the policy threshold when 80 is not explicit", async (name, expected) => {
    const fixture = namedOverrideFixture(name)
    const conversation = fixture.conversation

    expect(
      resolveEffectiveCompaction({
        policy: conversation.contextPolicy,
        compactionThreshold: conversation.compactionThreshold,
        compactionThresholdExplicit: conversation.compactionThresholdExplicit,
      }),
    ).toEqual(expected)

    const { manifest } = await compileFixture(fixture)
    expect(manifest.compaction).toMatchObject({
      threshold: expected.threshold,
      explicit: false,
    })
  })
})

describe("context overrides eval: round-trip and reset canonicalization", () => {
  const roundTripConversation = () =>
    makePolicyConversation({
      id: "conv-roundtrip",
      policy: "deep",
      contextWindow: 8_000,
      compactionThreshold: 80,
      compactionThresholdExplicit: true,
      overrides: { memory: 1111, summaryOutput: 222, summaryMemory: 333 },
    })

  it("round-trips the four fields through export, import, branch and template", async () => {
    const source = roundTripConversation()
    const useCase = new ExportCharacterUseCase(
      characterRepository(),
      conversationRepositoryFor([source]),
      emptyMessageRepository(),
      emptyMemoryRepository(),
      emptySummaryRepository(),
      assetRepository(),
      assetStorage(),
    )
    const exported = await useCase.execute({
      characterId: "char-1",
      sections: ["conversations", "conversations.settings", "standaloneSettings"],
    })

    expect(EXPORT_SCHEMA_VERSION).toBe(1)
    expect(exported.schemaVersion).toBe(1)
    const exportedSettings = exported.conversations?.[0]?.settings
    expect(exportedSettings).toMatchObject({
      compactionThreshold: 80,
      compactionThresholdExplicit: true,
      memoryOverride: 1111,
      summaryOutputOverride: 222,
      summaryMemoryOverride: 333,
    })

    const imported = await importPayload(exported)
    expect(imported.compactionThreshold).toBe(80)
    expect(imported.compactionThresholdExplicit).toBe(true)
    expect(imported.memoryOverride).toBe(1111)
    expect(imported.summaryOutputOverride).toBe(222)
    expect(imported.summaryMemoryOverride).toBe(333)

    const messages = [
      makeMessage(source.id, "msg-0", "assistant", "Hola.", 0),
      makeMessage(source.id, "msg-1", "user", "Sigue.", 1),
    ]
    let branchCreated: Conversation | undefined
    const branchUseCase = new BranchConversationUseCase(
      conversationRepositoryFor([source], {
        findById: async () => source,
        create: async (conversation) => {
          branchCreated = conversation
          return conversation
        },
      }),
      {
        ...emptyMessageRepository(),
        findByConversationId: async () => messages,
        create: async (message) => message,
      },
      emptyMemoryRepository(),
      emptySummaryRepository(),
      characterRepository(),
      assetRepository(),
    )
    await branchUseCase.execute({
      conversationId: source.id,
      targetMessageId: "msg-1",
    })
    expect(branchCreated?.compactionThreshold).toBe(80)
    expect(branchCreated?.compactionThresholdExplicit).toBe(true)
    expect(branchCreated?.memoryOverride).toBe(1111)
    expect(branchCreated?.summaryOutputOverride).toBe(222)
    expect(branchCreated?.summaryMemoryOverride).toBe(333)

    let templateUpdate: ConversationSettingsUpdate | undefined
    const applyUseCase = new ApplySettingsTemplateUseCase(
      characterRepository(),
      conversationRepositoryFor([source]),
      {
        findById: async () => null,
      } as unknown as ProviderInstanceRepository,
      {
        execute: async (_id: string, settings: ConversationSettingsUpdate) => {
          templateUpdate = settings
          return {} as never
        },
      } as unknown as UpdateConversationSettingsUseCase,
      assetRepository(),
      { store: async () => ({ id: "asset-1" }) } as unknown as CharacterAssetWriter,
    )
    const applied = await applyUseCase.execute({
      characterId: "char-1",
      settings: exported.standaloneSettings!,
    })
    expect(applied.applied).toBe(1)
    expect(templateUpdate).toMatchObject({
      compactionThreshold: 80,
      compactionThresholdExplicit: true,
      memoryOverride: 1111,
      summaryOutputOverride: 222,
      summaryMemoryOverride: 333,
    })
  })

  it("imports old exports with threshold 80 as policy and 85 as explicit", async () => {
    const imported80 = await importPayload(legacyPayload(80))
    expect(imported80.compactionThreshold).toBe(80)
    expect(imported80.compactionThresholdExplicit).toBe(false)
    expect(imported80.memoryOverride).toBeNull()
    expect(imported80.summaryOutputOverride).toBeNull()
    expect(imported80.summaryMemoryOverride).toBeNull()

    const imported85 = await importPayload(legacyPayload(85))
    expect(imported85.compactionThreshold).toBe(85)
    expect(imported85.compactionThresholdExplicit).toBe(true)
    expect(imported85.memoryOverride).toBeNull()
    expect(imported85.summaryOutputOverride).toBeNull()
    expect(imported85.summaryMemoryOverride).toBeNull()
  })

  it("reset produces the canonical 80/false pair readable as policy by S138", async () => {
    const canonical = Conversation.create({
      id: "conv-canonical",
      versionId: "ver-1",
      title: null,
      titleSource: null,
      model: "llama3",
      provider: "ollama",
      providerInstanceId: null,
      recentMessageCount: 20,
      summaryFrequency: 20,
      contextWindow: 8_000,
      compactionThreshold: 85,
      compactionThresholdExplicit: false,
      memoryOverride: 1111,
      summaryOutputOverride: 222,
      summaryMemoryOverride: 333,
      contextPolicy: "fast",
      temperature: 0.7,
      maxTokens: 2_048,
      topP: 0.9,
      frequencyPenalty: 0,
      presencePenalty: 0,
      stopSequences: [],
      memoryProposalMode: "auto",
      createdAt: new Date("2026-11-28T12:00:00.000Z"),
      updatedAt: new Date("2026-11-28T12:00:00.000Z"),
    })
    expect(canonical.compactionThreshold).toBe(80)
    expect(canonical.compactionThresholdExplicit).toBe(false)

    const settings = await exportConversationSettings(canonical)
    expect(settings).toMatchObject({
      compactionThreshold: 80,
      compactionThresholdExplicit: false,
    })
    // A S138 reader ignores the new flag and applies `threshold != 80`: false.
    const legacyReaderIsExplicit =
      settings.compactionThreshold !== 80
    expect(legacyReaderIsExplicit).toBe(false)
    expect(
      resolveEffectiveCompaction({
        policy: "fast",
        compactionThreshold: settings.compactionThreshold,
      }),
    ).toEqual({ threshold: 70, target: 50 })
    expect(
      resolveEffectiveCompaction({
        policy: "deep",
        compactionThreshold: settings.compactionThreshold,
      }),
    ).toEqual({ threshold: 90, target: 70 })
    expect(
      resolveEffectiveCompaction({
        policy: "fast",
        compactionThreshold: 80,
        compactionThresholdExplicit: true,
      }),
    ).toEqual({ threshold: 80, target: 60 })

    const patch = updateSettingsUseCase()

    const at80 = makePolicyConversation({
      id: "conv-patch-80",
      policy: "fast",
      contextWindow: 8_000,
      compactionThreshold: 80,
      compactionThresholdExplicit: false,
    })
    patch.setConversation(at80)
    await patch.useCase.execute(at80.id, { compactionThreshold: 85 })
    expect(patch.captured.settings).toMatchObject({
      compactionThreshold: 85,
      compactionThresholdExplicit: true,
    })

    const explicit85 = makePolicyConversation({
      id: "conv-patch-85",
      policy: "fast",
      contextWindow: 8_000,
      compactionThreshold: 85,
      compactionThresholdExplicit: true,
    })
    patch.setConversation(explicit85)
    await patch.useCase.execute(explicit85.id, { compactionThreshold: 80 })
    expect(patch.captured.settings).toMatchObject({
      compactionThreshold: 80,
      compactionThresholdExplicit: false,
    })

    patch.setConversation(explicit85)
    await patch.useCase.execute(explicit85.id, {
      compactionThresholdExplicit: false,
    })
    expect(patch.captured.settings).toMatchObject({
      compactionThreshold: 80,
      compactionThresholdExplicit: false,
    })
  })
})
