import { describe, expect, it, vi } from "vitest"

import { Conversation } from "../../../domain/entities/conversation.entity"
import { Message } from "../../../domain/entities/message.entity"
import type { ConversationRepository } from "../../../domain/ports/conversation.repository"
import type { MessageRepository } from "../../../domain/ports/message.repository"
import { DeleteMessageUseCase } from "./delete-message.use-case"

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

const buildMessage = (id: string, position: number): Message =>
  Message.create({
    id,
    conversationId: "conv-1",
    role: position === 0 ? "assistant" : "user",
    content: `Message ${id}`,
    position,
    alternatives: [],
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

describe("DeleteMessageUseCase message RAG cascade", () => {
  it("EAG2: deletes by repository delete without eager embedding", async () => {
    const messages = [buildMessage("msg-0", 0), buildMessage("msg-1", 1)]
    const deleteById = vi.fn(async (id: string) => {
      const index = messages.findIndex((message) => message.id === id)
      if (index >= 0) messages.splice(index, 1)
    })
    const findByIds = vi.fn(async (ids: string[]) =>
      messages.filter((message) => ids.includes(message.id)),
    )
    const messageRepository = {
      create: vi.fn(async (m: Message) => m),
      findByConversationId: vi.fn(async () => messages),
      findById: vi.fn(async (id: string) =>
        messages.find((message) => message.id === id) ?? null,
      ),
      findByIds,
      findLastByConversationId: vi.fn(async () => messages.at(-1) ?? null),
      update: vi.fn(async (m: Message) => m),
      deleteById,
      deleteAfterPosition: vi.fn(async () => {}),
      clearAlternatives: vi.fn(async () => {}),
    } as unknown as MessageRepository
    const useCase = new DeleteMessageUseCase(
      buildConversationRepo(),
      messageRepository,
    )

    await useCase.execute({ conversationId: "conv-1", messageId: "msg-1" })

    expect(deleteById).toHaveBeenCalledWith("msg-1")
    expect(findByIds).not.toHaveBeenCalled()
  })
})
