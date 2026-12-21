export class DomainError extends Error {
  details?: Record<string, unknown>

  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode = 422,
  ) {
    super(message)
    this.name = "DomainError"
  }
}

export class NotFoundError extends DomainError {
  constructor(code: string, message: string) {
    super(code, message, 404)
    this.name = "NotFoundError"
  }
}

export class CharacterNotFoundError extends NotFoundError {
  constructor(id: string) {
    super("CHARACTER_NOT_FOUND", `Character with id '${id}' not found.`)
    this.name = "CharacterNotFoundError"
  }
}

export class CharacterVersionNotFoundError extends NotFoundError {
  constructor(id: string) {
    super("CHARACTER_VERSION_NOT_FOUND", `Character version with id '${id}' not found.`)
    this.name = "CharacterVersionNotFoundError"
  }
}

export class PlayerCharacterNotFoundError extends NotFoundError {
  constructor(id: string) {
    super("PLAYER_CHARACTER_NOT_FOUND", `Player character with id '${id}' not found.`)
    this.name = "PlayerCharacterNotFoundError"
  }
}

export class NoChangesDetectedError extends DomainError {
  constructor(message = "No changes detected for the character.") {
    super("NO_CHANGES_DETECTED", message)
    this.name = "NoChangesDetectedError"
  }
}

export class CharacterValidationError extends DomainError {
  constructor(message: string) {
    super("CHARACTER_VALIDATION_ERROR", message)
    this.name = "CharacterValidationError"
  }
}

export class LorebookValidationError extends DomainError {
  constructor(message: string) {
    super("LOREBOOK_VALIDATION_ERROR", message, 400)
    this.name = "LorebookValidationError"
  }
}

export class ConversationNotFoundError extends NotFoundError {
  constructor(id: string) {
    super("CONVERSATION_NOT_FOUND", `Conversation with id '${id}' not found.`)
    this.name = "ConversationNotFoundError"
  }
}

export class MessageNotFoundError extends NotFoundError {
  constructor(id: string) {
    super("MESSAGE_NOT_FOUND", `Message with id '${id}' not found.`)
    this.name = "MessageNotFoundError"
  }
}

export class ProviderUnavailableError extends DomainError {
  constructor(message = "The provider is not available.") {
    super("PROVIDER_CONNECTION_FAILED", message, 502)
    this.name = "ProviderUnavailableError"
  }
}

export class InvalidVersionForCharacterError extends DomainError {
  constructor(versionId: string, characterId: string) {
    super(
      "INVALID_VERSION_FOR_CHARACTER",
      `Version '${versionId}' does not belong to character '${characterId}'.`,
    )
    this.name = "InvalidVersionForCharacterError"
  }
}

export class CharacterAssetNotFoundError extends NotFoundError {
  constructor(id: string) {
    super("CHARACTER_ASSET_NOT_FOUND", `Character asset with id '${id}' not found.`)
    this.name = "CharacterAssetNotFoundError"
  }
}

export class CharacterAssetValidationError extends DomainError {
  constructor(message: string) {
    super("CHARACTER_ASSET_VALIDATION_ERROR", message, 400)
    this.name = "CharacterAssetValidationError"
  }
}

export class TunnelNotAvailableError extends DomainError {
  constructor() {
    super(
      "TUNNEL_NOT_AVAILABLE",
      "Tailscale is not installed on this machine.",
      409,
    )
    this.name = "TunnelNotAvailableError"
  }
}

export class TunnelNotConnectedError extends DomainError {
  constructor() {
    super(
      "TUNNEL_NOT_CONNECTED",
      "Tailscale is not running or is signed out on this machine.",
      409,
    )
    this.name = "TunnelNotConnectedError"
  }
}

export class TunnelCommandError extends DomainError {
  constructor(message: string) {
    super("TUNNEL_COMMAND_FAILED", message, 502)
    this.name = "TunnelCommandError"
  }
}

export class TunnelServeNotEnabledError extends DomainError {
  constructor(consentUrl: string) {
    super(
      "TUNNEL_SERVE_NOT_ENABLED",
      `Tailscale Serve is not enabled on this tailnet. Enable it at ${consentUrl}`,
      409,
    )
    this.name = "TunnelServeNotEnabledError"
  }
}

export class LanPortInUseError extends DomainError {
  constructor(port: number) {
    super("LAN_PORT_IN_USE", `Port ${port} is already in use.`, 409)
    this.name = "LanPortInUseError"
  }
}

export class LanAccessError extends DomainError {
  constructor(message: string) {
    super("LAN_ACCESS_FAILED", message, 502)
    this.name = "LanAccessError"
  }
}

export class UpdateNotARepoError extends DomainError {
  constructor() {
    super(
      "UPDATE_NOT_A_REPO",
      "The app is not running from a git checkout.",
      409,
    )
    this.name = "UpdateNotARepoError"
  }
}

export class UpdateDirtyWorktreeError extends DomainError {
  constructor() {
    super(
      "UPDATE_DIRTY_WORKTREE",
      "The working tree has local changes; commit or stash them first.",
      409,
    )
    this.name = "UpdateDirtyWorktreeError"
  }
}

export class UpdateFailedError extends DomainError {
  constructor(message: string) {
    super("UPDATE_FAILED", message, 502)
    this.name = "UpdateFailedError"
  }
}

/**
 * The configured embedding provider cannot produce vectors right now. Internal
 * only: retrieval and best-effort indexing downgrade to the lexical path and
 * never surface this to the user.
 */
export class EmbeddingUnavailableError extends DomainError {
  constructor(message = "The embedding provider is not available.") {
    super("EMBEDDING_UNAVAILABLE", message, 503)
    this.name = "EmbeddingUnavailableError"
  }
}

export type EmbeddingProviderErrorKind =
  | "transient"
  | "invalid-response"
  | "permanent"

export class EmbeddingProviderError extends DomainError {
  constructor(
    public readonly kind: EmbeddingProviderErrorKind,
    message: string,
    public readonly httpStatus: number | null = null,
  ) {
    super("EMBEDDING_PROVIDER_ERROR", message, 502)
    this.name = "EmbeddingProviderError"
  }
}

export class RemoteReindexConfirmationRequiredError extends DomainError {
  constructor(public readonly pendingMemories: number) {
    super(
      "REMOTE_REINDEX_CONFIRMATION_REQUIRED",
      "Switching to a remote embedding target requires confirmation.",
      409,
    )
    this.name = "RemoteReindexConfirmationRequiredError"
    this.details = { pendingMemories }
  }
}

export class RemoteMessageRagConfirmationRequiredError extends DomainError {
  constructor(public readonly pendingMessages: number) {
    super(
      "REMOTE_MESSAGE_RAG_CONFIRMATION_REQUIRED",
      "Indexing messages on a remote embedding target requires confirmation.",
      409,
    )
    this.name = "RemoteMessageRagConfirmationRequiredError"
    this.details = { pendingMessages }
  }
}
