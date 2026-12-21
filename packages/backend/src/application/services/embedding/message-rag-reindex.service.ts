import type {
  EmbeddingReindexErrorCode,
  EmbeddingReindexTargetDTO,
  MessageRagReindexStateDTO,
  ReindexMessageRagResultDTO,
} from "@workspace/shared/types/embedding"

import type { Logger } from "../../../domain/ports/logger.port"
import type { SettingsRepository } from "../../../domain/ports/settings.repository"
import type { ReindexMessageRagUseCase } from "../../use-cases/memory/reindex-message-rag.use-case"

import type { EmbeddingRuntimeConfig } from "./embedding-config"
import { isProviderId } from "./embedding-config"
import {
  createIdleMessageRagReindexState,
  isValidMessageRagReindexStateJson,
  MESSAGE_RAG_REINDEX_STATE_KEY,
  parseMessageRagReindexState,
  serializeMessageRagReindexState,
} from "./message-rag-reindex-state"

export interface MessageRagReindexServiceDeps {
  reindex: Pick<ReindexMessageRagUseCase, "execute">
  settings: SettingsRepository
  logger: Logger
  resolveConfig: () => Promise<EmbeddingRuntimeConfig | null>
  /** Effective message-RAG opt-in; absent treats the feature as enabled. */
  resolveEnabled?: () => Promise<boolean>
}

const EMPTY_RESULT: ReindexMessageRagResultDTO = {
  indexed: 0,
  missing: 0,
  failed: 0,
}

/**
 * Single-flight coordinator for the background message RAG reindex.
 *
 * Mirrors the memory embedding reindex scheduler with its own state key: a run
 * never overlaps another, `schedule()` starts one or marks a rerun, and
 * cancellation happens between batches through the use case's `shouldStop`.
 */
export class MessageRagReindexService {
  private activeRun: Promise<ReindexMessageRagResultDTO> | null = null
  private rerunRequested = false
  private stopRequested = false
  private cancelled = false

  constructor(
    private readonly deps: MessageRagReindexServiceDeps,
  ) {}

  /** Fire-and-forget entry point used by the configuration callback. */
  schedule(): void {
    if (this.activeRun) {
      this.rerunRequested = true
      this.stopRequested = true
      return
    }
    // Defer the first iteration to the check phase so the triggering request
    // reads the persisted `pending` state before the run writes `running`.
    void this.startLoop(null, false, true).catch(() => {})
  }

  /** Stops an in-flight run and leaves the persisted state idle. */
  cancel(): void {
    this.cancelled = true
    this.stopRequested = true
    this.rerunRequested = false
    void this.writeState(createIdleMessageRagReindexState())
  }

  /** Resolves when there is no active run and no pending rerun. */
  async whenIdle(): Promise<void> {
    const run = this.activeRun
    if (!run) return
    await run.then(
      () => undefined,
      () => undefined,
    )
  }

  /**
   * Manual trigger. It shares the active run when one exists and waits for any
   * rerun queued while it was running, returning the final result.
   */
  async runNow(): Promise<ReindexMessageRagResultDTO> {
    if (this.activeRun) return this.activeRun
    return this.startLoop(null, true)
  }

  /**
   * Resumes a run persisted as `pending`/`running`. It only schedules: the
   * returned promise resolves as soon as the run has been started.
   */
  async resumeOnStartup(): Promise<void> {
    const raw = await this.deps.settings.get(MESSAGE_RAG_REINDEX_STATE_KEY)
    if (raw === null || raw === undefined) return

    if (!isValidMessageRagReindexStateJson(raw)) {
      this.deps.logger.warn("Ignoring a corrupt message RAG reindex state")
      await this.writeState(createIdleMessageRagReindexState())
      return
    }

    const state = parseMessageRagReindexState(raw)
    if (state.status !== "pending" && state.status !== "running") return

    if (!(await this.isEnabled())) {
      await this.writeState(createIdleMessageRagReindexState())
      return
    }

    const config = await this.deps.resolveConfig()
    if (!config || !isProviderId(config.provider) || config.model === "") {
      await this.writeState(createIdleMessageRagReindexState())
      return
    }

    if (this.activeRun) {
      this.rerunRequested = true
      this.stopRequested = true
      return
    }

    const initialErrorCode =
      state.status === "running" ? "interrupted" : null
    void this.startLoop(initialErrorCode).catch(() => {})
  }

  private startLoop(
    initialErrorCode: EmbeddingReindexErrorCode | null,
    manual = false,
    deferStart = false,
  ): Promise<ReindexMessageRagResultDTO> {
    this.cancelled = false
    const run = this.runLoop(initialErrorCode, manual, deferStart)
    this.activeRun = run
    return run
  }

