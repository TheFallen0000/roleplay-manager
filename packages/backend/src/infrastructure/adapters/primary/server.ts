import cors from "cors"
import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from "express"
import helmet from "helmet"
import { resolve } from "node:path"
import pinoHttp from "pino-http"

import type { AppContainer } from "../../../containers/app-container"
import { buildApiOriginGuard } from "./middlewares/api-origin-guard"
import { buildErrorHandler } from "./middlewares/error-handler"
import { buildCharacterRouter } from "./routes/character.routes"
import { buildSillyTavernCardRouter } from "./routes/sillytavern-card.routes"
import { buildLorebookRouter } from "./routes/lorebook.routes"
import { buildLorebooksRouter } from "./routes/lorebooks.routes"
import { buildPlayerCharacterRouter } from "./routes/player-character.routes"
import { buildConversationRouter } from "./routes/conversation.routes"
import { buildHealthRouter } from "./routes/health.routes"
import { buildProviderRouter } from "./routes/provider.routes"
import { buildSettingsRouter } from "./routes/settings.routes"
import { buildSettingsEmbeddingRouter } from "./routes/settings-embedding.routes"
import { buildProviderInstanceRouter } from "./routes/provider-instance.routes"
import { buildMemoryRouter } from "./routes/memory.routes"
import { buildContextRouter } from "./routes/context.routes"
import { buildSummaryRouter } from "./routes/summary.routes"
import { buildTunnelRouter } from "./routes/tunnel.routes"
import { buildLanRouter } from "./routes/lan.routes"
import { buildPhoneAccessRouter } from "./routes/phone-access.routes"
import { buildLogsRouter } from "./routes/logs.routes"
import { buildPhoneAccessActivityMiddleware } from "./middlewares/phone-access-activity"
import { buildUpdateRouter } from "./routes/update.routes"

export interface BuildServerOptions {
  container: AppContainer
  corsOrigin: string
  /**
   * Optional Astro handler (built in `middleware` mode) that serves the app
   * (pages and assets) in the same process. Mounted after the `/api` routers,
   * so the API always wins and API errors still reach the error handler.
   */
  webHandler?: WebHandler
  /**
   * Optional folder with the frontend's static build (`dist/client`). In
   * middleware mode Astro does not serve it, so the host must.
   */
  clientDir?: string
}

export type WebHandler = (
  req: Request,
  res: Response,
  next: NextFunction,
) => void

