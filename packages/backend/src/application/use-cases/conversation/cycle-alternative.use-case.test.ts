import { describe, expect, it, vi } from "vitest"

import { Conversation } from "../../../domain/entities/conversation.entity"
import { Message } from "../../../domain/entities/message.entity"
import type { ConversationRepository } from "../../../domain/ports/conversation.repository"
import type { MessageRepository } from "../../../domain/ports/message.repository"
import { CycleAlternativeUseCase } from "./cycle-alternative.use-case"

const now = new Date("2026-12-20T12:00:00.000Z")

const conversation = Conversation.create({
  id: "conv-1",
  versionId: "ver-1",
  title: null,
  titleSource: null,
  model: "llama3",
  provider: "ollama",
  providerInstanceId: null,
  recentMessageCount: 10,
  summaryFrequency: 20,
  contextWindow: 8_000,
  compactionThreshold: 80,
  temperature: 0.7,
  maxTokens: 2_048,
  topP: 0.9,
  frequencyPenalty: 0,
  presencePenalty: 0,
  stopSequences: [],
  memoryProposalMode: "auto",
  createdAt: now,
  updatedAt: now,
})

const buildMessage = (): Message =>
  Message.create({
    id: "msg-1",
    conversationId: "conv-1",
    role: "assistant",
    content: "Active reply",
    position: 1,
    alternatives: ["Alternative reply one", "Alternative reply two"],
    alternativesCursor: 0,
    createdAt: now,
    editedAt: null,
  })

const buildConversationRepo = (): ConversationRepository =>
  ({
    create: async (c) => c,
    findById: async () => conversation,
    list: async () => [],
    listByCharacterId: async () => [],
    listByCharacterIds: async () => [],
    existsByAssetId: async () => false,
    update: async (c) => c,
    updateSettings: async () => conversation,
    clearProviderInstanceId: async () => {},
  }) as ConversationRepository

describe("CycleAlternativeUseCase message RAG indexing", () => {
  it("EAG1: updates the cycled message before fire-and-forget indexing and never awaits the callback", async () => {
    const base = buildMessage()
    const order: string[] = []
    const pending = new Promise<void>(() => {})
    const update = vi.fn(async (message: Message) => {
      order.push(`save:${message.content}`)
      return message
    })
    const messageRepository = {
      create: vi.fn(async (m: Message) => m),
      findByConversationId: vi.fn(async () => [base]),
      findById: vi.fn(async (id: string) => (id === base.id ? base : null)),
      findByIds: vi.fn(async (ids: string[]) =>
        ids.includes(base.id) ? [base] : [],
      ),
      findLastByConversationId: vi.fn(async () => base),
      update,
      deleteById: vi.fn(async () => {}),
      deleteAfterPosition: vi.fn(async () => {}),
      clearAlternatives: vi.fn(async () => {}),
    } as unknown as MessageRepository
    const onMessageChanged = vi.fn((message: Message) => {
      order.push(`index:${message.content}`)
      return pending as unknown as void
    })
    const useCase = new CycleAlternativeUseCase(
      buildConversationRepo(),
      messageRepository,
      onMessageChanged,
    )

    const result = await useCase.execute({
      conversationId: "conv-1",
      messageId: "msg-1",
      direction: "prev",
    })

    expect(result.content).toBe("Alternative reply one")
    expect(update).toHaveBeenCalledTimes(1)
    expect(onMessageChanged).toHaveBeenCalledTimes(1)
    expect(onMessageChanged.mock.calls[0]?.[0]).toMatchObject({
      id: "msg-1",
      content: "Alternative reply one",
    })
    expect(order).toEqual([
      "save:Alternative reply one",
      "index:Alternative reply one",
    ])
  })
})
