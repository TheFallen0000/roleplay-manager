import { CharacterVersion } from "../domain/entities/character-version.entity"
import { ChatEngine } from "../application/services/chat-engine.service"

interface UsageCalibrationSpy {
  record: (
    key: string,
    observedPromptTokens: number,
    estimatedPromptTokens: number,
  ) => void
  getRatio?: (key: string) => number | null
  getLastUsage?: (conversationId: string) => unknown
}

export interface UsageChatEngineOptions {
  calibration: UsageCalibrationSpy
  promptTokens: number
  completionTokens: number
  content?: string
  /** Calibrated prompt tokens the engine uses for budgeting. */
  estimatedPromptTokens?: number
  /** Uncalibrated prompt tokens the use case must record. */
  rawEstimatedPromptTokens?: number
}

/**
 * Builds a real ChatEngine that streams one visible chunk plus a usage-only
 * final chunk. It is wired with the S139 calibration/counter deps (cast so the
 * pre-implementation types do not hide the behavioural failure).
 */
export const buildUsageChatEngine = (
  options: UsageChatEngineOptions,
): ChatEngine => {
  const content = options.content ?? "Hello from the provider."
  const characterVersion = CharacterVersion.create({
    id: "ver-usage",
    characterId: "char-usage",
    name: "TestChar",
    subtitle: null,
    profileImageAssetId: null,
    description: "A test character",
    instructions: null,
    greeting: "Hello!",
    versionNumber: 1,
    createdAt: new Date("2026-11-28T12:00:00.000Z"),
    cards: [],
  })

  const provider = {
    validateConnection: async () => "available" as const,
    listModels: async () => ({ models: [], manualEntryRequired: false }),
    async *generateStreaming() {
      yield { content }
      yield {
        usage: {
          promptTokens: options.promptTokens,
          completionTokens: options.completionTokens,
        },
      }
    },
  }

  const boundCounter = {
    info: {
      family: null,
      source: "calibrated",
      model: "llama3",
      calibrationFactor: 1.6,
    },
    countText: (text: string) => text.length,
    countMessage: (message: { role: string; content: string }) =>
      message.content.length + 4,
    countMessages: (messages: readonly { role: string; content: string }[]) =>
      messages.reduce((total, message) => total + message.content.length + 4, 0),
    countPrompt: (
      systemPrompt: string,
      messages: readonly { role: string; content: string }[],
    ) =>
      systemPrompt.length +
      messages.reduce((total, message) => total + message.content.length + 4, 0),
  }

  const deps = {
    messageRepository: {
      create: async (message: unknown) => message,
      findByConversationId: async () => [],
      findById: async () => null,
      findLastByConversationId: async () => null,
      update: async (message: unknown) => message,
      deleteById: async () => {},
      deleteAfterPosition: async () => {},
      clearAlternatives: async () => {},
    },
    messageHistoryRepository: {
      findPageByConversationId: async () => ({ messages: [], hasMore: false }),
      findRecentByConversationId: async () => [],
      findAfterPosition: async () => [],
      findPositionById: async () => null,
      findMaxPosition: async () => 0,
      countByConversationId: async () => 0,
      findUserMessageTimes: async () => [],
      findStatsByConversationIds: async () => [],
    },
    characterRepository: {
      findById: async () => ({ character: { id: "char-usage" }, currentVersion: characterVersion }),
      findVersionById: async () => characterVersion,
    },
    memoryRepository: {
      findById: async () => null,
      findByConversationId: async () => [],
      create: async (memory: unknown) => memory,
      update: async (memory: unknown) => memory,
      deleteById: async () => {},
    },
    memoryChangeProposalRepository: {
      create: async (proposal: unknown) => proposal,
      createMany: async () => {},
      findById: async () => null,
      findPendingByConversationId: async () => [],
      findByConversationId: async () => [],
      update: async (proposal: unknown) => proposal,
      markProcessed: async () => {},
      discardPendingByConversationId: async () => {},
    },
    summaryRepository: {
      findById: async () => null,
      findByConversationId: async () => [],
      findLatestByConversationId: async () => null,
      create: async (summary: unknown) => summary,
      update: async (summary: unknown) => summary,
      deleteById: async () => {},
      deleteByIds: async () => {},
    },
    playerCharacterRepository: {
      findById: async () => null,
      list: async () => [],
      create: async (playerCharacter: unknown) => playerCharacter,
      update: async (playerCharacter: unknown) => playerCharacter,
      delete: async () => {},
    },
    promptContextBuilder: {
      build: async () => ({ systemPrompt: "System prompt", messages: [] }),
      buildWithSections: async () => ({
        context: { systemPrompt: "System prompt", messages: [] },
        sections: [],
      }),
    },
    contextCompaction: {
      needsCompaction: async () => false,
      compact: async () => ({
        ok: true,
        messages: [],
        summary: null,
        compacted: false,
        summaryGenerated: null,
        outputTokens: 512,
        warning: null,
      }),
    },
    contextLoader: {
      load: async () => ({
        conversation: undefined,
        characterVersion,
        character: { id: "char-usage" },
        latestSummary: null,
        messagesAfterSummary: [],
        pendingMessages: [],
        excludedMessageId: null,
        messages: [],
        memories: [],
        promptMemories: [],
        playerCharacter: undefined,
      }),
    },
    contextCompiler: {
      compile: async () => ({
        context: { systemPrompt: "System prompt", messages: [] },
        manifest: {
          estimatedInputTokens: options.estimatedPromptTokens ?? 100,
          rawEstimatedInputTokens:
            options.rawEstimatedPromptTokens ??
            options.estimatedPromptTokens ??
            100,
        },
      }),
    },
    providerRegistry: {
      listRegistered: () => ["ollama"],
      getAdapter: async () => provider,
      createAdapter: () => provider,
    },
    providerInstanceRepository: {
      list: async () => [],
      findById: async () => null,
      create: async () => ({}),
      update: async () => ({}),
      delete: async () => {},
    },
    getDefaultProvider: {
      execute: async () => ({
        provider: "ollama",
        providerInstanceId: null,
        models: { ollama: "llama3" },
      }),
    },
    applyAllMemoryChanges: { execute: async () => [] },
    generateConversationTitle: {
      execute: async () => ({ title: "Title", titleSource: "auto" }),
    },
    logger: {
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
      child() {
        return this
      },
    },
    tokenCalibration: options.calibration,
    tokenCounter: { resolve: () => boundCounter },
  }

  return new ChatEngine(deps as never)
}
