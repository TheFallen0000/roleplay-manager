import { Character } from "../../src/domain/entities/character.entity"
import { CharacterVersion } from "../../src/domain/entities/character-version.entity"
import { Conversation } from "../../src/domain/entities/conversation.entity"
import { Memory } from "../../src/domain/entities/memory.entity"
import { Message } from "../../src/domain/entities/message.entity"
import { PlayerCharacter } from "../../src/domain/entities/player-character.entity"
import { Summary } from "../../src/domain/entities/summary.entity"
import {
  DETERMINISTIC_EMBEDDING_DIMENSION,
  DETERMINISTIC_EMBEDDING_MODEL,
} from "../../src/test-utils/deterministic-embedding"

const now = new Date("2026-12-20T12:00:00.000Z")

export interface MessageRagEvalFixture {
  name: string
  conversation: Conversation
  character: Character
  characterVersion: CharacterVersion
  playerCharacter: PlayerCharacter
  summary: Summary | null
  /** All persisted messages, including archived ones before the summary boundary. */
  messages: Message[]
  pendingMessages: Message[]
  excludeMessageId?: string | null
  memories: Memory[]
  query: string
  relevantMessageIds: string[]
  irrelevantMessageIds: string[]
  skipRecall?: boolean
  useTinyTokenCounter?: boolean
}

export const messageRagEmbeddingConfig = {
  provider: "ollama" as const,
  providerInstanceId: null,
  model: DETERMINISTIC_EMBEDDING_MODEL,
  dimension: DETERMINISTIC_EMBEDDING_DIMENSION,
}

const makeConversation = (
  id: string,
  contextWindow: number | null = 8_000,
): Conversation =>
  Conversation.create({
    id,
    versionId: "ver-1",
    title: null,
    titleSource: null,
    model: "llama3",
    provider: "ollama",
    providerInstanceId: null,
    recentMessageCount: 20,
    summaryFrequency: 20,
    contextWindow,
    compactionThreshold: 80,
    temperature: 0.7,
    maxTokens: 512,
    topP: 0.9,
    frequencyPenalty: 0,
    presencePenalty: 0,
    stopSequences: [],
    memoryProposalMode: "auto",
    playerCharacterId: "pc-1",
    createdAt: now,
    updatedAt: now,
  })

const makeCharacter = (): Character =>
  Character.create({
    id: "char-1",
    name: "Lyra",
    createdAt: now,
    updatedAt: now,
  })

const makeVersion = (): CharacterVersion =>
  CharacterVersion.create({
    id: "ver-1",
    characterId: "char-1",
    name: "Lyra",
    subtitle: null,
    profileImageAssetId: null,
    description: "Guardián del bosque.",
    instructions: null,
    greeting: "Hola.",
    versionNumber: 1,
    createdAt: now,
    cards: [],
  })

const makePlayerCharacter = (): PlayerCharacter =>
  PlayerCharacter.create({
    id: "pc-1",
    name: "Alice",
    description: "Una exploradora curiosa.",
    createdAt: now,
    updatedAt: now,
  })

const makeMessage = (
  conversationId: string,
  id: string,
  role: "user" | "assistant",
  content: string,
  position: number,
): Message =>
  Message.create({
    id,
    conversationId,
    role,
    content,
    position,
    alternatives: [],
    alternativesCursor: 0,
    createdAt: now,
    editedAt: null,
  })

const makeSummary = (
  conversationId: string,
  boundaryId: string,
  content = "Lyra y Alice cruzaron el mercado y hablaron del clima y de la ciudad.",
): Summary =>
  Summary.reconstruct({
    id: "sum-1",
    conversationId,
    content,
    firstMessageId: "msg-1",
    lastMessageId: boundaryId,
    model: "llama3",
    provider: "ollama",
    createdAt: now,
    editedAt: null,
  })