export const buildServer = ({
  container,
  corsOrigin,
  webHandler,
  clientDir,
}: BuildServerOptions): Express => {
  const { logger, pino } = container
  const app = express()

  app.disable("x-powered-by")
  // Express 5 defaults to the simple query parser; no route needs nested query
  // objects, so keep it instead of restoring the Express 4 extended parser.
  app.set("query parser", "simple")
  app.use(
    helmet({
      // Astro emits a hashed CSP meta tag per page; a second full policy here
      // would be combined by the browser and could block the app.
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      frameguard: { action: "deny" },
      referrerPolicy: { policy: "no-referrer" },
    }),
  )
  app.use((_req, res, next) => {
    res.setHeader("Content-Security-Policy", "frame-ancestors 'none'")
    res.setHeader(
      "Permissions-Policy",
      "camera=(), microphone=(), geolocation=()",
    )
    next()
  })
  app.use("/api", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store")
    next()
  })
  app.use("/api", buildApiOriginGuard(corsOrigin))

  app.use("/api/characters/imports", express.json({ limit: "25mb" }))

  // Card and lorebook payloads carry whole card images as base64, so they need
  // a larger parser. These mounts must run before the global 1 MB parser below;
  // otherwise it consumes the body first and rejects large PNG payloads.
  const cardJsonParser = express.json({ limit: "15mb" })
  app.use("/api/characters/cards", cardJsonParser)
  app.use("/api/characters/:id/cards", cardJsonParser)
  app.use("/api/lorebooks", cardJsonParser)
  app.use("/api/characters/:id/lorebook", cardJsonParser)

  app.use(express.json({ limit: "1mb" }))
  app.use(
    cors({
      origin: corsOrigin,
      credentials: true,
    }),
  )

  app.use(
    pinoHttp({
      logger: pino,
      customLogLevel: (_req, res, err) => {
        if (err) return "error"
        if (res.statusCode >= 500) return "error"
        if (res.statusCode >= 400) return "warn"
        return "info"
      },
      customSuccessMessage: (req, res) =>
        `${req.method} ${req.url} ${res.statusCode}`,
      customErrorMessage: (req, res, err) =>
        `${req.method} ${req.url} ${res.statusCode} ${err.message}`,
    }),
  )

  // Remote (phone) requests feed the idle watchdog before they are served.
  app.use(buildPhoneAccessActivityMiddleware(container.phoneAccessActivity))

  // In `middleware` mode Astro does not serve its static build; the host does.
  if (clientDir) {
    app.use(
      express.static(resolve(clientDir), { index: false, maxAge: "1h" }),
    )
  }

  app.use("/api", buildHealthRouter(container.healthCheck))
  app.use("/api", buildProviderRouter(container))
  app.use(
    "/api/settings",
    buildSettingsRouter({
      getDefaultProvider: container.getDefaultProvider,
      configureDefaultProvider: container.configureDefaultProvider,
      setProviderModel: container.setProviderModel,
      settings: container.settings,
    }),
  )
  app.use(
    "/api/settings",
    buildSettingsEmbeddingRouter({
      getEmbeddingConfig: container.getEmbeddingConfig,
      configureEmbedding: container.configureEmbedding,
      embeddingReindex: container.memoryEmbeddingReindex,
      messageRagReindex: container.messageRagReindex,
    }),
  )
  app.use("/api", buildProviderInstanceRouter(container))

  // Card/lorebook routers are mounted before `/characters/:id` so `cards` and
  // `lorebook` are never captured as an id.
  app.use("/api", buildSillyTavernCardRouter(container))
  app.use("/api", buildLorebookRouter(container))
  app.use(
    "/api",
    buildLorebooksRouter({
      listLorebooks: container.listLorebooks,
      getLorebookById: container.getLorebookById,
      listLorebookVersions: container.listLorebookVersions,
      getLorebookVersion: container.getLorebookVersion,
      createLorebook: container.createLorebook,
      updateLorebook: container.updateLorebookById,
      exportLorebook: container.exportLorebook,
      softDeleteLorebook: container.softDeleteLorebook,
      restoreLorebookVersion: container.restoreLorebookVersion,
      getLorebookUsage: container.getLorebookUsage,
      linkLorebook: container.linkLorebook,
      importLorebookPreview: container.importLorebookPreview,
      importLorebookStandalone: container.importLorebookStandalone,
    }),
  )
  app.use("/api", buildCharacterRouter(container))
  app.use("/api", buildPlayerCharacterRouter(container))
  app.use(
    "/api",
    buildConversationRouter({
      logger: container.logger,
      createConversation: container.createConversation,
      branchConversation: container.branchConversation,
      getConversation: container.getConversation,
      listConversationMessages: container.listConversationMessages,
      listConversations: container.listConversations,
      sendMessage: container.sendMessage,
      editMessage: container.editMessage,
      deleteMessage: container.deleteMessage,
      regenerateReply: container.regenerateReply,
      rewindConversation: container.rewindConversation,
      continueConversation: container.continueConversation,
      generateConversationTitle: container.generateConversationTitle,
      conversationRepository: container.conversationRepository,
      cycleAlternative: container.cycleAlternative,
      updateConversationSettings: container.updateConversationSettings,
      uploadConversationCustomImage: container.uploadConversationCustomImage,
      maxProfileImageBytes: container.maxProfileImageBytes,
    }),
  )
  app.use(
    "/api",
    buildMemoryRouter({
      listMemories: container.listMemories,
      createMemory: container.createMemory,
      updateMemory: container.updateMemory,
      deleteMemory: container.deleteMemory,
      listProposals: container.listProposals,
      applyMemoryChanges: container.applyMemoryChanges,
      applyAllMemoryChanges: container.applyAllMemoryChanges,
      decayMemories: container.decayMemories,
    }),
  )
  app.use(
    "/api",
    buildContextRouter({
      getPromptContext: container.getPromptContext,
    }),
  )
  app.use(
    "/api",
    buildSummaryRouter({
      listSummaries: container.listSummaries,
      compactConversation: container.compactConversation,
      updateSummary: container.updateSummary,
      deleteSummary: container.deleteSummary,
      generateConversationTitle: container.generateConversationTitle,
      logger: container.logger,
    }),
  )
  app.use(
    "/api",
    buildTunnelRouter({
      getTunnelStatus: container.getTunnelStatus,
      enableTunnel: container.enableTunnel,
      disableTunnel: container.disableTunnel,
    }),
  )
  app.use(
    "/api",
    buildLanRouter({
      getLanStatus: container.getLanStatus,
      enableLanAccess: container.enableLanAccess,
      disableLanAccess: container.disableLanAccess,
    }),
  )
  app.use(
    "/api",
    buildPhoneAccessRouter({
      getPhoneAccessPreferences: container.getPhoneAccessPreferences,
      updatePhoneAccessPreferences: container.updatePhoneAccessPreferences,
      getPhoneAccessNotice: container.getPhoneAccessNotice,
    }),
  )
  app.use(
    "/api",
    buildLogsRouter({
      getRecentLogs: container.getRecentLogs,
      listLogFiles: container.listLogFiles,
    }),
  )
  app.use(
    "/api",
    buildUpdateRouter({
      getUpdateStatus: container.getUpdateStatus,
      checkUpdates: container.checkUpdates,
      applyUpdate: container.applyUpdate,
      rollbackUpdate: container.rollbackUpdate,
      createBackup: container.createBackup,
      restartApp: container.restartApp,
    }),
  )

  // Unknown API paths must stay JSON: without this, Astro would return its
  // HTML 404 to API clients.
  app.use("/api", (_req, res) => {
    res.status(404).json({
      error: {
        code: "NOT_FOUND",
        message: "API route not found.",
      },
    })
  })

  // The Astro handler (pages + assets) goes last: `/api` always wins and API
  // errors still reach the error handler below.
  if (webHandler) {
    app.use(webHandler)
  }

  app.use(buildErrorHandler(logger))

  return app
}