  private async runLoop(
    initialErrorCode: EmbeddingReindexErrorCode | null,
    manual: boolean,
    deferStart: boolean,
  ): Promise<ReindexMessageRagResultDTO> {
    let result: ReindexMessageRagResultDTO
    let errorCode = initialErrorCode
    let preserveScheduledFlags = false

    try {
      if (deferStart) {
        // Reset before yielding so a schedule() arriving during the check-phase
        // wait is preserved as a rerun request for the first iteration.
        this.rerunRequested = false
        this.stopRequested = false
        preserveScheduledFlags = true
        await new Promise<void>((resolve) => {
          setImmediate(resolve)
        })
        // A coalesced schedule must neither abort nor repeat the run that has
        // not started yet: the deferred run already reads the latest config, so
        // a rerun queued during the wait is redundant. Keep a pending cancel
        // stop request.
        if (!this.cancelled) {
          this.stopRequested = false
          this.rerunRequested = false
        }
      }

      do {
        if (!preserveScheduledFlags) {
          this.rerunRequested = false
          this.stopRequested = false
        }
        preserveScheduledFlags = false
        result = await this.executeRun(errorCode, manual)
        errorCode = null
        if (this.cancelled) break
      } while (this.rerunRequested)

      return result
    } finally {
      this.activeRun = null
    }
  }

  private async executeRun(
    initialErrorCode: EmbeddingReindexErrorCode | null,
    manual: boolean,
  ): Promise<ReindexMessageRagResultDTO> {
    if (!(await this.isEnabled())) {
      await this.writeState(createIdleMessageRagReindexState())
      return EMPTY_RESULT
    }
    const config = await this.deps.resolveConfig()
    const target = config ? this.toTarget(config) : null
    if (!config || !target) {
      await this.writeState(createIdleMessageRagReindexState())
      // A manual run keeps the contract when embeddings are disabled: the use
      // case reports how many messages have no index. It stays outside the
      // try/catch below so a real failure propagates instead of being reported
      // as a failed reindex.
      return manual ? this.deps.reindex.execute() : EMPTY_RESULT
    }

    const startedAt = new Date().toISOString()
    const startTime = Date.now()
    const startedState = this.runningState(
      target,
      startedAt,
      0,
      0,
      initialErrorCode,
    )
    await this.writeState(startedState)
    this.deps.logger.info("Message RAG reindex started", {
      provider: target.provider,
      model: target.model,
    })

    let progressWrites: Promise<void> = Promise.resolve()
    const queueProgress = (indexed: number, failed: number): void => {
      const state = this.runningState(
        target,
        startedAt,
        indexed,
        failed,
        initialErrorCode,
      )
      progressWrites = progressWrites.then(() => this.writeState(state))
    }

    try {
      const result = await this.deps.reindex.execute({
        onProgress: ({ indexed, failed }) =>
          queueProgress(indexed, failed),
        shouldStop: () => this.stopRequested,
      })
      await progressWrites

      if (this.cancelled) {
        await this.writeState(createIdleMessageRagReindexState())
        this.deps.logger.info("Message RAG reindex cancelled", {
          provider: target.provider,
          model: target.model,
          indexed: result.indexed,
          failed: result.failed,
        })
        return result
      }

      const errorCode =
        result.indexed === 0 && result.failed > 0
          ? "provider-unavailable"
          : null
      const finishedAt = new Date().toISOString()
      await this.writeState({
        status: "completed",
        target,
        startedAt,
        finishedAt,
        indexed: result.indexed,
        failed: result.failed,
        missing: result.missing,
        errorCode,
        ...(result.limitReached ? { limitReached: true } : {}),
      })
      this.deps.logger.info("Message RAG reindex completed", {
        provider: target.provider,
        model: target.model,
        indexed: result.indexed,
        failed: result.failed,
        missing: result.missing,
        durationMs: Date.now() - startTime,
      })
      return result
    } catch (error) {
      await progressWrites
      if (this.cancelled) {
        await this.writeState(createIdleMessageRagReindexState())
        return EMPTY_RESULT
      }
      const finishedAt = new Date().toISOString()
      await this.writeState({
        status: "failed",
        target,
        startedAt,
        finishedAt,
        indexed: 0,
        failed: 0,
        missing: null,
        errorCode: "unknown",
      })
      // Never pass the raw error: pino serializes its message and stack,
      // which may echo message text or provider payloads.
      this.deps.logger.error(
        "Message RAG reindex failed",
        undefined,
        {
          provider: target.provider,
          model: target.model,
          errorClass: error instanceof Error ? error.name : "Error",
        },
      )
      return EMPTY_RESULT
    }
  }

  private runningState(
    target: EmbeddingReindexTargetDTO,
    startedAt: string,
    indexed: number,
    failed: number,
    errorCode: EmbeddingReindexErrorCode | null,
  ): MessageRagReindexStateDTO {
    return {
      status: "running",
      target,
      startedAt,
      finishedAt: null,
      indexed,
      failed,
      missing: null,
      errorCode,
    }
  }

  private toTarget(
    config: EmbeddingRuntimeConfig,
  ): EmbeddingReindexTargetDTO | null {
    if (!isProviderId(config.provider) || config.model === "") return null
    return {
      provider: config.provider,
      providerInstanceId: config.providerInstanceId,
      model: config.model,
    }
  }

  private async isEnabled(): Promise<boolean> {
    if (!this.deps.resolveEnabled) return true
    try {
      return await this.deps.resolveEnabled()
    } catch {
      return false
    }
  }

  private async writeState(state: MessageRagReindexStateDTO): Promise<void> {
    await this.deps.settings.set(
      MESSAGE_RAG_REINDEX_STATE_KEY,
      serializeMessageRagReindexState(state),
    )
  }
}