const boundaryAndActive = (
  conversationId: string,
  boundaryPosition = 10,
): Message[] => [
  makeMessage(
    conversationId,
    "msg-boundary",
    "assistant",
    "Hasta aquí llegó el resumen anterior de la conversación.",
    boundaryPosition,
  ),
  makeMessage(
    conversationId,
    "msg-active-user",
    "user",
    "Sigamos el viaje por el camino del norte.",
    boundaryPosition + 1,
  ),
  makeMessage(
    conversationId,
    "msg-active-assistant",
    "assistant",
    "La puerta del norte está cerrada y hay un guardia. // nota: recuerda el mapa //",
    boundaryPosition + 2,
  ),
]

const pendingUser = (
  conversationId: string,
  query: string,
  position = 13,
): Message => makeMessage(conversationId, "msg-pending", "user", query, position)

const baseFixture = (
  name: string,
  conversationId: string,
  params: {
    contextWindow?: number | null
    summary?: Summary | null
    archivedMessages: Message[]
    activeMessages?: Message[]
    pendingMessages?: Message[]
    excludeMessageId?: string | null
    memories?: Memory[]
    query: string
    relevantMessageIds: string[]
    irrelevantMessageIds: string[]
    skipRecall?: boolean
    useTinyTokenCounter?: boolean
  },
): MessageRagEvalFixture => {
  const archivedMax = params.archivedMessages.reduce(
    (max, message) => Math.max(max, message.position),
    0,
  )
  const boundaryPosition = Math.max(10, archivedMax + 1)
  const active =
    params.activeMessages ?? boundaryAndActive(conversationId, boundaryPosition)
  const pending = params.pendingMessages ?? [
    pendingUser(conversationId, params.query, boundaryPosition + 3),
  ]
  const boundaryMessage =
    active.find((message) => message.id === "msg-boundary") ?? active[0] ?? null
  return {
    name,
    conversation: makeConversation(conversationId, params.contextWindow ?? 8_000),
    character: makeCharacter(),
    characterVersion: makeVersion(),
    playerCharacter: makePlayerCharacter(),
    summary:
      "summary" in params
        ? params.summary ?? null
        : makeSummary(conversationId, boundaryMessage?.id ?? "msg-boundary"),
    messages: [...params.archivedMessages, ...active],
    pendingMessages: pending,
    excludeMessageId: params.excludeMessageId ?? null,
    memories: params.memories ?? [],
    query: params.query,
    relevantMessageIds: params.relevantMessageIds,
    irrelevantMessageIds: params.irrelevantMessageIds,
    skipRecall: params.skipRecall,
    useTinyTokenCounter: params.useTinyTokenCounter,
  }
}

const noiseArchive = (
  conversationId: string,
  count: number,
  startPosition = 3,
): Message[] =>
  Array.from({ length: count }, (_, index) =>
    makeMessage(
      conversationId,
      `msg-noise-${String(index).padStart(2, "0")}`,
      index % 2 === 0 ? "user" : "assistant",
      `El mercado de especias número ${index} vende telas, frutas y herramientas en la ciudad lejana.`,
      startPosition + index,
    ),
  )

export const paraphraseFixture: MessageRagEvalFixture = (() => {
  const conversationId = "conv-paraphrase"
  const detail = makeMessage(
    conversationId,
    "msg-detail",
    "assistant",
    "El dragón escupe fuego en el bosque con una promesa antigua.",
    2,
  )
  const noise = noiseArchive(conversationId, 8, 3)
  return baseFixture("paraphrase outside the window", conversationId, {
    archivedMessages: [detail, ...noise],
    query: "El wyrm exhala llamas sobre la arboleda.",
    relevantMessageIds: [detail.id],
    irrelevantMessageIds: noise.map((message) => message.id),
  })
})()

export const falseProximityFixture: MessageRagEvalFixture = (() => {
  const conversationId = "conv-false-proximity"
  const detail = makeMessage(
    conversationId,
    "msg-detail-fp",
    "assistant",
    "El dragón escupe fuego en el bosque con una promesa antigua.",
    2,
  )
  const suspicious = makeMessage(
    conversationId,
    "msg-suspicious",
    "user",
    "El fuego artificial ilumina la ciudad durante la fiesta anual.",
    3,
  )
  const noise = noiseArchive(conversationId, 6, 4)
  return baseFixture(
    "partial synonymy and false proximity under the threshold",
    conversationId,
    {
      archivedMessages: [detail, suspicious, ...noise],
      query:
        "El wyrm exhala llamas sobre la arboleda y el fuego artificial ilumina la ciudad.",
      relevantMessageIds: [detail.id],
      irrelevantMessageIds: [
        suspicious.id,
        ...noise.map((message) => message.id),
      ],
    },
  )
})()

export const budgetFixture: MessageRagEvalFixture = (() => {
  const conversationId = "conv-budget"
  const relevant = Array.from({ length: 14 }, (_, index) =>
    makeMessage(
      conversationId,
      `msg-budget-${String(index).padStart(2, "0")}`,
      "assistant",
      `El dragón escupe fuego en el bosque número ${index} con una promesa antigua y un juramento largo que ocupa tokens del presupuesto.`,
      2 + index,
    ),
  )
  const noise = noiseArchive(conversationId, 4, 16)
  return baseFixture("budget cuts without breaking the score order", conversationId, {
    contextWindow: 1_000,
    archivedMessages: [...relevant, ...noise],
    query: "El wyrm exhala llamas sobre la arboleda.",
    relevantMessageIds: relevant.map((message) => message.id),
    irrelevantMessageIds: noise.map((message) => message.id),
    skipRecall: true,
  })
})()

export const dedupFixture: MessageRagEvalFixture = (() => {
  const conversationId = "conv-dedup"
  const duplicate = makeMessage(
    conversationId,
    "msg-duplicate",
    "assistant",
    "El juramento secreto de los antiguos guardianes.",
    2,
  )
  const multi = makeMessage(
    conversationId,
    "msg-multi",
    "assistant",
    `${"dragon fuego bosque promesa antigua ".repeat(12)}\n\n${"dragon fuego bosque promesa antigua ".repeat(12)}`,
    3,
  )
  const detail = makeMessage(
    conversationId,
    "msg-semantic",
    "assistant",
    "El dragón escupe fuego en el bosque con una promesa antigua.",
    4,
  )
  const noise = noiseArchive(conversationId, 4, 5)
  const active = boundaryAndActive(conversationId)
  return baseFixture("dedup, exclusion and one chunk per message", conversationId, {
    summary: makeSummary(
      conversationId,
      "msg-boundary",
      "Recordamos el juramento secreto de los antiguos guardianes y seguimos.",
    ),
    archivedMessages: [duplicate, multi, detail, ...noise],
    activeMessages: active,
    pendingMessages: [pendingUser(conversationId, "El wyrm exhala llamas sobre la arboleda.", 13)],
    excludeMessageId: "msg-active-assistant",
    query: "El wyrm exhala llamas sobre la arboleda.",
    relevantMessageIds: [detail.id],
    irrelevantMessageIds: noise.map((message) => message.id),
  })
})()

export const lifecycleDetail = (conversationId: string, position = 2): Message =>
  makeMessage(
    conversationId,
    "msg-lifecycle-detail",
    "assistant",
    "El dragón escupe fuego en el bosque con una promesa antigua.",
    position,
  )

export const lifecycleFixture: MessageRagEvalFixture = (() => {
  const conversationId = "conv-lifecycle"
  const detail = lifecycleDetail(conversationId)
  return baseFixture("lifecycle edit cycle delete branch backfill", conversationId, {
    archivedMessages: [detail],
    query: "El wyrm exhala llamas sobre la arboleda.",
    relevantMessageIds: [detail.id],
    irrelevantMessageIds: [],
  })
})()

export const targetChangeFixture: MessageRagEvalFixture = (() => {
  const conversationId = "conv-target"
  const detail = lifecycleDetail(conversationId, 2)
  return baseFixture("target change invalidates until backfill", conversationId, {
    archivedMessages: [detail],
    query: "El wyrm exhala llamas sobre la arboleda.",
    relevantMessageIds: [detail.id],
    irrelevantMessageIds: [],
  })
})()

export const capFixture: MessageRagEvalFixture = (() => {
  const conversationId = "conv-cap"
  const detail = makeMessage(
    conversationId,
    "msg-cap-detail",
    "assistant",
    "El dragón escupe fuego en el bosque con una promesa antigua.",
    2,
  )
  const noise = noiseArchive(conversationId, 505, 3)
  return baseFixture("candidate cap and overflow keep the labelled detail", conversationId, {
    archivedMessages: [detail, ...noise],
    query: "El wyrm exhala llamas sobre la arboleda.",
    relevantMessageIds: [detail.id],
    irrelevantMessageIds: noise.map((message) => message.id),
    useTinyTokenCounter: true,
  })
})()

export const noSummaryFixture: MessageRagEvalFixture = (() => {
  const conversationId = "conv-no-summary"
  const history = [
    makeMessage(
      conversationId,
      "msg-ns-1",
      "user",
      "Buenos días, Lyra. Vamos a buscar el observatorio.",
      1,
    ),
    makeMessage(
      conversationId,
      "msg-ns-2",
      "assistant",
      "El observatorio está en la montaña y la puerta sigue cerrada.",
      2,
    ),
  ]
  return baseFixture("no summary and whole history in window is a no-op", conversationId, {
    summary: null,
    archivedMessages: [],
    activeMessages: history,
    pendingMessages: [pendingUser(conversationId, "Busco el observatorio.")],
    query: "Busco el observatorio.",
    relevantMessageIds: [],
    irrelevantMessageIds: [],
  })
})()

export const privacyFixture: MessageRagEvalFixture = (() => {
  const conversationId = "conv-privacy"
  const sentinel = "S148_SECRET_MESSAGE_TEXT"
  const detail = makeMessage(
    conversationId,
    "msg-private",
    "assistant",
    `${sentinel} El dragón escupe fuego en el bosque con una promesa antigua.`,
    2,
  )
  const noise = noiseArchive(conversationId, 3, 3)
  return baseFixture("privacy sentinel in message text never reaches DTOs or logs", conversationId, {
    archivedMessages: [detail, ...noise],
    query: "El wyrm exhala llamas sobre la arboleda.",
    relevantMessageIds: [detail.id],
    irrelevantMessageIds: noise.map((message) => message.id),
  })
})()

export const memoryRegressionFixture: MessageRagEvalFixture = (() => {
  const conversationId = "conv-memory-regression"
  const detail = lifecycleDetail(conversationId, 2)
  const memories = [
    Memory.reconstruct({
      id: "mem-regression",
      conversationId,
      actor: "Lyra",
      title: "El dragón escupe fuego",
      description: "Una promesa antigua en el bosque.",
      priority: 8,
      type: "fact",
      createdBy: "assistant",
      updatedBy: "system",
      createdAt: now,
      updatedAt: now,
    }),
  ]
  return baseFixture("memory selection is unchanged with message RAG enabled", conversationId, {
    archivedMessages: [detail],
    memories,
    query: "El wyrm exhala llamas sobre la arboleda.",
    relevantMessageIds: [detail.id],
    irrelevantMessageIds: [],
  })
})()

export const messageRagEvalFixtures: MessageRagEvalFixture[] = [
  paraphraseFixture,
  falseProximityFixture,
  budgetFixture,
  dedupFixture,
  lifecycleFixture,
  targetChangeFixture,
  capFixture,
  noSummaryFixture,
  privacyFixture,
  memoryRegressionFixture,
]
