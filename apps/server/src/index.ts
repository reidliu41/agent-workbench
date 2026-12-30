import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import websocket from "@fastify/websocket";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants, createReadStream, existsSync, readFileSync } from "node:fs";
import { access, open, readFile, readdir, realpath, stat } from "node:fs/promises";
import { createRequire as createModuleRequire } from "node:module";
import { homedir, networkInterfaces } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { IPty } from "node-pty";

type NodePtyModule = typeof import("node-pty");
let cachedNodePty: NodePtyModule | undefined;

function loadNodePty(): NodePtyModule {
  if (cachedNodePty) return cachedNodePty;
  const req = createModuleRequire(import.meta.url);
  cachedNodePty = req("node-pty") as NodePtyModule;
  return cachedNodePty;
}
import headless from "@xterm/headless";
import serialize from "@xterm/addon-serialize";
import { codexResumeArgs } from "./codexTerminal.js";
import { CodexHistoryBridge } from "./codexHistoryBridge.js";
import { socketTickets } from "./socketTickets.js";
import { trackMouseEncoding } from "./terminalMouseEncoding.js";
import { ShellInputrc } from "./shellInputrc.js";
import { inspectSelectionShell } from "./shellSelection.js";
import { ShellPromptReadiness } from "./shellPrompt.js";
import { ShellLayouts } from "./shellLayouts.js";
import { shellLeaves, type ShellChange, type ShellResult } from "@agent-workbench/protocol";
import { SHELL_SELECTION_LIMIT, type ShellSelectionTarget, type RunShellSelectionRequest } from "@agent-workbench/protocol";
import { codexBrowserEnvironment } from "./codexBrowserEnvironment.js";
import { registerPullRequests } from "./pullRequests.js";
import { SessionHandoffs } from "./sessionHandoffs.js";
import { NativeSkillLibrary } from "./skillLibrary.js";
import { registerBackups, type BackupState } from "./backups.js";
import { registerCaptures } from "./captures.js";
import { registerStudyNotes } from "./studyNotes.js";
import { ActivityCenter } from "./activityCenter.js";
import { AgentActivity } from "./agentActivity.js";
import { attachBrainstormActivity } from "./brainstormActivity.js";
import { SKILL_CONTENT_LIMIT, SKILL_NAME_PATTERN, type DeleteSkillRequest, type SaveSkillRequest } from "@agent-workbench/protocol";
import type { HandoffBackendId, HandoffFields } from "@agent-workbench/protocol";
import type { Terminal as HeadlessTerminal } from "@xterm/headless";
import type { SerializeAddon } from "@xterm/addon-serialize";
import { SessionGraphError, PROMPT_TITLE_LIMIT, PROMPT_CONTENT_LIMIT, PROMPT_CONTROL_PATTERN, SESSION_ICONS, TERMINAL_SCROLLBACK, TERMINAL_THEME } from "@agent-workbench/protocol";
import { codexAnswerLines, CodexTurnActivity, EventBus, captureTaskScope, GitClient, HERMES_SESSION_ID, hermesSessionResumeArgs, OPENCODE_SESSION_ID, prepareSessionDirectory, validateHermesProfile, WorkbenchOrchestrator, createLocalToken, createWorkbenchStore, extractToken, mapSessionFileOpenError, openCodeSessionWorking, readSessionQuestions, sanitizedChildEnv, tokenMatches, validateAgentSessionId } from "@agent-workbench/core";
import { ClaudeTerminalBackend, CodexTerminalBackend, CopilotTerminalBackend, GeminiAcpBackend, GeminiBackend, GenericPtyBackend, HermesTerminalBackend, OpenCodeTerminalBackend, QwenTerminalBackend } from "@agent-workbench/adapters";
import type {
  ActivityAction,
  ClientMessage,
  SavePromptRequest,
  SaveShellCommandRequest,
  UpdateSessionGraphRequest,
  AddProjectChangesRequest,
  ApplySessionRequest,
  CommitProjectRequest,
  CreateBranchRequest,
  CreateProjectRequest,
  CreatePullRequestRequest,
  CreateSessionDirectoryRequest,
  CreateSessionBranchRequest,
  CreateSessionSnapshotRequest,
  CreateSessionRequest,
  CreateTaskRequest,
  DeleteProjectResponse,
  DeliveryTargetResponse,
  DirectoryBrowserResponse,
  GeminiProjectSession,
  ImportGeminiSessionRequest,
  ImportNativeCliSessionRequest,
  NativeCliBackendId,
  NativeCliProjectSession,
  NativeCliSession,
  MoveSessionBoardRequest,
  UpdateSessionCustomizationRequest,
  OpenNativeCliSessionRequest,
  RenameSessionRequest,
  RespondApprovalRequest,
  RuntimeConfigResponse,
  SessionFileContentResponse,
  SessionSnapshotPatchResponse,
  SessionTreeEntry,
  SendSessionMessageRequest,
  ServerMessage,
  SessionActivity,
  SetSessionModeRequest,
  SlashCommandInfo,
  SystemDoctorResponse,
  Task,
  ProjectBranchListResponse,
  UpdateProjectRequest,
  UpdateSessionRequest,
  UpdateSessionBranchRequest,
  UpdateSessionSnapshotRequest,
  UpdateSessionFileRequest,
  UploadSessionImageRequest,
  UploadSessionImageResponse,
} from "@agent-workbench/protocol";
export { readStudyNote, writeStudyNote } from "./studyNotes.js";

function resolveServerVersion(): string {
  let current = dirname(fileURLToPath(import.meta.url));
  let fallbackVersion: string | undefined;
  for (let depth = 0; depth < 8; depth += 1) {
    const packagePath = join(current, "package.json");
    if (existsSync(packagePath)) {
      try {
        const parsed = JSON.parse(readFileSync(packagePath, "utf8")) as { name?: unknown; version?: unknown };
        if (parsed.name === "@agent-workbench/cli" && typeof parsed.version === "string" && parsed.version.trim()) {
          return parsed.version.trim();
        }
        if (parsed.name === "@agent-workbench/server" && typeof parsed.version === "string" && parsed.version.trim()) {
          fallbackVersion ??= parsed.version.trim();
        }
      } catch {
        // Continue walking up if a candidate manifest cannot be parsed.
      }
    }
    const parent = dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return fallbackVersion ?? "0.0.0";
}

export const SERVER_VERSION = resolveServerVersion();

function badRequestError(message: string): Error & { statusCode: number; code: string } {
  return Object.assign(new Error(message), { statusCode: 400, code: "BAD_REQUEST" });
}

function validateNativeSessionOpenInput(body: unknown): void {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw badRequestError("Missing required field: backendId");
  }
  const input = body as Record<string, unknown>;
  if (typeof input.backendId !== "string" || !input.backendId.trim()) {
    throw badRequestError("Missing required field: backendId");
  }
  if (input.cwd !== undefined && typeof input.cwd !== "string") {
    throw badRequestError("Invalid cwd.");
  }
  if (input.sessionId !== undefined && typeof input.sessionId !== "string") {
    throw badRequestError("Invalid sessionId.");
  }
  if (input.taskId !== undefined && typeof input.taskId !== "string") {
    throw badRequestError("Invalid taskId.");
  }
  if (input.createCwd !== undefined && typeof input.createCwd !== "boolean") {
    throw badRequestError("Invalid session folder creation flag.");
  }
  if (input.profile !== undefined) {
    validateHermesProfile(input.profile);
  }
}

export interface ServerOptions {
  host?: string;
  port?: number;
  token?: string;
  storePath?: string;
  worktreeRoot?: string;
  logger?: boolean;
  skillHome?: string;
}

export interface StartedServer {
  app: FastifyInstance;
  host: string;
  port: number;
  token: string;
  url: string;
  urls: {
    local: string[];
    network: string[];
    all: string[];
  };
}

export function redactTokenFromUrl(url: string): string {
  return url.replace(/([?&]token=)[^&#]*/gi, "$1[REDACTED]");
}

export const workbenchLoggerOptions = {
  redact: {
    paths: [
      "req.headers.authorization",
      "req.headers.cookie",
      "req.headers.referer",
      'req.headers["proxy-authorization"]',
      'res.headers["set-cookie"]',
    ],
    censor: "[REDACTED]",
  },
  serializers: {
    req(request: FastifyRequest) {
      return {
        id: request.id,
        method: request.method,
        url: redactTokenFromUrl(request.url),
        host: request.headers.host,
        remoteAddress: request.ip,
        remotePort: request.socket?.remotePort,
      };
    },
  },
};

// Session state lives for the lifetime of the host. Only the HTTP routes and
// handlers for newly connected sockets change during a managed restart.
export async function createSessionHost(options: ServerOptions = {}) {
  const worktreeRoot = options.worktreeRoot ?? process.env.AGENT_WORKBENCH_WORKTREE_ROOT ?? join(homedir(), ".agent-workbench", "worktrees");
  const eventBus = new EventBus();
  const store = createWorkbenchStore(options.storePath ?? process.env.AGENT_WORKBENCH_STORE_PATH);
  const orchestrator = new WorkbenchOrchestrator({
    store,
    git: new GitClient(),
    eventBus,
    backends: [new GeminiAcpBackend(), new GeminiBackend(), new CodexTerminalBackend(), new ClaudeTerminalBackend(), new OpenCodeTerminalBackend(), new HermesTerminalBackend(), new QwenTerminalBackend(), new CopilotTerminalBackend(), new GenericPtyBackend()],
    worktreeRoot,
  });
  await orchestrator.init();
  const skills = new NativeSkillLibrary(options.skillHome);
  const center = new ActivityCenter(store.path + ".activity.json");
  const terminals = new TerminalManager(orchestrator, center);
  const handoffs = new SessionHandoffs(store, orchestrator, (id) => terminals.ensureClaudeHandoffTarget(id));
  await Promise.all([handoffs.init(), center.init()]);
  // Brainstorm Mix is the local multi-participant runner. Upstream MixRooms
  // P2P lifecycle hooks are intentionally absent from this build.
  const brainstormActivity = attachBrainstormActivity({
    eventBus,
    center,
    listTasks: () => store.listTasks(),
  });
  await brainstormActivity.seed();
  const backups: BackupState = { busy: false, activitySnapshot: () => center.snapshot() };
  const handoffTimer = setInterval(() => { void handoffs.observeReplies().catch(() => undefined); }, 5000);
  handoffTimer.unref();
  let closed = false;
  return {
    worktreeRoot,
    eventBus,
    store,
    orchestrator,
    skills,
    center,
    brainstormActivity,
    terminals,
    handoffs,
    backups,
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(handoffTimer);
      brainstormActivity.stop();
      await terminals.close();
      await center.close();
    },
  };
}

export async function createWorkbenchServer(options: ServerOptions = {}): Promise<StartedServer> {
  const host = options.host ?? process.env.AGENT_WORKBENCH_HOST ?? "127.0.0.1";
  const port = options.port ?? numberFromEnv("AGENT_WORKBENCH_PORT", 3030);
  const token = options.token ?? process.env.AGENT_WORKBENCH_TOKEN ?? createLocalToken();
  const sessions = await createSessionHost(options);
  let app: FastifyInstance | undefined;
  try {
    const prepared = await prepareGateway(sessions, { ...options, host, port, token }, false);
    app = prepared.app;
    app.addHook("onClose", () => sessions.close());
    prepared.activate();
    await app.listen({ host, port });
    const urls = createAccessUrls(host, port, token);
    return {
      app,
      host,
      port,
      token,
      url: urls.network[0] ?? urls.local[0] ?? `http://${formatUrlHost(host)}:${port}/?token=${encodeURIComponent(token)}`,
      urls,
    };
  } catch (error) {
    await app?.close().catch(() => undefined);
    await sessions.close().catch(() => undefined);
    throw error;
  }
}

export async function prepareGateway(
  sessions: Awaited<ReturnType<typeof createSessionHost>>,
  options: ServerOptions & { host: string; port: number; token: string },
  managed: boolean,
) {
  const { host, port, token } = options;
  const { worktreeRoot, eventBus, store, orchestrator, skills, center, brainstormActivity, terminals, handoffs, backups } = sessions;
  const loggerEnabled = options.logger ?? process.env.AGENT_WORKBENCH_LOGGER === "1";
  // Fastify's default AJV `removeAdditional: true` silently strips unknown fields, defeating
  // every `additionalProperties: false` schema; strict validation must fail closed with 400.
  const app = Fastify({
    logger: loggerEnabled ? workbenchLoggerOptions : false,
    ajv: { customOptions: { removeAdditional: false } },
  });
  const tickets = socketTickets();
  // Distinct close reasons keep the browser console actionable and let the
  // security smoke verify each check independently.
  function socketDenial(request: FastifyRequest): string | undefined {
    if (!isAllowedHost(request.headers.host, host)) {
      return "Forbidden host";
    }
    const origin = request.headers.origin;
    if (origin && !isAllowedOrigin(origin, request.headers.host, host)) return "Forbidden origin";
    const protocols = request.headers["sec-websocket-protocol"];
    if (protocols !== undefined) return tickets.consume(request.url, protocols) ? undefined : "Unauthorized";
    // Existing tabs and non-browser clients can reconnect during an upgrade.
    const query = request.query as { token?: string };
    return tokenMatches(extractToken({
      authorization: request.headers.authorization, queryToken: query.token,
    }), token) ? undefined : "Unauthorized";
  }
  await app.register(websocket, {
    options: {
      maxPayload: 256 * 1024,
      perMessageDeflate: false,
      // A retired router must never close established terminal and approval sockets.
      ...(managed ? { clientTracking: false } : {}),
    },
  });


  app.setErrorHandler((error, request, reply) => {
    const normalized = normalizeApiError(error);
    if (normalized.statusCode >= 500) request.log.error({ err: error }, "Request failed");
    reply.code(normalized.statusCode).send(normalized);
  });

  app.addHook("onSend", async (_request, reply) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("x-frame-options", "DENY");
    reply.header("referrer-policy", "no-referrer");
    if (!reply.getHeader("content-security-policy")) {
      reply.header(
        "content-security-policy",
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
      );
    }
  });

  app.addHook("preHandler", async (request, reply) => {
    const pathname = request.url.split("?")[0];
    if (pathname === "/api/health") {
      return;
    }
    if (pathname === "/ws") {
      return;
    }
    if (!request.url.startsWith("/api/")) {
      return;
    }
    await requireToken(request, reply, token, host);
  });

  app.post("/api/ws-ticket", { bodyLimit: 2048 }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    // The shared preHandler validates the bearer and Origin. This endpoint
    // never accepts the legacy query parameter as its credential.
    if (!request.headers.authorization) return reply.code(401).send({ error: "Unauthorized." });
    const ticket = tickets.issue((request.body as { target?: unknown } | undefined)?.target);
    if (!ticket) return reply.code(400).send({ error: "Invalid WebSocket destination." });
    return { ticket };
  });

  app.get("/api/health", async () => ({
    ok: true,
    version: SERVER_VERSION,
    features: { nativeSkills: 1, nativeSkillDeletion: 1, sessionActivity: 1, activityCenter: 1, shellCommands: 1, shellPanes: terminals.shellLayouts ? 1 : undefined, nativeOpenCode: 1, nativeHermes: 1, capture: 1, studyNotes: 1, backups: 1 },
  }));

  app.get("/api/storage/status", async () => store.health());

  app.patch("/api/activity", {
    bodyLimit: 4096,
    schema: { body: {
      type: "object", required: ["action"], additionalProperties: false,
      properties: {
        action: { type: "string", enum: ["readAll", "read", "unread", "mute", "unmute"] },
        id: { type: "string", pattern: "^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$" },
      },
    } },
  }, async (request, reply) => {
    const input = request.body as ActivityAction;
    if (input.action !== "readAll" && !input.id) return reply.code(400).send({ message: "Select an activity." });
    center.apply(input);
    reply.header("cache-control", "private, no-store");
    return { ok: true };
  });

  app.get("/api/slash-commands", async (): Promise<SlashCommandInfo[]> => orchestrator.listNativeSlashCommands());

  app.get("/api/runtime/config", async (): Promise<RuntimeConfigResponse> => ({
    backendCommands: [
      {
        command: process.env.GEMINI_CLI_COMMAND ?? "gemini",
        envVar: "GEMINI_CLI_COMMAND",
        id: "gemini-acp",
        label: "Gemini CLI ACP",
      },
      {
        command: process.env.GEMINI_CLI_COMMAND ?? "gemini",
        envVar: "GEMINI_CLI_COMMAND",
        id: "gemini",
        label: "Gemini CLI one-shot",
      },
      {
        command: process.env.CODEX_CLI_COMMAND ?? "codex",
        envVar: "CODEX_CLI_COMMAND",
        id: "codex",
        label: "Codex CLI terminal",
      },
      {
        command: process.env.CLAUDE_CODE_COMMAND ?? "claude",
        envVar: "CLAUDE_CODE_COMMAND",
        id: "claude",
        label: "Claude Code terminal",
      },
      { command: process.env.OPENCODE_CLI_COMMAND ?? "opencode", envVar: "OPENCODE_CLI_COMMAND", id: "opencode", label: "OpenCode terminal" },
      { command: process.env.HERMES_CLI_COMMAND ?? "hermes", envVar: "HERMES_CLI_COMMAND", id: "hermes", label: "Mad Hermes terminal" },
      {
        command: process.env.QWEN_CODE_COMMAND ?? "qwen",
        envVar: "QWEN_CODE_COMMAND",
        id: "qwen",
        label: "Qwen Code terminal",
      },
      {
        command: process.env.COPILOT_CLI_COMMAND ?? "copilot",
        envVar: "COPILOT_CLI_COMMAND",
        id: "copilot",
        label: "GitHub Copilot CLI terminal",
      },
      {
        command: "workbench",
        envVar: "AGENT_WORKBENCH_BRAINSTORM_TIMEOUT_MS",
        id: "brainstorm-mix",
        label: "Brainstorm Mix",
      },
      {
        command: process.env.AGENT_WORKBENCH_FALLBACK_COMMAND ?? "bash",
        envVar: "AGENT_WORKBENCH_FALLBACK_COMMAND",
        id: "generic-pty",
        label: "Generic CLI fallback",
      },
    ],
    host,
    port,
    security: {
      allInterfaces: isAllInterfaces(host),
      tokenSource: process.env.AGENT_WORKBENCH_TOKEN ? "environment" : "generated",
    },
    storage: {
      path: store.path,
      type: "json",
    },
    terminal: {
      command: process.env.AGENT_WORKBENCH_TERMINAL_COMMAND?.trim() || "gemini",
    },
    worktrees: {
      root: worktreeRoot,
    },
  }));

  app.get("/api/system/doctor", async (): Promise<SystemDoctorResponse> => {
    const [node, git, gemini, codex, claude, opencode, hermes, qwen, copilot, storage] = await Promise.all([
      checkCommand("node", ["-v"]),
      checkCommand("git", ["--version"]),
      checkCommand(process.env.GEMINI_CLI_COMMAND ?? "gemini", ["--version"]),
      checkCommand(process.env.CODEX_CLI_COMMAND ?? "codex", ["--version"]),
      checkCommand(process.env.CLAUDE_CODE_COMMAND ?? "claude", ["--version"]),
      checkCommand(process.env.OPENCODE_CLI_COMMAND ?? "opencode", ["--version"]),
      checkCommand(process.env.HERMES_CLI_COMMAND ?? "hermes", ["--version"]),
      checkCommand(process.env.QWEN_CODE_COMMAND ?? "qwen", ["--version"]),
      checkCommand(process.env.COPILOT_CLI_COMMAND ?? "copilot", ["--version"]),
      store.health(),
    ]);
    const usesJsonStore = extname(storage.path).toLowerCase() === ".json";
    return {
      checks: [node, git, gemini, codex, claude, opencode, hermes, qwen, copilot],
      host,
      port,
      storage: {
        backupExists: storage.backupExists,
        exists: storage.exists,
        lastRecovery: storage.lastRecovery,
        path: storage.path,
      },
      warnings: [
        isAllInterfaces(host) ? "Server is listening on all interfaces. Keep the token private and prefer SSH port forwarding." : undefined,
        usesJsonStore && !storage.backupExists ? "JSON storage backup has not been created yet." : undefined,
        gemini.ok ? undefined : "Gemini CLI is not available; structured Gemini ACP sessions will not work until it is installed and authenticated.",
        codex.ok ? undefined : "Codex CLI is not available; Codex terminal sessions will not work until it is installed and authenticated.",
        claude.ok ? undefined : "Claude Code is not available; Claude terminal sessions will not work until it is installed and authenticated.",
        opencode.ok ? undefined : "OpenCode is not available; OpenCode terminal sessions will not work until it is installed and authenticated.",
        hermes.ok ? undefined : "Mad Hermes is not available; Mad Hermes terminal sessions will not work until it is installed and authenticated.",
        qwen.ok ? undefined : "Qwen Code is not available; Qwen terminal sessions will not work until it is installed and authenticated.",
        copilot.ok ? undefined : "GitHub Copilot CLI is not available; Copilot terminal sessions will not work until it is installed and authenticated.",
      ].filter((warning): warning is string => Boolean(warning)),
    };
  });

  app.get("/", async (request, reply) => {
    reply.header("Referrer-Policy", "strict-origin").header("Cache-Control", "no-store");
    const indexPath = await findWebAsset("index.html");
    if (indexPath) {
      return reply.type("text/html").send(await readFile(indexPath, "utf8"));
    }

    const rawPublicHost = process.env.AGENT_WORKBENCH_WEB_PUBLIC_HOST?.trim();
    const publicHost = rawPublicHost
      ? extractHostHeaderHostname(formatUrlHost(rawPublicHost))
      : undefined;
    const requestHostname = isAllowedHost(request.headers.host, host)
      ? extractHostHeaderHostname(request.headers.host ?? "")
      : undefined;
    const webHost = publicHost ?? requestHostname ?? "127.0.0.1";
    const webPort = numberFromEnv("AGENT_WORKBENCH_WEB_PORT", 5173);
    const devUi = `http://${formatUrlHost(webHost)}:${webPort}/`;
    const safeDevUi = escapeHtml(devUi);
    return reply.type("text/html").send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Agent Workbench</title>
    <style>
      body { background: #111315; color: #e7e2d7; font-family: system-ui, sans-serif; margin: 40px; }
      a { color: #d7ff7a; }
      code { background: #191d1f; border: 1px solid #2a3031; border-radius: 6px; padding: 2px 6px; }
    </style>
  </head>
  <body>
    <h1>Agent Workbench API is running</h1>
    <p>In development, open the Web UI at <a href="${safeDevUi}">${safeDevUi}</a> using the access token printed in the server console or via <code>aw url</code>.</p>
    <p>Health endpoint: <code>/api/health</code></p>
  </body>
</html>`);
  });

  app.get("/assets/*", async (request, reply) => {
    const params = request.params as { "*": string };
    const assetPath = await findWebAsset(params["*"], "assets");
    if (!assetPath) {
      return reply.code(404).send({ error: "Asset not found." });
    }
    return reply.type(contentType(assetPath)).send(createReadStream(assetPath));
  });

  app.get("/api/filesystem/directories", async (request): Promise<DirectoryBrowserResponse> => {
    const query = request.query as { path?: string; allowMissing?: string };
    return browseDirectories(query.path, query.allowMissing === "1");
  });

  app.get("/api/projects", async () => orchestrator.listProjects());

  app.get("/api/projects/:id/branches", async (request): Promise<ProjectBranchListResponse> => {
    const params = request.params as { id: string };
    return orchestrator.listProjectBranches(params.id);
  });

  app.post("/api/projects", async (request) => {
    const body = (request.body && typeof request.body === "object" && !Array.isArray(request.body) ? request.body : {}) as Partial<CreateProjectRequest>;
    if (!body.path || typeof body.path !== "string") {
      throw new Error("Missing required field: path");
    }
    return orchestrator.addProject(body.path);
  });

  app.patch("/api/projects/:id", async (request) => {
    const params = request.params as { id: string };
    const body = (request.body ?? {}) as Partial<UpdateProjectRequest>;
    if (!body.name || typeof body.name !== "string") {
      throw new Error("Missing required field: name");
    }
    return orchestrator.renameProject(params.id, body.name);
  });

  app.delete("/api/projects/:id", async (request): Promise<DeleteProjectResponse> => {
    const params = request.params as { id: string };
    const taskIds = (await orchestrator.listTasks()).filter((task) => task.projectId === params.id).map((task) => task.id);
    const result = await orchestrator.deleteProject(params.id);
    for (const taskId of taskIds) {
      brainstormActivity.forget(taskId);
      terminals.remove(taskId);
    }
    return { ok: true, ...result };
  });

  app.get("/api/projects/:id/gemini-sessions", async (request): Promise<GeminiProjectSession[]> => {
    const params = request.params as { id: string };
    return orchestrator.listProjectGeminiSessions(params.id);
  });

  const boardBackendSchema = { type: "string", enum: ["codex", "claude", "opencode", "hermes", "gemini", "gemini-acp", "qwen", "copilot", "brainstorm-mix"] };
  app.get("/api/projects/:id/native-sessions", {
    schema: { querystring: { type: "object", properties: { backendId: boardBackendSchema } } },
  }, async (request): Promise<NativeCliProjectSession[]> => {
    const params = request.params as { id: string };
    const query = request.query as { backendId?: NativeCliBackendId };
    return orchestrator.listProjectNativeSessions(params.id, query.backendId);
  });

  app.post("/api/projects/:id/gemini-sessions/import", async (request) => {
    const params = request.params as { id: string };
    const body = (request.body ?? {}) as Partial<ImportGeminiSessionRequest>;
    if (!body.sessionId || typeof body.sessionId !== "string") {
      throw new Error("Missing required field: sessionId");
    }
    return orchestrator.importGeminiSession(params.id, body.sessionId, body.modeId);
  });

  app.post("/api/projects/:id/native-sessions/import", async (request) => {
    const params = request.params as { id: string };
    const body = (request.body ?? {}) as Partial<ImportNativeCliSessionRequest>;
    if (!body.backendId || typeof body.backendId !== "string") {
      throw new Error("Missing required field: backendId");
    }
    if (!body.sessionId || typeof body.sessionId !== "string") {
      throw new Error("Missing required field: sessionId");
    }
    validateAgentSessionId(body.backendId, body.sessionId);
    return orchestrator.importNativeCliSession(params.id, body.backendId, body.sessionId, body.modeId);
  });

  const promptBodySchema = {
    type: "object", required: ["title", "content"], additionalProperties: false,
    properties: {
      title: { type: "string", minLength: 1, maxLength: PROMPT_TITLE_LIMIT, pattern: "\\S", not: { pattern: PROMPT_CONTROL_PATTERN } },
      content: { type: "string", minLength: 1, maxLength: PROMPT_CONTENT_LIMIT, pattern: "\\S", not: { pattern: PROMPT_CONTROL_PATTERN } },
    },
  };
  app.get("/api/prompts", async () => store.listPrompts());
  const pinSchema = { body: { type: "object", required: ["pinned"], additionalProperties: false, properties: { pinned: { type: "boolean" } } } };
  app.patch("/api/prompts/:id/pin", { schema: pinSchema }, async (request, reply) => {
    return await store.updatePrompt((request.params as { id: string }).id, { pinned: (request.body as { pinned: boolean }).pinned })
      ?? reply.code(404).send({ message: "Prompt not found." });
  });
  app.patch("/api/shell-commands/:id/pin", { schema: pinSchema }, async (request, reply) => {
    return await store.updateShellCommand((request.params as { id: string }).id, { pinned: (request.body as { pinned: boolean }).pinned })
      ?? reply.code(404).send({ message: "Shell command not found." });
  });
  app.get("/api/shell-commands", async (_request, reply) => {
    reply.header("cache-control", "no-store");
    return store.listShellCommands();
  });
  app.post("/api/shell-commands", { bodyLimit: SHELL_SELECTION_LIMIT * 6 + 4096, schema: { body: promptBodySchema } }, async (request) => {
    const input = request.body as SaveShellCommandRequest;
    return store.createShellCommand({ title: input.title.trim(), content: input.content });
  });
  app.put("/api/shell-commands/:id", { bodyLimit: SHELL_SELECTION_LIMIT * 6 + 4096, schema: { body: promptBodySchema } }, async (request, reply) => {
    const input = request.body as SaveShellCommandRequest;
    return await store.updateShellCommand((request.params as { id: string }).id, { title: input.title.trim(), content: input.content })
      ?? reply.code(404).send({ message: "Shell command not found." });
  });
  app.delete("/api/shell-commands/:id", async (request, reply) => {
    return await store.deleteShellCommand((request.params as { id: string }).id) ? { deleted: true } : reply.code(404).send({ message: "Shell command not found." });
  });
  const skillBodySchema = { type: "object", additionalProperties: false, required: ["locationId", "name", "content"], properties: {
    locationId: { type: "string", pattern: "^[a-f0-9]{24}$" }, name: { type: "string", maxLength: 64, pattern: SKILL_NAME_PATTERN },
    content: { type: "string", minLength: 1, maxLength: SKILL_CONTENT_LIMIT }, revision: { type: "string", pattern: "^[a-f0-9]{64}$" },
  } };
  const skillTask = async (id: string) => {
    const task = await store.getTask(id);
    if (!task) throw new Error("Session not found.");
    return task;
  };
  const pulls = registerPullRequests(app, store.path);
  const captures = await registerCaptures(app, store.path, skills, skillTask, (item) => terminals.captureReady(item.backend, item.session));
  registerStudyNotes(app, store.path, skillTask);
  registerBackups(app, store.path, backups);
  app.get("/api/sessions/:id/skills", async (request, reply) => {
    reply.header("cache-control", "no-store");
    return skills.list(await skillTask((request.params as { id: string }).id));
  });
  app.get("/api/sessions/:id/skills/:locationId/:name", async (request, reply) => {
    const { id, locationId, name } = request.params as { id: string; locationId: string; name: string };
    reply.header("cache-control", "no-store");
    return skills.get(await skillTask(id), locationId, name);
  });
  const skillParamsSchema = { type: "object", required: ["id", "locationId", "name"], properties: {
    id: { type: "string", minLength: 1 }, locationId: { type: "string", pattern: "^[a-f0-9]{24}$" },
    name: { type: "string", maxLength: 64, pattern: SKILL_NAME_PATTERN },
  } };
  app.get("/api/sessions/:id/skills/:locationId/:name/deletion", { schema: { params: skillParamsSchema } }, async (request, reply) => {
    const { id, locationId, name } = request.params as { id: string; locationId: string; name: string };
    reply.header("cache-control", "no-store");
    return skills.previewDeletion(await skillTask(id), locationId, name);
  });
  app.delete("/api/sessions/:id/skills/:locationId/:name", { bodyLimit: 16384, schema: {
    params: skillParamsSchema,
    body: { type: "object", additionalProperties: false, required: ["confirmedDirectory", "revision"], properties: {
      confirmedDirectory: { type: "string", minLength: 1, maxLength: 4096 }, revision: { type: "string", pattern: "^[a-f0-9]{64}$" },
    } },
  } }, async (request) => {
    const { id, locationId, name } = request.params as { id: string; locationId: string; name: string };
    return skills.delete(await skillTask(id), locationId, name, request.body as DeleteSkillRequest);
  });
  for (const method of ["POST", "PUT"] as const) app.route({ method, url: "/api/sessions/:id/skills", bodyLimit: SKILL_CONTENT_LIMIT * 4 + 4096,
    schema: { body: { ...skillBodySchema, required: [...skillBodySchema.required, ...(method === "PUT" ? ["revision"] : [])] } },
    handler: async (request) => skills.save(await skillTask((request.params as { id: string }).id), request.body as SaveSkillRequest, method === "PUT"),
  });
  app.post("/api/prompts", { schema: { body: promptBodySchema } }, async (request) => {
    const input = request.body as SavePromptRequest;
    return store.createPrompt({ title: input.title.trim(), content: input.content });
  });
  app.put("/api/prompts/:id", { schema: { body: promptBodySchema } }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const input = request.body as SavePromptRequest;
    const prompt = await store.updatePrompt(id, { title: input.title.trim(), content: input.content });
    return prompt ?? reply.code(404).send({ message: "Prompt not found." });
  });
  app.delete("/api/prompts/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    return await store.deletePrompt(id) ? { deleted: true } : reply.code(404).send({ message: "Prompt not found." });
  });

  app.get("/api/tasks", async () => orchestrator.listTasks());

  app.get("/api/sessions", async () => orchestrator.listTasks());

  app.get("/api/sessions/:id/questions", async (request) => {
    const { id } = request.params as { id: string };
    // The retained session host may predate this gateway. Both routes must
    // resolve question IDs with the same version of the transcript index.
    return readSessionQuestions(await store.getTask(id));
  });

  app.get("/api/sessions/:id/answer-lines", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const { id } = request.params as { id: string };
    const { ids, match } = request.query as { ids?: string; match?: string };
    const samples = typeof match === "string" && /^\d{1,16}(,\d{1,16}){0,11}$/.test(match) ? match.split(",").map(Number) : undefined;
    if (match !== undefined && (!samples || (!ids && samples.length < 2) || samples.some(n => !Number.isSafeInteger(n) || n <= 0)))
      return reply.code(400).send({ message: "Invalid answer line samples." });
    if ((!samples || ids !== undefined) && (typeof ids !== "string" || !ids || ids.length > 512 || ids.split(",").length > (samples ? 1 : 6)))
      return reply.code(400).send({ message: "Choose up to six questions." });
    const task = await store.getTask(id);
    if (!task) return reply.code(404).send({ message: "Session not found." });
    if (task.backendId !== "codex" || !task.agentSessionId) return {};
    return codexAnswerLines(task.agentSessionId, ids?.split(",") ?? [], samples);
  });

  // A hot gateway upgrade can still be using the previous single-Shell host.
  if (terminals.shellLayouts) {
    app.get("/api/sessions/:id/shell/layout", async (request) =>
      terminals.shellLayouts.get((request.params as { id: string }).id));
    app.post("/api/sessions/:id/shell/layout", {
      bodyLimit: 2048,
      schema: { body: { type: "object", required: ["action", "id"], additionalProperties: false, properties: {
        id: { type: "string", minLength: 1, maxLength: 64 },
        action: { enum: ["tab", "right", "down", "rename", "resize", "close"] },
        name: { type: "string", minLength: 1, maxLength: 48, pattern: "^[^\\x00-\\x1f\\x7f]+$" },
        ratio: { type: "number", exclusiveMinimum: 0, exclusiveMaximum: 1 },
        confirm: { type: "object", required: ["shellId", "revision"], additionalProperties: false, properties: {
          shellId: { type: "string" }, revision: { type: "integer", minimum: 0 },
        } },
      } } },
    }, async request => {
      const change = request.body as ShellChange;
      if ((change.action === "resize" && change.ratio === undefined) || (change.action === "rename" && !change.name))
        throw Object.assign(new Error("Missing Shell layout value."), { statusCode: 400 });
      return terminals.changeShellLayout((request.params as { id: string }).id, change);
    });
  }

  app.get("/api/sessions/:id/shell/selection", async (request) => {
    const { id } = request.params as { id: string };
    const { paneId, choose } = request.query as { paneId?: string; choose?: string };
    if (!terminals.shellLayouts) {
      if (paneId) throw new Error("This session host only supports one Shell.");
      return terminals.selectionTarget(id);
    }
    const panes = terminals.shellLayouts.get(id).tabs.flatMap(shellLeaves);
    if (choose && paneId && !panes.some(p => p.id === paneId))
      return { panes, state: "blocked", reason: "This Shell was closed. Choose another terminal." };
    const target = await terminals.selectionTarget(id, paneId ?? panes[0]!.id);
    return choose ? { ...target, panes } : target;
  });

  app.post("/api/sessions/:id/shell/selection", {
    bodyLimit: SHELL_SELECTION_LIMIT * 6 + 4096,
    schema: { body: {
      type: "object", required: ["requestId", "content", "target"], additionalProperties: false,
      properties: {
        requestId: { type: "string", pattern: "^[a-zA-Z0-9-]{1,80}$" },
        content: { type: "string", minLength: 1, maxLength: SHELL_SELECTION_LIMIT, pattern: PROMPT_CONTROL_PATTERN.replace("[", "^[^") + "*$" },
        target: { type: "object", required: ["shellId", "revision", "cwd"], properties: {
          paneId: { type: "string", minLength: 1, maxLength: 64 }, shellId: { type: ["string", "null"] }, revision: { type: "integer", minimum: 0 }, cwd: { type: "string", minLength: 1 },
        } },
      },
    } },
  }, async (request) => {
    const { id } = request.params as { id: string };
    const input = request.body as RunShellSelectionRequest;
    if (input.target.paneId && !terminals.shellLayouts) throw new Error("This session host only supports one Shell.");
    return terminals.runSelection(id, input);
  });

  app.get("/api/native-sessions", {
    schema: { querystring: { type: "object", properties: { backendId: boardBackendSchema } } },
  }, async (request) => {
    const query = request.query as { backendId?: string; refresh?: string };
    const backend = query.backendId ?? "codex";
    const catalog = await orchestrator.listNativeSessions(backend, query.refresh === "1");
    if (backend === "codex") terminals.observeCodex(catalog.sessions);
    return catalog;
  });

  app.delete("/api/native-sessions/codex/:sessionId", {
    schema: {
      params: { type: "object", required: ["sessionId"], properties: { sessionId: { type: "string", pattern: "^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$" } } },
      body: { type: "object", required: ["confirmedSessionId"], additionalProperties: false, properties: { confirmedSessionId: { type: "string" } } },
    },
  }, async (request, reply) => {
    const { sessionId } = request.params as { sessionId: string };
    const { confirmedSessionId } = request.body as { confirmedSessionId: string };
    if (confirmedSessionId !== sessionId) return reply.code(400).send({ message: "Confirm the exact native session ID before deleting." });
    const result = await terminals.deleteCodexSession(sessionId);
    for (const id of result.deletedSessionIds) terminals.forgetCodex(id);
    center.remove("codex", result.deletedSessionIds);
    pulls.remove("codex", result.deletedSessionIds);
    return result;
  });

  app.delete("/api/native-sessions/claude/:sessionId", {
    schema: {
      params: { type: "object", required: ["sessionId"], properties: { sessionId: { type: "string", pattern: "^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$" } } },
      body: { type: "object", required: ["confirmedSessionId"], additionalProperties: false, properties: { confirmedSessionId: { type: "string" } } },
    },
  }, async (request, reply) => {
    const { sessionId } = request.params as { sessionId: string };
    const { confirmedSessionId } = request.body as { confirmedSessionId: string };
    if (confirmedSessionId !== sessionId) return reply.code(400).send({ message: "Confirm the exact native session ID before deleting." });
    await terminals.stopClaudeSession(sessionId);
    const result = await orchestrator.deleteNativeClaudeSession(sessionId);
    center.remove("claude", result.deletedSessionIds);
    pulls.remove("claude", result.deletedSessionIds);
    for (const id of result.deletedTaskIds) terminals.remove(id);
    return result;
  });

  app.delete("/api/native-sessions/opencode/:sessionId", {
    schema: {
      params: { type: "object", required: ["sessionId"], properties: { sessionId: { type: "string", pattern: "^ses_[a-zA-Z0-9]{1,128}$" } } },
      body: { type: "object", required: ["confirmedSessionId"], additionalProperties: false, properties: { confirmedSessionId: { type: "string" } } },
    },
  }, async (request, reply) => {
    const { sessionId } = request.params as { sessionId: string };
    const { confirmedSessionId } = request.body as { confirmedSessionId: string };
    if (confirmedSessionId !== sessionId) return reply.code(400).send({ message: "Confirm the exact native session ID before deleting." });
    const result = await orchestrator.deleteNativeOpenCodeSession(sessionId);
    center.remove("opencode", result.deletedSessionIds);
    pulls.remove("opencode", result.deletedSessionIds);
    for (const id of result.deletedTaskIds) terminals.remove(id);
    return result;
  });

  app.delete("/api/native-sessions/hermes/:sessionId", {
    schema: {
      params: { type: "object", required: ["sessionId"], properties: { sessionId: { type: "string", pattern: HERMES_SESSION_ID.source } } },
      body: { type: "object", required: ["confirmedSessionId"], additionalProperties: false, properties: {
        confirmedSessionId: { type: "string" },
        profile: { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$" },
      } },
    },
  }, async (request, reply) => {
    const { sessionId } = request.params as { sessionId: string };
    const { confirmedSessionId, profile } = request.body as { confirmedSessionId: string; profile?: string };
    if (confirmedSessionId !== sessionId) return reply.code(400).send({ message: "Confirm the exact native session ID before deleting." });
    validateHermesProfile(profile);
    const result = await orchestrator.deleteNativeHermesSession(sessionId, profile);
    center.remove("hermes", result.deletedSessionIds, profile);
    pulls.remove("hermes", result.deletedSessionIds);
    for (const id of result.deletedTaskIds) terminals.remove(id);
    return result;
  });

  app.get("/api/session-graph", {
    schema: { querystring: { type: "object", required: ["backendId"], properties: { backendId: boardBackendSchema } } },
  }, async (request) => store.getSessionGraph((request.query as { backendId: string }).backendId));

  app.patch("/api/session-graph", {
    schema: { body: {
      type: "object", required: ["backendId", "revision", "operation"], additionalProperties: false,
      properties: {
        backendId: boardBackendSchema,
        revision: { type: "integer", minimum: 0 },
        operation: { type: "object", required: ["type"], additionalProperties: false, properties: {
          type: { type: "string", enum: ["stack.create", "stack.update", "stack.delete", "dependency.add", "dependency.remove", "handoff.mode", "positions.update", "layout.reset", "tag.create", "tag.update", "tag.delete", "tags.assign"] },
          mode: { type: "string", enum: ["review", "auto"] },
          name: { type: "string", minLength: 1, maxLength: 100 },
          stackId: { type: "string", minLength: 1, maxLength: 512 },
          tagId: { type: "string", minLength: 1, maxLength: 512 },
          tagIds: { type: "array", maxItems: 100, items: { type: "string", minLength: 1, maxLength: 512 } },
          color: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
          sessionIds: { type: "array", maxItems: 1000, items: { type: "string", minLength: 1, maxLength: 512 } },
          source: { type: "string", minLength: 1, maxLength: 512 },
          target: { type: "string", minLength: 1, maxLength: 512 },
          positions: { type: "object", maxProperties: 1000, additionalProperties: { type: "object", required: ["x", "y"], additionalProperties: false,
            properties: { x: { type: "number", minimum: -100000, maximum: 100000 }, y: { type: "number", minimum: -100000, maximum: 100000 } } } },
        } },
      },
    } },
  }, async (request, reply) => {
    const { backendId, revision, operation } = request.body as UpdateSessionGraphRequest;
    if (backendId === "hermes") {
      const sessionIds = [
        ...("sessionIds" in operation ? operation.sessionIds : []),
        ...("source" in operation ? [operation.source, operation.target] : []),
        ...("positions" in operation ? Object.keys(operation.positions) : []),
      ];
      for (const sessionId of sessionIds) validateAgentSessionId(backendId, sessionId);
    }
    const catalog = await orchestrator.listNativeSessions(backendId);
    try { return await store.updateSessionGraph(backendId, operation, catalog.sessions.map((session) => session.id), revision); }
    catch (error) {
      if (error instanceof SessionGraphError) return reply.code(error.statusCode).send({ message: error.message });
      throw error;
    }
  });
  app.patch("/api/native-sessions/customization", {
    schema: { body: {
      type: "object", required: ["backendId", "sessionId"], minProperties: 3, additionalProperties: false,
      properties: {
        backendId: boardBackendSchema,
        sessionId: { type: "string", minLength: 1, maxLength: 512 },
        name: { type: "string", maxLength: 200 },
        icon: { type: "string", enum: ["", ...SESSION_ICONS.map((icon) => icon.id)] },
        pinned: { type: "boolean" },
      },
    } },
  }, async (request) => {
    const input = request.body as UpdateSessionCustomizationRequest;
    const result = await orchestrator.updateNativeSessionCustomization(input);
    if (input.name !== undefined) terminals.renameActivity(input.backendId, input.sessionId, result.name);
    return result;
  });
  app.get("/api/session-board", {
    schema: { querystring: { type: "object", required: ["backendId"], properties: { backendId: boardBackendSchema } } },
  }, async (request) => {
    return orchestrator.getSessionBoard((request.query as { backendId: string }).backendId);
  });

  app.get("/api/handoffs", { schema: { querystring: { type: "object", required: ["backendId"], properties: { backendId: boardBackendSchema, summary: { type: "boolean" } } } } },
    async (request) => {
      const query = request.query as { backendId: string; summary?: boolean };
      const records = await handoffs.list(query.backendId);
      return query.summary ? records.map(({ fields: _fields, sentText: _text, reply: _reply, targetOffset: _offset, ...item }) => item) : records;
    });
  app.get("/api/handoffs/:id", async (request, reply) => {
    const record = (await store.listHandoffs()).find((item) => item.id === (request.params as { id: string }).id);
    return record ?? reply.code(404).send({ message: "Handoff not found." });
  });
  app.post("/api/handoffs", { schema: { body: { type: "object", additionalProperties: false, required: ["backendId", "source", "target"], properties: {
    backendId: { enum: ["codex", "claude"], type: "string" }, source: { type: "string", pattern: "^[0-9a-f-]{36}$" }, target: { type: "string", pattern: "^[0-9a-f-]{36}$" }, mode: { type: "string", enum: ["review", "auto"] },
  } } } }, async (request) => {
    const { backendId, source, target, mode } = request.body as { backendId: HandoffBackendId; source: string; target: string; mode?: "review" | "auto" };
    return mode === "auto" ? handoffs.auto(source, target, backendId) : handoffs.create(source, target, "manual", undefined, backendId);
  });
  app.patch("/api/handoffs/:id", { schema: { body: { type: "object", additionalProperties: false, required: ["revision", "action"], properties: {
    revision: { type: "integer", minimum: 0 }, action: { type: "string", enum: ["save", "send", "cancel", "instructions", "regenerate"] },
    instructions: { type: "string", maxLength: 12000 },
    fields: { type: "object", maxProperties: 7, additionalProperties: { type: "string", maxLength: 12000 } }, reviewedText: { type: "string", maxLength: 48000 },
  } } } }, async (request) => {
    const body = request.body as { revision: number; action: "save" | "send" | "cancel" | "instructions" | "regenerate"; fields?: HandoffFields; reviewedText?: string; instructions?: string };
    return handoffs.update((request.params as { id: string }).id, body.revision, body.action, body.fields, body.reviewedText, body.instructions);
  });

  app.patch("/api/session-board", {
    schema: { body: {
      type: "object", required: ["backendId", "sessionId", "column"], additionalProperties: false,
      properties: {
        backendId: boardBackendSchema,
        sessionId: { type: "string", minLength: 1, maxLength: 512 },
        column: { type: "string", enum: ["todo", "doing", "done"] },
        beforeSessionId: { type: "string", minLength: 1, maxLength: 512 },
      },
    } },
  }, async (request) => {
    const input = request.body as MoveSessionBoardRequest;
    return handoffs.moveBoard(input, () => orchestrator.moveSessionOnBoard(input));
  });

  const brainstormParticipantSchema = {
    type: "string",
    enum: ["gemini", "codex", "claude", "qwen", "copilot", "hermes"],
  };
  const defaultEmptyObjectBody = async (request: FastifyRequest) => {
    if (request.body === undefined) {
      request.body = {};
    }
  };

  app.post("/api/native-sessions/open", {
    bodyLimit: 16 * 1024,
    preValidation: async (request) => {
      validateNativeSessionOpenInput(request.body);
    },
    schema: {
      body: {
        type: "object",
        required: ["backendId"],
        additionalProperties: false,
        properties: {
          backendId: boardBackendSchema,
          cwd: { type: "string", maxLength: 4096 },
          sessionId: { type: "string", maxLength: 512 },
          taskId: { type: "string", maxLength: 512 },
          createCwd: { type: "boolean" },
          profile: { type: "string", maxLength: 128 },
        },
      },
    },
  }, async (request) => {
    const input = request.body as OpenNativeCliSessionRequest;
    validateNativeSessionOpenInput(input);
    const task = await orchestrator.openNativeSession(input);
    const pullLinks = input.sessionId && pulls.links(input.backendId, input.sessionId);
    return pullLinks?.length ? { ...task, pullLinks } : task;
  });

  app.get("/api/sessions/overview", async () => orchestrator.listSessionOverviews());

  app.post("/api/sessions", {
    bodyLimit: 32 * 1024,
    schema: {
      body: {
        type: "object",
        required: ["projectId"],
        additionalProperties: false,
        properties: {
          projectId: { type: "string", minLength: 1, maxLength: 256 },
          title: { type: "string", maxLength: 512 },
          backendId: { type: "string", minLength: 1, maxLength: 64 },
          baseBranch: { type: "string", maxLength: 256 },
          brainstormParticipants: { type: "array", maxItems: 16, items: brainstormParticipantSchema },
          brainstormTopic: { type: "string", maxLength: 4096 },
          workingBranch: { type: "string", maxLength: 256 },
          modeId: { type: "string", maxLength: 128 },
          agentSessionId: { type: "string", maxLength: 512 },
        },
      },
    },
  }, async (request) => {
    const body = (request.body && typeof request.body === "object" && !Array.isArray(request.body) ? request.body : {}) as Partial<CreateSessionRequest>;
    if (!body.projectId || typeof body.projectId !== "string") {
      throw new Error("Missing required field: projectId");
    }
    validateAgentSessionId(body.backendId, body.agentSessionId);
    return orchestrator.createSession({
      projectId: body.projectId,
      title: body.title,
      backendId: body.backendId,
      baseBranch: body.baseBranch,
      brainstormParticipants: body.brainstormParticipants,
      brainstormTopic: body.brainstormTopic,
      workingBranch: body.workingBranch,
      modeId: body.modeId,
      agentSessionId: body.agentSessionId,
    });
  });

  app.patch("/api/sessions/:id", {
    bodyLimit: 256 * 1024,
    schema: {
      body: {
        type: "object",
        minProperties: 1,
        additionalProperties: false,
        properties: {
          notes: { type: "string", maxLength: 200_000 },
          title: { type: "string", maxLength: 512 },
        },
      },
    },
  }, async (request) => {
    const params = request.params as { id: string };
    const body = (request.body ?? {}) as Partial<UpdateSessionRequest & RenameSessionRequest>;
    if (Object.prototype.hasOwnProperty.call(body, "notes")) {
      if (typeof body.notes !== "string") {
        throw new Error("Missing required field: notes");
      }
      return orchestrator.updateSessionNotes(params.id, body.notes);
    }
    if (typeof body.title !== "string") {
      throw new Error("Missing required field: title or notes");
    }
    return orchestrator.renameSession(params.id, body.title);
  });

  app.post("/api/sessions/:id/messages", {
    bodyLimit: 256 * 1024,
    schema: {
      body: {
        type: "object",
        required: ["prompt"],
        additionalProperties: false,
        properties: {
          prompt: { type: "string", minLength: 1, maxLength: 200_000 },
          brainstormParticipants: { type: "array", maxItems: 16, items: brainstormParticipantSchema },
        },
      },
    },
  }, async (request) => {
    const params = request.params as { id: string };
    const body = (request.body && typeof request.body === "object" && !Array.isArray(request.body) ? request.body : {}) as Partial<SendSessionMessageRequest>;
    if (!body.prompt || typeof body.prompt !== "string") {
      throw new Error("Missing required field: prompt");
    }
    return orchestrator.sendSessionMessage(params.id, body.prompt, {
      brainstormParticipants: body.brainstormParticipants,
    });
  });

  app.post("/api/sessions/:id/mode", {
    bodyLimit: 4096,
    schema: {
      body: {
        type: "object",
        required: ["modeId"],
        additionalProperties: false,
        properties: {
          modeId: { type: "string", minLength: 1, maxLength: 128 },
        },
      },
    },
  }, async (request) => {
    const params = request.params as { id: string };
    const body = (request.body && typeof request.body === "object" && !Array.isArray(request.body) ? request.body : {}) as Partial<SetSessionModeRequest>;
    if (!body.modeId || typeof body.modeId !== "string") {
      throw new Error("Missing required field: modeId");
    }
    return orchestrator.setSessionMode(params.id, body.modeId);
  });

  app.post("/api/sessions/:id/resume", async (request) => {
    const params = request.params as { id: string };
    return orchestrator.resumeSession(params.id);
  });

  app.post("/api/sessions/:id/queue/clear", async (request) => {
    const params = request.params as { id: string };
    return orchestrator.clearSessionQueue(params.id);
  });

  app.get("/api/sessions/:id/apply-target", async (request) => {
    const params = request.params as { id: string };
    return orchestrator.applyTarget(params.id);
  });

  app.post("/api/sessions/:id/apply", async (request) => {
    const params = request.params as { id: string };
    const body = (request.body ?? {}) as ApplySessionRequest;
    return orchestrator.applySession(params.id, body);
  });

  app.post("/api/sessions/:id/apply-force", async (request) => {
    const params = request.params as { id: string };
    return orchestrator.applySessionUnsafe(params.id);
  });

  app.get("/api/sessions/:id/diagnostics", async (request) => {
    const params = request.params as { id: string };
    return orchestrator.sessionDiagnostics(params.id);
  });

  app.get("/api/sessions/:id/files", async (request) => {
    const params = request.params as { id: string };
    const query = request.query as { path?: string };
    if (!query.path || typeof query.path !== "string") {
      throw new Error("Missing required field: path");
    }
    return orchestrator.readSessionFile(params.id, query.path);
  });

  app.get("/api/sessions/:id/files/raw", async (request, reply) => {
    const params = request.params as { id: string };
    const query = request.query as { path?: string };
    if (!query.path || typeof query.path !== "string") {
      throw new Error("Missing required field: path");
    }
    const file = await orchestrator.sessionFileReadInfo(params.id, query.path);
    reply.header("cache-control", "no-store");
    reply.header("content-security-policy", "default-src 'none'; sandbox");
    let handle: Awaited<ReturnType<typeof open>>;
    try {
      handle = await open(file.absolutePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    } catch (error) {
      throw mapSessionFileOpenError(error, file.path);
    }
    try {
      const metadata = await handle.stat();
      if (!metadata.isFile()) {
        throw Object.assign(new Error(`Session path is not a regular file: ${file.path}`), {
          statusCode: 400,
          code: "INVALID_SESSION_FILE",
        });
      }
      // ReadStream takes ownership of the descriptor and closes it on end/error.
      return reply.type(file.mimeType).send(createReadStream(file.absolutePath, { fd: handle, autoClose: true }));
    } catch (error) {
      await handle.close().catch(() => undefined);
      throw mapSessionFileOpenError(error, file.path);
    }
  });

  app.get("/api/sessions/:id/tree", async (request): Promise<SessionTreeEntry[]> => {
    const params = request.params as { id: string };
    return orchestrator.listSessionTree(params.id);
  });

  app.put("/api/sessions/:id/files", {
    bodyLimit: 6 * 1024 * 1024,
    schema: {
      body: {
        type: "object",
        required: ["path", "content"],
        additionalProperties: false,
        properties: {
          path: { type: "string", minLength: 1, maxLength: 4096 },
          content: { type: "string", maxLength: 5 * 1024 * 1024 },
        },
      },
    },
  }, async (request): Promise<SessionFileContentResponse> => {
    const params = request.params as { id: string };
    const body = (request.body ?? {}) as Partial<UpdateSessionFileRequest>;
    if (!body.path || typeof body.path !== "string") {
      throw new Error("Missing required field: path");
    }
    if (typeof body.content !== "string") {
      throw new Error("Missing required field: content");
    }
    return orchestrator.updateSessionFile(params.id, {
      content: body.content,
      path: body.path,
    });
  });

  app.post("/api/sessions/:id/directories", {
    bodyLimit: 8192,
    schema: {
      body: {
        type: "object",
        required: ["path"],
        additionalProperties: false,
        properties: {
          path: { type: "string", minLength: 1, maxLength: 4096 },
        },
      },
    },
  }, async (request): Promise<SessionTreeEntry> => {
    const params = request.params as { id: string };
    const body = (request.body ?? {}) as Partial<CreateSessionDirectoryRequest>;
    if (!body.path || typeof body.path !== "string") {
      throw new Error("Missing required field: path");
    }
    return orchestrator.createSessionDirectory(params.id, {
      path: body.path,
    });
  });

  app.post("/api/sessions/:id/uploads/images", { bodyLimit: 18 * 1024 * 1024 }, async (request): Promise<UploadSessionImageResponse> => {
    const params = request.params as { id: string };
    const body = (request.body ?? {}) as Partial<UploadSessionImageRequest>;
    if (!body.mimeType || typeof body.mimeType !== "string") {
      throw new Error("Missing required field: mimeType");
    }
    if (!body.contentBase64 || typeof body.contentBase64 !== "string") {
      throw new Error("Missing required field: contentBase64");
    }
    return orchestrator.uploadSessionImage(params.id, {
      contentBase64: body.contentBase64,
      fileName: typeof body.fileName === "string" ? body.fileName : undefined,
      mimeType: body.mimeType,
    });
  });

  app.post("/api/sessions/:id/report", async (request) => {
    const params = request.params as { id: string };
    return orchestrator.exportSessionReport(params.id);
  });

  app.get("/api/sessions/:id/snapshots", async (request) => {
    const params = request.params as { id: string };
    return orchestrator.listSessionSnapshots(params.id);
  });

  app.get("/api/sessions/:id/snapshots/:snapshotId/patch", async (request): Promise<SessionSnapshotPatchResponse> => {
    const params = request.params as { id: string; snapshotId: string };
    return orchestrator.readSessionSnapshotPatch(params.id, params.snapshotId);
  });

  app.post("/api/sessions/:id/snapshots", async (request) => {
    const params = request.params as { id: string };
    const body = (request.body ?? {}) as CreateSessionSnapshotRequest;
    return orchestrator.createSessionSnapshot(
      params.id,
      "manual",
      body.label?.trim() || "Manual snapshot",
      body.description?.trim() || undefined,
    );
  });

  app.patch("/api/sessions/:id/snapshots/:snapshotId", async (request) => {
    const params = request.params as { id: string; snapshotId: string };
    const body = (request.body ?? {}) as UpdateSessionSnapshotRequest;
    return orchestrator.updateSessionSnapshot(params.id, params.snapshotId, body);
  });

  app.delete("/api/sessions/:id/snapshots/:snapshotId", async (request) => {
    const params = request.params as { id: string; snapshotId: string };
    await orchestrator.deleteSessionSnapshot(params.id, params.snapshotId);
    return { ok: true };
  });

  app.post("/api/sessions/:id/rollback", async (request) => {
    const params = request.params as { id: string };
    const body = (request.body ?? {}) as { snapshotId?: string };
    return orchestrator.rollbackSession(params.id, body.snapshotId);
  });

  app.post("/api/sessions/:id/export-patch", async (request) => {
    const params = request.params as { id: string };
    return orchestrator.exportPatch(params.id);
  });

  app.get("/api/sessions/:id/delivery-target", async (request): Promise<DeliveryTargetResponse> => {
    const params = request.params as { id: string };
    return orchestrator.deliveryTarget(params.id);
  });

  app.post("/api/sessions/:id/delivery/add", async (request) => {
    const params = request.params as { id: string };
    const body = (request.body ?? {}) as Partial<AddProjectChangesRequest>;
    const files = Array.isArray(body.files) ? body.files.filter((file): file is string => typeof file === "string") : [];
    return orchestrator.addOriginalRepositoryChanges(params.id, { files });
  });

  app.post("/api/sessions/:id/delivery/commit", {
    bodyLimit: 64 * 1024,
    schema: {
      body: {
        type: "object",
        required: ["message"],
        additionalProperties: false,
        properties: {
          message: { type: "string", minLength: 1, maxLength: 32 * 1024 },
        },
      },
    },
  }, async (request) => {
    const params = request.params as { id: string };
    const body = (request.body ?? {}) as Partial<CommitProjectRequest>;
    if (!body.message || typeof body.message !== "string") {
      throw new Error("Missing required field: message");
    }
    return orchestrator.commitOriginalRepositoryChanges(params.id, { message: body.message });
  });

  app.post("/api/sessions/:id/sync-latest", async (request) => {
    const params = request.params as { id: string };
    return orchestrator.syncSessionToLatest(params.id);
  });

  app.get("/api/sessions/:id/branches", async (request) => {
    const params = request.params as { id: string };
    return orchestrator.listSessionBranches(params.id);
  });

  app.post("/api/sessions/:id/branches", async (request) => {
    const params = request.params as { id: string };
    const body = (request.body ?? {}) as Partial<CreateSessionBranchRequest>;
    return orchestrator.createManagedBranch(params.id, {
      name: body.name,
    });
  });

  app.patch("/api/sessions/:id/branches/:branchId", async (request) => {
    const params = request.params as { id: string; branchId: string };
    const body = (request.body ?? {}) as Partial<UpdateSessionBranchRequest>;
    return orchestrator.updateManagedBranch(params.id, params.branchId, {
      applySelected: body.applySelected,
      name: body.name,
    });
  });

  app.delete("/api/sessions/:id/branches/:branchId", async (request) => {
    const params = request.params as { id: string; branchId: string };
    return orchestrator.removeManagedBranch(params.id, params.branchId);
  });

  app.post("/api/sessions/:id/branch", async (request) => {
    const params = request.params as { id: string };
    const body = (request.body ?? {}) as Partial<CreateBranchRequest>;
    return orchestrator.createSessionBranch(params.id, {
      commitMessage: body.commitMessage,
    });
  });

  app.post("/api/sessions/:id/push", {
    bodyLimit: 64 * 1024,
    preValidation: defaultEmptyObjectBody,
    schema: {
      body: {
        type: "object",
        additionalProperties: false,
        properties: {
          commitMessage: { type: "string", maxLength: 32 * 1024 },
          remote: { type: "string", maxLength: 256 },
        },
      },
    },
  }, async (request) => {
    const params = request.params as { id: string };
    const body = (request.body ?? {}) as Partial<CreateBranchRequest>;
    return orchestrator.pushSessionBranch(params.id, {
      commitMessage: body.commitMessage,
      remote: body.remote,
    });
  });

  app.post("/api/sessions/:id/pr", {
    bodyLimit: 160 * 1024,
    preValidation: defaultEmptyObjectBody,
    schema: {
      body: {
        type: "object",
        additionalProperties: false,
        properties: {
          body: { type: "string", maxLength: 100_000 },
          commitMessage: { type: "string", maxLength: 32 * 1024 },
          draft: { type: "boolean" },
          remote: { type: "string", maxLength: 256 },
          title: { type: "string", maxLength: 512 },
        },
      },
    },
  }, async (request) => {
    const params = request.params as { id: string };
    const body = (request.body ?? {}) as Partial<CreatePullRequestRequest>;
    return orchestrator.createPullRequest(params.id, {
      body: body.body,
      commitMessage: body.commitMessage,
      draft: body.draft,
      remote: body.remote,
      title: body.title,
    });
  });

  app.post("/api/sessions/:id/cancel", async (request) => {
    const params = request.params as { id: string };
    const result = await orchestrator.stopTask(params.id);
    setImmediate(() => terminals.stop(params.id));
    return result;
  });

  app.post("/api/sessions/:id/discard", async (request) => {
    const params = request.params as { id: string };
    await orchestrator.deleteSession(params.id);
    brainstormActivity.forget(params.id);
    terminals.remove(params.id);
    return { ok: true };
  });

  app.delete("/api/sessions/:id", async (request) => {
    const params = request.params as { id: string };
    await orchestrator.deleteSession(params.id);
    brainstormActivity.forget(params.id);
    terminals.remove(params.id);
    return { ok: true };
  });

  app.post("/api/tasks", async (request) => {
    const body = (request.body && typeof request.body === "object" && !Array.isArray(request.body) ? request.body : {}) as Partial<CreateTaskRequest>;
    if (!body.projectId || typeof body.projectId !== "string") {
      throw new Error("Missing required field: projectId");
    }
    if (!body.prompt || typeof body.prompt !== "string") {
      throw new Error("Missing required field: prompt");
    }
    return orchestrator.createTask({
      projectId: body.projectId,
      title: body.title,
      prompt: body.prompt,
      backendId: body.backendId,
      baseBranch: body.baseBranch,
      modeId: body.modeId,
    });
  });

  app.post("/api/tasks/:id/stop", async (request) => {
    const params = request.params as { id: string };
    return orchestrator.stopTask(params.id);
  });

  app.post("/api/approvals/:id/respond", async (request) => {
    const params = request.params as { id: string };
    const body = (request.body && typeof request.body === "object" && !Array.isArray(request.body) ? request.body : {}) as Partial<RespondApprovalRequest>;
    if (!body.taskId || typeof body.taskId !== "string") {
      throw new Error("Missing required field: taskId");
    }
    if (!body.decision) {
      throw new Error("Missing required field: decision");
    }
    await orchestrator.respondToApproval(body.taskId, params.id, body.decision);
    return { ok: true };
  });

  app.get("/api/tasks/:id/events", async (request) => {
    const params = request.params as { id: string };
    return orchestrator.listEvents(params.id);
  });

  app.get("/api/tasks/:id/diff", async (request) => {
    const params = request.params as { id: string };
    return orchestrator.latestDiff(params.id);
  });

  app.get("/api/backends", async () => orchestrator.backendStatuses());

  app.get("/api/capabilities", async () => orchestrator.backendStatuses());

  app.get("/api/backends/gemini/status", async () => {
    const statuses = await orchestrator.backendStatuses();
    return statuses.find((status) => status.id === "gemini");
  });

  app.get("/api/backends/gemini-acp/status", async () => {
    const statuses = await orchestrator.backendStatuses();
    return statuses.find((status) => status.id === "gemini-acp");
  });

  app.get("/ws", { websocket: true }, (connection, request) => {
    const query = request.query as { activity?: string; shellOnly?: string };
    const denial = socketDenial(request);
    if (denial) {
      rejectSocket(connection, denial);
      return;
    }

    const unsubscribe = query.activity === "1" || query.shellOnly === "1" ? () => undefined : eventBus.onMessage((message: ServerMessage) => {
      connection.send(JSON.stringify(message));
    });

    const sendSocketError = (error: unknown) => {
      const normalized = normalizeApiError(error);
      if (normalized.statusCode >= 500) {
        request.log.error({ err: error }, "WebSocket operation failed");
      }
      if (connection.readyState === undefined || connection.readyState === 1) {
        connection.send(JSON.stringify({ type: "error", error: formatNormalizedSocketError(normalized) }));
      }
    };

    connection.on("message", (raw: { toString(): string }) => {
      try {
        const message = JSON.parse(raw.toString()) as ClientMessage;
        if (message.type === "subscribe.activity") {
          terminals.watchActivity(connection, message.backendId, query.activity === "1" ? message.center : undefined);
          return;
        }
        if (query.activity === "1") return;
        if (message.type === "subscribe.task") {
          connection.send(JSON.stringify({ type: "subscribed", taskId: message.taskId }));
        }
        if (message.type === "approval.respond" && message.taskId && message.approvalId && message.decision) {
          void orchestrator.respondToApproval(message.taskId, message.approvalId, message.decision).catch(sendSocketError);
        }
        if (message.type === "terminal.open" && message.taskId) {
          void terminals.open(message.taskId, connection, {
            command: message.command,
            cols: message.cols,
            rows: message.rows,
          }).catch(sendSocketError);
        }
        if (message.type === "terminal.restart" && message.taskId) {
          void terminals.restart(message.taskId, connection, {
            command: message.command,
            cols: message.cols,
            rows: message.rows,
          }).catch(sendSocketError);
        }
        if (message.type === "terminal.clear" && message.taskId) {
          terminals.clear(message.taskId);
        }
        if (message.type === "terminal.input" && message.taskId && typeof message.data === "string") {
          terminals.write(message.taskId, message.data);
        }
        if (message.type === "terminal.resize" && message.taskId) {
          terminals.resize(message.taskId, message.cols, message.rows);
        }
        if (message.type === "terminal.stop" && message.taskId) {
          terminals.stop(message.taskId);
        }
        if (message.paneId !== undefined && message.type.startsWith("shell.")) {
          if (!terminals.shellLayouts || typeof message.paneId !== "string" || !/^(main|[a-f0-9-]{36})$/.test(message.paneId))
            throw new Error("Invalid Shell pane.");
        }
        if (message.type === "shell.open" && message.taskId) {
          void terminals.openProjectShell(message.taskId, connection, {
            startExited: message.startExited,
            cols: message.cols,
            rows: message.rows,
          }, message.paneId).catch(sendSocketError);
        }
        if (message.type === "shell.restart" && message.taskId) {
          void terminals.restartProjectShell(message.taskId, connection, {
            cols: message.cols,
            rows: message.rows,
          }, message.paneId).catch(sendSocketError);
        }
        if (message.type === "shell.clear" && message.taskId) {
          terminals.clearProjectShell(message.taskId, message.paneId);
        }
        if (message.type === "shell.input" && message.taskId && typeof message.data === "string") {
          terminals.writeProjectShell(message.taskId, message.data, message.paneId);
        }
        if (message.type === "shell.resize" && message.taskId) {
          terminals.resizeProjectShell(message.taskId, message.cols, message.rows, message.paneId);
        }
        if (message.type === "shell.stop" && message.taskId) {
          terminals.stopProjectShell(message.taskId, message.paneId);
        }
      } catch {
        connection.send(JSON.stringify({ type: "error", error: "Invalid client message." }));
      }
    });

    connection.on("close", () => {
      terminals.detach(connection);
      unsubscribe();
    });
  });

  return {
    app,
    activate() {
      terminals.captures = captures;
    },
  };
}

export interface RejectableSocket {
  close(code?: number, data?: string): void;
  off?(event: "close" | "error", listener: () => void): unknown;
  once?(event: "close" | "error", listener: () => void): unknown;
  pause?(): void;
  terminate?(): void;
}

export function rejectSocket(connection: RejectableSocket, reason: string, timeoutMs = 500): void {
  connection.pause?.();
  const clear = () => {
    clearTimeout(timer);
    connection.off?.("close", clear);
  };
  const timer = setTimeout(() => {
    connection.off?.("close", clear);
    connection.terminate?.();
  }, timeoutMs);
  timer.unref?.();
  connection.once?.("close", clear);
  connection.once?.("error", clear);
  connection.close(1008, reason);
}

interface TerminalSocket {
  send(data: string): void;
  readyState?: number;
}

interface WorkbenchApiError {
  code: string;
  error: string;
  hint?: string;
  message: string;
  statusCode: number;
}

export function normalizeApiError(error: unknown): WorkbenchApiError {
  const source = (error && typeof error === "object" ? error : {}) as { code?: unknown; message?: unknown; statusCode?: unknown };
  const rawMessage = typeof source.message === "string" && source.message.trim() ? source.message : "Unexpected server error.";
  const code = typeof source.code === "string" ? source.code : undefined;

  if (code === "FST_ERR_CTP_EMPTY_JSON_BODY") {
    return {
      code,
      error: "Bad Request",
      hint: "Send an empty object body `{}` or omit the JSON content-type for requests with no body.",
      message: "Request body is empty while Content-Type is application/json.",
      statusCode: 400,
    };
  }

  if (code === "FST_ERR_VALIDATION") {
    return apiError(400, "BAD_REQUEST", simplifyServerError(rawMessage), "Check the request payload and try again.");
  }

  if (
    typeof source.statusCode === "number" &&
    source.statusCode >= 400 &&
    (code === "PULL_ERROR" || code === "NOT_FOUND" || code === "PATH_ESCAPE" || code === "INVALID_SESSION_FILE" || code === "SESSION_FILE_TOO_LARGE" || code === "INVALID_PATH")
  ) {
    return apiError(source.statusCode, code, simplifyServerError(rawMessage));
  }

  if (rawMessage.startsWith("Missing required field:")) {
    return apiError(400, "BAD_REQUEST", simplifyServerError(rawMessage), "Check the request payload and include the required field.");
  }
  if (/\bgh\b/i.test(rawMessage) && (/not found/i.test(rawMessage) || rawMessage.includes("auth"))) {
    return apiError(424, "GITHUB_CLI_UNAVAILABLE", simplifyServerError(rawMessage), "Install and authenticate `gh`, or use branch/push output to create the PR manually.");
  }
  if (rawMessage.includes("not found") || rawMessage.includes("Not found")) {
    return apiError(404, "NOT_FOUND", simplifyServerError(rawMessage), "Refresh the page and verify the project or session still exists.");
  }
  if (rawMessage.includes("already running")) {
    return apiError(409, "SESSION_BUSY", simplifyServerError(rawMessage), "Wait for the current turn to finish, or stop it before sending another message.");
  }
  if (rawMessage.includes("No session changes") || rawMessage.includes("No snapshot")) {
    return apiError(409, "NO_ACTIONABLE_CHANGES", simplifyServerError(rawMessage), "Continue the session until it creates changes, or choose another session.");
  }
  if (rawMessage.includes("local changes") || rawMessage.includes("conflict") || rawMessage.includes("Patch does not apply cleanly")) {
    return apiError(409, "APPLY_CONFLICT", simplifyServerError(rawMessage), "Review the Apply panel. Use export patch, create branch, or force apply only when you understand the overwrite risk.");
  }
  if (rawMessage.includes("Permission denied")) {
    return apiError(403, "PERMISSION_DENIED", simplifyServerError(rawMessage), "Check filesystem ownership and repository permissions for the worktree and original repository.");
  }
  if (rawMessage.includes("Failed to initialize checkpointing") && rawMessage.includes("initial-branch")) {
    return apiError(500, "BACKEND_CHECKPOINT_FAILED", simplifyServerError(rawMessage), "Upgrade Git or restart Workbench with Gemini checkpointing disabled.");
  }
  if (/['"`]origin['"`]|\bremote origin\b|\borigin remotes?\b|\bNo such remote\b/i.test(rawMessage) || rawMessage.includes("push branch")) {
    return apiError(409, "GIT_REMOTE_UNAVAILABLE", simplifyServerError(rawMessage), "Check the repository origin remote and push permissions.");
  }

  const explicitStatus = typeof source.statusCode === "number" && source.statusCode >= 400 ? source.statusCode : 500;
  return apiError(
    explicitStatus,
    code ?? "INTERNAL_ERROR",
    explicitStatus >= 500 ? "Internal server error" : simplifyServerError(rawMessage),
    explicitStatus >= 500 ? undefined : "Open diagnostics for the session and retry after checking the underlying command output.",
  );
}

export function formatSocketError(error: unknown): string {
  return formatNormalizedSocketError(normalizeApiError(error));
}

function formatNormalizedSocketError(normalized: WorkbenchApiError): string {
  if (normalized.statusCode >= 500) {
    return "Internal server error";
  }
  const simplified = simplifyServerError(normalized.message);
  const sanitized = simplified
    .replace(/\bfile:\/\/[^\s'"`),;]+/gi, "[REDACTED_PATH]")
    .replace(/\\\\[^\s'"`),;\\]+\\[^\s'"`),;]+/g, "[REDACTED_PATH]")
    .replace(/\b[A-Za-z]:\\[^\s'"`),;]+/g, "[REDACTED_PATH]")
    .replace(/(^|[\s'"`(=:])\/[^\s'"`),;]+/g, "$1[REDACTED_PATH]")
    .replace(/\s+at\s+[^\r\n]+(?:\([^\r\n]*\))?/g, "");
  return sanitized.trim() || "Request failed.";
}

function apiError(statusCode: number, code: string, message: string, hint?: string): WorkbenchApiError {
  return {
    code,
    error: statusCode >= 500 ? "Internal Server Error" : statusCode >= 400 ? "Request Error" : "Error",
    hint,
    message,
    statusCode,
  };
}

function simplifyServerError(value: string): string {
  return value
    .replace(/\nusage: git init[\s\S]*$/m, "")
    .replace(/\r?\n\s+at\s+[^\r\n]+/g, "")
    .replace(/\n\s+/g, "\n")
    .trim();
}

interface TerminalHandle {
  activity?: AgentActivity;
  privateCodex?: boolean;
  stopping?: boolean;
  displayName?: string;
  working?: boolean;
  paneId?: string;
  shellId: string;
  inputRevision: number;
  shellPrompt?: ShellPromptReadiness;
  buffer: string[];
  screen: HeadlessTerminal;
  serializer: SerializeAddon;
  mouseEncoding: () => string;
  channel: "agent" | "project-shell";
  cols: number;
  command: string;
  cwd: string;
  diffRefresh?: NodeJS.Timeout;
  disposed?: boolean;
  exited?: {
    exitCode: number;
  };
  obsolete?: boolean;
  recordedStart?: boolean;
  reportedCodexSessionId?: string;
  reportedClaudeSessionId?: string;
  reportedCopilotSessionId?: string;
  reportedGeminiSessionId?: string;
  reportedQwenSessionId?: string;
  sessionLinkRefresh?: NodeJS.Timeout;
  process: IPty;
  rows: number;
  subscribers: Set<TerminalSocket>;
  task: Task;
}

class TerminalOpenAbortedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TerminalOpenAbortedError";
  }
}

type ActivitySink = Pick<ActivityCenter, "watch" | "detach" | "transition" | "rename" | "remove" | "close">;
const noActivity: ActivitySink = {
  watch() {},
  detach() {},
  transition() {},
  rename() {},
  remove() {},
  async close() {},
};

export class TerminalManager {
  captures?: Awaited<ReturnType<typeof registerCaptures>>;
  private closed = false;
  private readonly deletingCodex = new Set<string>();
  private readonly epochs = new Map<string, number>();
  private readonly sessions = new Map<string, TerminalHandle>();
  private readonly pendingAgentOpens = new Map<string, Promise<TerminalHandle>>();
  private readonly activitySubscribers = new Map<TerminalSocket, string>();
  readonly shellLayouts = new ShellLayouts();
  private codexCatalog = new Map<string, { title: string; taskId?: string }>();
  private readonly externalWorking = new Set<string>();
  private readonly codexTurns = new CodexTurnActivity(id => {
    if (!this.codexCatalog.has(id)) return false;
    // A managed PTY has richer signals, including decisions and interruptions.
    for (const handle of this.sessions.values()) {
      if (handle.channel === "agent" && handle.task.backendId === "codex" &&
          handle.task.agentSessionId === id && !handle.exited && !handle.obsolete) return false;
    }
    return true;
  }, (id, state) => {
    const source = this.codexCatalog.get(id);
    if (!source) return;
    const before = this.externalWorking.size;
    if (state === "working") this.externalWorking.add(id);
    else this.externalWorking.delete(id);
    if (this.externalWorking.size !== before) this.publishActivity("codex");
    this.center.transition({ backendId: "codex", sessionId: id, title: source.title }, state);
  });
  private readonly codexHistory = new CodexHistoryBridge();
  private readonly shellInputrc = new ShellInputrc();
  private readonly selectionRequests = new Map<string, { signature: string; result: Promise<{ sent: true }> }>();

  constructor(private readonly orchestrator: WorkbenchOrchestrator, private readonly center: ActivitySink = noActivity) {}

  captureReady(backend: string, session: string): void {
    for (const [key, handle] of this.sessions) {
      const task = handle.task;
      if (!["codex", "claude", "opencode", "hermes"].includes(task.backendId)) continue;
      if (handle.channel === "agent" && task.backendId === backend && captureTaskScope(task).session === session) {
        this.broadcast(key, { type: "capture.ready", taskId: task.id });
      }
    }
  }

  private checkCodexDeletion(backendId: string, sessionId?: string): void {
    if (backendId === "codex" && sessionId && this.deletingCodex.has(sessionId)) {
      throw Object.assign(new Error("This Codex session is being deleted."), { code: "CODEX_SESSION_BUSY", statusCode: 409 });
    }
  }

  private epoch(key: string): number {
    return this.epochs.get(key) ?? 0;
  }

  private bumpEpoch(key: string): number {
    const next = this.epoch(key) + 1;
    this.epochs.set(key, next);
    return next;
  }

  private isStale(key: string, startEpoch: number): boolean {
    return this.closed || this.epoch(key) !== startEpoch;
  }

  private assertActiveOpen(key: string, startEpoch: number): void {
    if (this.closed) {
      throw new TerminalOpenAbortedError("Terminal manager is closed.");
    }
    if (this.epoch(key) !== startEpoch) {
      throw new TerminalOpenAbortedError("Terminal session was closed or restarted while opening.");
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const key of new Set([...this.sessions.keys(), ...this.pendingAgentOpens.keys(), ...this.epochs.keys()])) {
      this.bumpEpoch(key);
    }
    this.pendingAgentOpens.clear();
    this.activitySubscribers.clear();
    this.codexTurns.close();
    this.externalWorking.clear();
    this.codexCatalog.clear();
    for (const [key, handle] of [...this.sessions]) {
      this.disposeHandle(key, handle, true);
    }
    this.sessions.clear();
    this.selectionRequests.clear();
    this.shellLayouts.clearAll();
    await Promise.all([this.codexHistory.close(), this.shellInputrc.close()]);
  }

  private sharedAgentOpen(key: string, operation: (startEpoch: number) => Promise<TerminalHandle>): Promise<TerminalHandle> {
    if (this.closed) return Promise.reject(new TerminalOpenAbortedError("Terminal manager is closed."));
    const existing = this.sessions.get(key);
    if (existing && !existing.exited) return Promise.resolve(existing);
    const pending = this.pendingAgentOpens.get(key);
    if (pending) return pending;
    const startEpoch = this.epoch(key);
    const opening = operation(startEpoch);
    const tracked = opening.finally(() => {
      if (this.pendingAgentOpens.get(key) === tracked) this.pendingAgentOpens.delete(key);
    });
    this.pendingAgentOpens.set(key, tracked);
    return tracked;
  }

  watchActivity(socket: TerminalSocket, backendId?: string, mode?: ClientMessage["center"]): void {
    const centerMode = mode === "badge" || mode === "open" ? mode : undefined;
    if (centerMode) this.center.watch(socket, centerMode);
    else this.center.detach(socket);
    if (backendId !== "codex" && backendId !== "claude" && backendId !== "opencode" &&
        backendId !== "hermes" && backendId !== "all") {
      this.activitySubscribers.delete(socket);
      if (centerMode) this.send(socket, { type: "session.activity", activity: [] });
      return;
    }
    if (!centerMode || this.activitySubscribers.get(socket) !== backendId) {
      this.activitySubscribers.set(socket, backendId);
      this.send(socket, this.activitySnapshot(backendId));
    }
  }

  observeCodex(sessions: NativeCliSession[]): void {
    // Reuse the normal catalog. Do not keep previews or refresh the CLI for Activity.
    const present = new Map<string, { title: string; taskId?: string }>();
    let added = false;
    for (const session of sessions) {
      if (!this.codexCatalog.has(session.id)) added = true;
      present.set(session.id, {
        title: session.customization?.name || session.displayName || session.id.slice(0, 8),
        taskId: session.taskId,
      });
    }
    for (const id of this.externalWorking) if (!present.has(id)) this.forgetCodex(id);
    this.codexCatalog = present;
    if (sessions.length) this.codexTurns.start(added);
    else this.codexTurns.close();
  }

  forgetCodex(id: string): void {
    const title = this.codexCatalog.get(id)?.title || id.slice(0, 8);
    this.codexCatalog.delete(id);
    this.codexTurns.forget(id);
    if (this.externalWorking.delete(id)) {
      this.center.transition({ backendId: "codex", sessionId: id, title }, "idle");
      this.publishActivity("codex");
    }
  }

  renameActivity(backend: string, sessionId: string, name?: string): void {
    const entry = backend === "codex" ? this.codexCatalog.get(sessionId) : undefined;
    if (entry) entry.title = name || sessionId.slice(0, 8);
    let title = name;
    for (const handle of this.sessions.values()) {
      if (handle.channel !== "agent" || handle.task.backendId !== backend || handle.task.agentSessionId !== sessionId) continue;
      handle.displayName = name;
      title ??= handle.task.title;
    }
    this.center.rename(backend, sessionId, title || sessionId.slice(0, 8));
  }

  private activitySnapshot(backendId: string): ServerMessage {
    const activity: SessionActivity[] = [];
    const all = backendId === "all";
    if (all || backendId === "codex") {
      for (const sessionId of this.externalWorking) activity.push({
        backendId: "codex", sessionId, taskId: this.codexCatalog.get(sessionId)?.taskId ?? sessionId,
      });
    }
    for (const handle of this.sessions.values()) {
      const backend = handle.task.backendId;
      if (!handle.working || handle.exited || handle.obsolete || handle.channel !== "agent" || (!all && backend !== backendId)) continue;
      if (backend === "codex" || backend === "claude" || backend === "opencode" || backend === "hermes") {
        activity.push({ backendId: backend, taskId: handle.task.id, sessionId: handle.task.agentSessionId ?? handle.task.id });
      }
    }
    return { type: "session.activity", activity };
  }

  private publishActivity(backendId: string): void {
    for (const [socket, backend] of this.activitySubscribers) {
      if (backend !== backendId && backend !== "all") continue;
      try {
        socket.send(JSON.stringify(this.activitySnapshot(backend)));
      } catch {
        this.activitySubscribers.delete(socket);
      }
    }
  }

  async ensureClaudeHandoffTarget(sessionId: string): Promise<number> {
    if (this.closed) throw new TerminalOpenAbortedError("Terminal manager is closed.");
    const task = await this.orchestrator.openNativeSession({ backendId: "claude", sessionId });
    if (this.closed) throw new TerminalOpenAbortedError("Terminal manager is closed.");
    const key = terminalKey(task.id, "agent");
    const startEpoch = this.epoch(key);
    const handle = await this.sharedAgentOpen(key, async (openEpoch) => {
      const context = await this.orchestrator.sessionTerminalContext(task.id);
      this.assertActiveOpen(key, openEpoch);
      const existing = this.sessions.get(key);
      if (existing && !existing.exited) return existing;
      const executable = process.env.CLAUDE_CODE_COMMAND ?? "claude", args = ["--resume", sessionId];
      return this.start(key, "agent", task.id, context.task, context.worktreePath, 120, 32, [executable, ...args].map(shellQuote).join(" "), args);
    });
    this.assertActiveOpen(key, startEpoch);
    if (handle.obsolete || this.sessions.get(key) !== handle) {
      throw new TerminalOpenAbortedError("Terminal session was closed or restarted while opening.");
    }
    if (!handle.recordedStart) {
      handle.recordedStart = true;
      void this.orchestrator.recordTerminalStarted(task.id, handle.command, handle.cwd).catch(() => undefined);
    }
    return handle.process.pid;
  }

  async open(taskId: string, socket: TerminalSocket, size: { command?: string; cols?: number; rows?: number } = {}): Promise<void> {
    const key = terminalKey(taskId, "agent");
    const startEpoch = this.epoch(key);
    let handle: TerminalHandle;
    try {
      handle = await this.sharedAgentOpen(key, (openEpoch) => this.prepareAgentOpen(taskId, key, size, openEpoch));
    } catch (error) {
      if (error instanceof TerminalOpenAbortedError) return;
      throw error;
    }
    if (this.isStale(key, startEpoch) || handle.obsolete || this.sessions.get(key) !== handle) return;
    if (!handle.recordedStart) {
      handle.recordedStart = true;
      void this.orchestrator.recordTerminalStarted(taskId, handle.command, handle.cwd).catch(() => undefined);
    }
    const cols = clampTerminalSize(size.cols, 2, 240, 120);
    const rows = clampTerminalSize(size.rows, 1, 80, 32);
    if (!handle.exited && (handle.cols !== cols || handle.rows !== rows)) this.resize(taskId, cols, rows);
    await this.attachSocket(taskId, handle, socket);
  }

  private async prepareAgentOpen(taskId: string, key: string, size: { command?: string; cols?: number; rows?: number }, startEpoch: number): Promise<TerminalHandle> {
    this.assertActiveOpen(key, startEpoch);
    const context = await this.orchestrator.sessionTerminalContext(taskId);
    this.assertActiveOpen(key, startEpoch);
    this.checkCodexDeletion(context.task.backendId, context.task.agentSessionId);
    if (context.task.workspaceKind === "native" && context.task.agentSessionId &&
        ["codex", "claude", "opencode", "hermes"].includes(context.task.backendId)) {
      await this.captures?.beforeLaunch(context.task.backendId);
      this.assertActiveOpen(key, startEpoch);
    }
    validateAgentSessionId(context.task.backendId, context.task.agentSessionId);
    if (context.task.backendId === "hermes") validateHermesProfile(context.task.agentSessionProfile);
    const nativeArgs = context.task.workspaceKind === "native" && context.task.agentSessionId
      ? context.task.backendId === "codex"
        ? await codexResumeArgs(context.worktreePath, context.task.agentSessionId, undefined, async (socket) => {
          this.assertActiveOpen(key, startEpoch);
          return this.codexHistory.socket(socket);
        })
        : context.task.backendId === "claude" ? [context.task.agentSessionResumeMode === "resume" ? "--resume" : "--session-id", context.task.agentSessionId]
        : context.task.backendId === "opencode" ? ["-s", openCodeCliSessionId(context.task)!]
        : context.task.backendId === "hermes" ? hermesSessionResumeArgs(context.task.agentSessionId, context.task.agentSessionProfile) : undefined
      : undefined;
    this.assertActiveOpen(key, startEpoch);
    const cols = clampTerminalSize(size.cols, 2, 240, 120);
    const rows = clampTerminalSize(size.rows, 1, 80, 32);
    const executable = context.task.backendId === "opencode" ? process.env.OPENCODE_CLI_COMMAND ?? "opencode" : context.task.backendId === "hermes" ? process.env.HERMES_CLI_COMMAND ?? "hermes" : context.task.backendId === "claude" ? process.env.CLAUDE_CODE_COMMAND ?? "claude" : process.env.CODEX_CLI_COMMAND ?? "codex";
    const command = nativeArgs ? [executable, ...nativeArgs].map(shellQuote).join(" ")
      : normalizeTerminalCommand(size.command, context.task, context.worktreePath);
    const existing = this.sessions.get(key);
    if (existing && !existing.exited) return existing;
    this.checkCodexDeletion(context.task.backendId, context.task.agentSessionId);
    this.assertActiveOpen(key, startEpoch);
    const displayName = context.task.agentSessionId
      ? await this.orchestrator.nativeSessionName(context.task.backendId, context.task.agentSessionId)
      : undefined;
    this.assertActiveOpen(key, startEpoch);
    const handle = this.start(key, "agent", taskId, context.task, context.worktreePath, cols, rows, command, nativeArgs);
    handle.displayName = displayName;
    return handle;
  }

  remove(taskId: string): void {
    const agent = terminalKey(taskId, "agent");
    this.bumpEpoch(agent);
    this.pendingAgentOpens.delete(agent);
    const handle = this.sessions.get(agent);
    if (handle) {
      this.center.remove(handle.task.backendId, [handle.task.agentSessionId ?? handle.task.id], handle.task.agentSessionProfile);
      this.disposeHandle(agent, handle, true);
    }
    for (const pane of this.shellLayouts.get(taskId).tabs.flatMap(shellLeaves)) {
      const key = terminalKey(taskId, "project-shell", pane.id);
      this.bumpEpoch(key);
      this.pendingAgentOpens.delete(key);
    }
    this.closeProjectShells(taskId);
  }

  private disposeHandle(key: string, handle: TerminalHandle, kill: boolean): void {
    if (handle.disposed) return;
    handle.disposed = true;
    handle.obsolete = true;
    if (this.sessions.get(key) === handle) this.sessions.delete(key);
    if (handle.diffRefresh) {
      clearTimeout(handle.diffRefresh);
      handle.diffRefresh = undefined;
    }
    this.clearSessionLinkRefresh(handle);
    handle.activity?.dispose();
    if (kill && !handle.exited) {
      try { handle.process.kill(); } catch { /* The PTY may already be gone. */ }
    }
    handle.screen.dispose();
    handle.subscribers.clear();
  }

  async restart(taskId: string, socket: TerminalSocket, size: { command?: string; cols?: number; rows?: number } = {}): Promise<void> {
    const key = terminalKey(taskId, "agent");
    this.bumpEpoch(key);
    this.pendingAgentOpens.delete(key);
    const existing = this.sessions.get(key);
    if (existing) this.disposeHandle(key, existing, true);
    await this.open(taskId, socket, size);
  }

  clear(taskId: string): void {
    const handle = this.sessions.get(terminalKey(taskId, "agent"));
    if (!handle) {
      return;
    }
    handle.buffer = [];
    handle.screen.clear();
  }

  write(taskId: string, data: string): void {
    const handle = this.sessions.get(terminalKey(taskId, "agent"));
    if (!handle || handle.exited) {
      return;
    }
    handle.process.write(data);
  }

  resize(taskId: string, cols?: number, rows?: number): void {
    const handle = this.sessions.get(terminalKey(taskId, "agent"));
    if (!handle || handle.exited) {
      return;
    }
    handle.cols = clampTerminalSize(cols, 2, 240, handle.cols);
    handle.rows = clampTerminalSize(rows, 1, 80, handle.rows);
    handle.process.resize(handle.cols, handle.rows);
    handle.screen.resize(handle.cols, handle.rows);
    this.broadcastStatus(taskId, handle);
  }

  stop(taskId: string): void {
    const handle = this.sessions.get(terminalKey(taskId, "agent"));
    if (!handle || handle.exited) {
      return;
    }
    handle.stopping = true;
    handle.process.kill();
  }

  detach(socket: TerminalSocket): void {
    this.center.detach(socket);
    this.activitySubscribers.delete(socket);
    for (const [key, handle] of [...this.sessions]) {
      handle.subscribers.delete(socket);
      if (handle.exited && handle.subscribers.size === 0) {
        this.disposeHandle(key, handle, false);
      }
    }
  }

  async deleteCodexSession(sessionId: string) {
    this.checkCodexDeletion("codex", sessionId);
    this.deletingCodex.add(sessionId);
    try {
      const result = await this.orchestrator.deleteNativeCodexSession(sessionId, async () => {
        const agents = [...this.sessions.values()].filter((handle) => handle.channel === "agent" && !handle.exited &&
          handle.task.backendId === "codex" && handle.task.agentSessionId === sessionId);
        if (agents.some((handle) => handle.working)) {
          throw Object.assign(new Error("Codex is still working. Wait for it to finish or use Stop in Agent CLI before deleting."), { code: "CODEX_SESSION_BUSY", statusCode: 409 });
        }
        await Promise.all(agents.filter((handle) => handle.privateCodex).map((handle) => this.stopForDeletion(handle)));
      });
      for (const id of result.deletedTaskIds) this.remove(id);
      return result;
    } finally {
      this.deletingCodex.delete(sessionId);
    }
  }

  async stopClaudeSession(sessionId: string): Promise<void> {
    await Promise.all([...this.sessions.values()].filter((handle) => handle.channel === "agent" &&
      handle.task.backendId === "claude" && handle.task.agentSessionId === sessionId && !handle.exited)
      .map((handle) => this.stopForDeletion(handle)));
  }

  private stopForDeletion(handle: TerminalHandle): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      handle.obsolete = true;
      this.clearSessionLinkRefresh(handle);
      const failed = () => {
        clearTimeout(timer);
        exit.dispose();
        handle.obsolete = false;
        const codex = handle.task.backendId === "codex";
        const message = `${codex ? "Codex" : "Claude"} did not stop. The conversation was not deleted. Try again after it exits.`;
        reject(codex
          ? Object.assign(new Error(message), { code: "CODEX_SESSION_BUSY", statusCode: 409 })
          : new Error(message));
      };
      const timer = setTimeout(failed, 2000);
      const exit = handle.process.onExit(({ exitCode }) => {
        clearTimeout(timer);
        exit.dispose();
        handle.exited = { exitCode };
        this.disposeHandle(terminalKey(handle.task.id, "agent"), handle, false);
        resolve();
      });
      try {
        handle.process.kill();
      } catch {
        failed();
      }
    });
  }

  async changeShellLayout(taskId: string, change: ShellChange): Promise<ShellResult> {
    if (change.action !== "resize") this.shellLayouts.require(taskId, change.id);
    const key = terminalKey(taskId, "project-shell", change.id);
    const handle = this.sessions.get(key);
    if (change.action !== "resize" && !handle) await this.orchestrator.sessionTerminalContext(taskId);
    let cwd: string | undefined;
    if (handle && !handle.exited && change.action !== "rename") {
      const revision = handle.inputRevision;
      const info = await inspectSelectionShell(handle.process, change.action === "close").catch(() => undefined);
      if (change.action === "close") {
        // A competing input, a draft or an unknown foreground program is
        // never safe to discard without confirming that exact PTY/revision.
        const confirmed = change.confirm?.shellId === handle.shellId && change.confirm.revision === handle.inputRevision;
        if (!confirmed && !handle.exited && (!info?.idle || info.jobs || !handle.shellPrompt?.ready() || handle.inputRevision !== revision))
          return { layout: this.shellLayouts.get(taskId), confirm: { shellId: handle.shellId, revision: handle.inputRevision } };
      } else cwd = info?.cwd;
    }
    if (this.sessions.get(key) !== handle) throw Object.assign(new Error("Shell changed. Try again."), { statusCode: 409 });
    const before = this.shellLayouts.get(taskId);
    const result = this.shellLayouts.change(taskId, change, cwd);
    const subscribers = new Set<TerminalSocket>();
    for (const pane of before.tabs.flatMap(shellLeaves)) {
      const current = this.sessions.get(terminalKey(taskId, "project-shell", pane.id));
      if (current) for (const socket of current.subscribers) subscribers.add(socket);
    }
    if (change.action === "close") this.disposeShell(key);
    for (const socket of subscribers) {
      if (socket.readyState === 1) this.send(socket, { type: "shell.layout", taskId, shellLayout: result.layout });
    }
    return result;
  }

  private disposeShell(key: string): void {
    const handle = this.sessions.get(key);
    if (handle) this.disposeHandle(key, handle, true);
  }

  closeProjectShells(taskId: string): void {
    for (const pane of this.shellLayouts.get(taskId).tabs.flatMap(shellLeaves))
      this.disposeShell(terminalKey(taskId, "project-shell", pane.id));
    this.shellLayouts.forget(taskId);
  }

  async openProjectShell(taskId: string, socket: TerminalSocket, size: { cols?: number; rows?: number; startExited?: boolean } = {}, paneId = "main"): Promise<void> {
    const key = terminalKey(taskId, "project-shell", paneId);
    const startEpoch = this.epoch(key);
    let handle: TerminalHandle;
    try {
      // Showing a hidden split again must not relaunch a stopped command.
      const previous = this.sessions.get(key);
      handle = previous?.exited && size.startExited === false ? previous : await this.projectShell(taskId, paneId, size, socket);
    } catch (error) {
      if (error instanceof TerminalOpenAbortedError) return;
      throw error;
    }
    if (this.isStale(key, startEpoch) || handle.obsolete || this.sessions.get(key) !== handle) return;
    await this.attachSocket(taskId, handle, socket);
    const layout = this.shellLayouts.get(taskId);
    if (layout.version && socket.readyState === 1) this.send(socket, { type: "shell.layout", taskId, shellLayout: layout });
  }

  private async projectShell(taskId: string, paneId: string, size: { cols?: number; rows?: number } = {}, socket?: TerminalSocket): Promise<TerminalHandle> {
    const key = terminalKey(taskId, "project-shell", paneId);
    const startEpoch = this.epoch(key);
    this.assertActiveOpen(key, startEpoch);
    const context = await this.orchestrator.sessionTerminalContext(taskId);
    this.assertActiveOpen(key, startEpoch);
    this.shellLayouts.require(taskId, paneId);
    const cols = clampTerminalSize(size.cols, 2, 240, 120);
    const rows = clampTerminalSize(size.rows, 1, 80, 32);
    let existing = this.sessions.get(key);
    const shell = process.env.SHELL || "/bin/bash";
    const command = process.env.AGENT_WORKBENCH_PROJECT_SHELL_COMMAND?.trim() || `exec ${shellQuote(shell)} -l`;
    const inputrc = existing && !existing.exited ? undefined : await this.shellInputrc.path();
    this.assertActiveOpen(key, startEpoch);
    const inherited = this.shellLayouts.directory(paneId);
    const cwd = inherited && await access(inherited).then(() => true, () => false) ? inherited : context.worktreePath;
    this.shellLayouts.require(taskId, paneId);
    // A simultaneous socket attachment and confirmed run must share one PTY.
    existing = this.sessions.get(key);
    const viewers = existing && existing.exited ? [...existing.subscribers] : undefined;
    const handle = existing && !existing.exited ? existing : this.start(key, "project-shell", taskId, context.task, cwd, cols, rows, command, undefined, { INPUTRC: inputrc! });
    handle.paneId = paneId;
    if (viewers) {
      for (const viewer of viewers) { if (viewer !== socket && viewer.readyState === 1) handle.subscribers.add(viewer); }
      this.broadcastStatus(taskId, handle);
    }
    this.shellLayouts.started(paneId);
    if (existing && !existing.exited && (existing.cols !== cols || existing.rows !== rows)) this.resizeProjectShell(taskId, cols, rows, paneId);
    return handle;
  }

  async selectionTarget(taskId: string, paneId = "main"): Promise<ShellSelectionTarget> {
    if (typeof paneId !== "string" || !/^[a-zA-Z0-9-]{1,64}$/.test(paneId)) throw Object.assign(new Error("Invalid Shell pane."), { statusCode: 400 });
    const context = await this.orchestrator.sessionTerminalContext(taskId);
    this.shellLayouts.require(taskId, paneId);
    const handle = this.sessions.get(terminalKey(taskId, "project-shell", paneId));
    if (!handle || handle.exited) return { state: "new", paneId, cwd: this.shellLayouts.directory(paneId) ?? context.worktreePath, shellId: null, revision: 0 };
    const target: ShellSelectionTarget = { state: "blocked", paneId, cwd: handle.cwd, shellId: handle.shellId, revision: handle.inputRevision };
    try {
      const inspected = await inspectSelectionShell(handle.process);
      target.cwd = inspected.cwd;
      if (!inspected.idle) target.reason = "Shell is running another program. Wait for it to finish, then click Recheck Shell.";
      else if (!handle.screen.modes.bracketedPasteMode) target.reason = "Shell is not ready for multiline paste. Return to its prompt, then click Recheck Shell.";
      else if (handle.screen.buffer.active.type !== "normal") target.reason = "Shell is showing another terminal screen. Return to its prompt, then click Recheck Shell.";
      else if (!handle.shellPrompt?.ready()) target.reason = "Shell has unfinished input. Clear the input in Shell, then click Recheck Shell.";
      else target.state = "ready";
    } catch { target.reason = "Could not verify the Shell directory and empty prompt. Check Shell and try again."; }
    return target;
  }

  runSelection(taskId: string, request: RunShellSelectionRequest): Promise<{ sent: true }> {
    const key = `${taskId}:${request.requestId}`, signature = JSON.stringify([request.content, request.target]);
    const existing = this.selectionRequests.get(key);
    if (existing) {
      if (existing.signature !== signature) return Promise.reject(Object.assign(new Error("This execution request was already used. Review the selection again."), { statusCode: 409 }));
      return existing.result;
    }
    const result = this.sendSelection(taskId, request);
    this.selectionRequests.set(key, { signature, result });
    if (this.selectionRequests.size > 128) this.selectionRequests.delete(this.selectionRequests.keys().next().value!);
    return result;
  }

  private async sendSelection(taskId: string, { content, target }: RunShellSelectionRequest): Promise<{ sent: true }> {
    const reject = (message: string): never => { throw Object.assign(new Error(message), { statusCode: 409 }); };
    if (!content.trim() || content.length > SHELL_SELECTION_LIMIT || new RegExp(PROMPT_CONTROL_PATTERN).test(content)) reject("Select commands without terminal control characters.");
    const paneId = target.paneId ?? "main";
    let current = await this.selectionTarget(taskId, paneId);
    if (current.shellId !== target.shellId || current.revision !== target.revision || current.cwd !== target.cwd) reject("Shell changed since this preview. Review the updated destination before running.");
    if (current.state === "blocked") reject(current.reason!);
    const handle = current.state === "new" ? await this.projectShell(taskId, paneId) : this.sessions.get(terminalKey(taskId, "project-shell", paneId));
    if (!handle) return reject("Shell changed. Review the destination and try again.");
    if (current.state === "new") {
      // Wait only for a shell explicitly started by this confirmed request.
      const deadline = Date.now() + 3000;
      while (!handle.shellPrompt?.ready() && !handle.exited && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 30));
      current = await this.selectionTarget(taskId, paneId);
      if (current.cwd !== target.cwd || current.revision !== 0) reject("The new Shell changed. Review its destination before running.");
    } else current = await this.selectionTarget(taskId, paneId);
    if (current.state !== "ready" || !handle.shellPrompt?.ready() || current.shellId !== handle.shellId || current.revision !== handle.inputRevision || current.cwd !== target.cwd ||
        target.shellId !== null && current.revision !== target.revision || this.sessions.get(terminalKey(taskId, "project-shell", paneId)) !== handle || handle.exited) reject(current.reason ?? "Shell changed. Review the destination and try again.");
    // One write keeps paste and the final Enter together. No leading/trailing
    // prompt padding, AI rewriting, shell interpolation or automatic retries.
    handle.shellPrompt?.input(content);
    handle.inputRevision++;
    handle.process.write(`\x1b[200~${content.replace(/\r\n?/g, "\n")}\x1b[201~\r`);
    return { sent: true };
  }

  async restartProjectShell(taskId: string, socket: TerminalSocket, size: { cols?: number; rows?: number } = {}, paneId = "main"): Promise<void> {
    const key = terminalKey(taskId, "project-shell", paneId);
    this.bumpEpoch(key);
    const existing = this.sessions.get(key);
    if (existing) this.disposeHandle(key, existing, true);
    await this.openProjectShell(taskId, socket, size, paneId);
  }

  clearProjectShell(taskId: string, paneId = "main"): void {
    const handle = this.sessions.get(terminalKey(taskId, "project-shell", paneId));
    if (handle) {
      handle.buffer = [];
      handle.screen.clear();
    }
  }

  writeProjectShell(taskId: string, data: string, paneId = "main"): void {
    const handle = this.sessions.get(terminalKey(taskId, "project-shell", paneId));
    if (!handle || handle.exited) {
      return;
    }
    if (handle.shellPrompt?.input(data)) handle.inputRevision++;
    handle.process.write(data);
  }

  resizeProjectShell(taskId: string, cols?: number, rows?: number, paneId = "main"): void {
    const handle = this.sessions.get(terminalKey(taskId, "project-shell", paneId));
    if (!handle || handle.exited) {
      return;
    }
    handle.cols = clampTerminalSize(cols, 2, 240, handle.cols);
    handle.rows = clampTerminalSize(rows, 1, 80, handle.rows);
    handle.process.resize(handle.cols, handle.rows);
    handle.screen.resize(handle.cols, handle.rows);
    this.broadcastStatus(taskId, handle);
  }

  stopProjectShell(taskId: string, paneId = "main"): void {
    const handle = this.sessions.get(terminalKey(taskId, "project-shell", paneId));
    if (!handle || handle.exited) {
      return;
    }
    handle.process.kill();
  }

  private start(key: string, channel: "agent" | "project-shell", taskId: string, task: Task, cwd: string, cols: number, rows: number, command: string, nativeArgs?: string[], extraEnv: Record<string, string> = {}): TerminalHandle {
    if (this.closed) throw new TerminalOpenAbortedError("Terminal manager is closed.");
    const existing = this.sessions.get(key);
    if (existing && !existing.exited) return existing;
    if (existing) this.disposeHandle(key, existing, false);
    const shell = process.env.SHELL || "/bin/bash";
    const nativeWorkspace = task.workspaceKind === "native";
    const guardedCommand = terminalWorktreeCommand(command, cwd, channel === "project-shell" ? "session worktree" : "isolated worktree", nativeWorkspace);
    let env = sanitizedChildEnv(extraEnv);
    delete env.GEMINI_CLI_IDE_WORKSPACE_PATH;
    delete env.NO_COLOR;
    const nativeAgent = nativeWorkspace && channel === "agent" && ["codex", "claude", "opencode", "hermes"].includes(task.backendId);
    if (nativeAgent && task.backendId === "codex") env = codexBrowserEnvironment(env);
    let args: string[];
    if (nativeAgent) {
      if (!task.agentSessionId) throw new Error("The agent session has no native session ID.");
      if (!nativeArgs) throw new Error("The agent session has no valid native terminal arguments.");
      args = nativeArgs;
    } else {
      args = ["-lc", guardedCommand];
    }
    const executable = nativeAgent ? task.backendId === "opencode" ? process.env.OPENCODE_CLI_COMMAND ?? "opencode" : task.backendId === "hermes" ? process.env.HERMES_CLI_COMMAND ?? "hermes" : task.backendId === "claude" ? process.env.CLAUDE_CODE_COMMAND ?? "claude" : process.env.CODEX_CLI_COMMAND ?? "codex" : shell;
    const processHandle = loadNodePty().spawn(executable, args, {
      cols,
      cwd,
      env: {
        ...env,
        AGENT_WORKBENCH_SESSION_ID: task.id,
        AGENT_WORKBENCH_AGENT_SESSION_ID: task.agentSessionId ?? "",
        AGENT_WORKBENCH_CAPTURE_BACKEND: nativeAgent ? task.backendId : "",
        AGENT_WORKBENCH_CAPTURE_PROFILE: task.agentSessionProfile ?? "default",
        AGENT_WORKBENCH_DISPLAY_SESSION_ID: displaySessionId(task),
        AGENT_WORKBENCH_WORKTREE: cwd,
        AGENT_WORKBENCH_WORKTREE_REAL: cwd,
        COLORTERM: "truecolor",
        FORCE_COLOR: "3",
        PWD: cwd,
        TERM: "xterm-256color",
      },
      name: "xterm-256color",
      rows,
    });
    const screen = new headless.Terminal({ cols, rows, scrollback: TERMINAL_SCROLLBACK, theme: TERMINAL_THEME, allowProposedApi: true });
    const serializer = new serialize.SerializeAddon();
    screen.loadAddon(serializer);
    const header = nativeWorkspace ? "" : `\r\n[Agent Workbench ${channel === "project-shell" ? "project shell" : "terminal"}]\r\ncommand: ${command}\r\ncwd: ${cwd}\r\n\r\n`;
    if (header) screen.write(header);
    const handle: TerminalHandle = {
      privateCodex: task.backendId === "codex" && nativeAgent && !nativeArgs?.includes("--remote"),
      shellId: randomUUID(), inputRevision: 0,
      shellPrompt: channel === "project-shell" ? new ShellPromptReadiness(screen) : undefined,
      buffer: header ? [header] : [],
      screen,
      serializer,
      mouseEncoding: trackMouseEncoding(screen),
      channel,
      cols,
      command,
      cwd,
      process: processHandle,
      rows,
      subscribers: new Set(),
      task,
    };
    this.sessions.set(key, handle);
    if (channel === "agent" && (task.backendId === "codex" || task.backendId === "claude" || task.backendId === "opencode" || task.backendId === "hermes")) {
      const activityBackend = task.backendId as SessionActivity["backendId"];
      const sessionId = task.agentSessionId!;
      handle.activity = new AgentActivity(screen, (working) => {
        handle.working = working;
        this.publishActivity(task.backendId);
      }, task.backendId === "opencode" ? () => openCodeSessionWorking(task.agentSessionId ?? "") : undefined, state => {
        if (!nativeAgent || (handle.stopping && state !== "idle")) return;
        if (activityBackend === "codex" && this.externalWorking.delete(sessionId)) {
          this.codexTurns.forget(sessionId);
          this.publishActivity("codex");
        }
        this.center.transition({
          backendId: activityBackend,
          sessionId,
          title: handle.displayName || task.title,
          profile: task.agentSessionProfile,
        }, state);
      });
      if (nativeAgent && task.backendId === "codex") handle.activity.watchCodex();
    }
    screen.onData((data) => {
      if (!handle.exited && !handle.obsolete) processHandle.write(data);
    });
    // The headless emulator does not implement default-color queries. Codex
    // uses these to choose readable highlights against the actual background.
    for (const [code, color] of [[10, TERMINAL_THEME.foreground], [11, TERMINAL_THEME.background]] as const) {
      screen.parser.registerOscHandler(code, (data) => {
        if (data !== "?") return false;
        const rgb = [...color.slice(1).matchAll(/../g)].map(([channel]) => channel + channel).join("/");
        if (!handle.exited && !handle.obsolete) processHandle.write(`\x1b]${code};rgb:${rgb}\x1b\\`);
        return true;
      });
    }
    if (channel === "agent") {
      this.scheduleSessionLinkRefresh(taskId, handle);
    }

    processHandle.onData((data) => {
      if (handle.obsolete || this.sessions.get(key) !== handle) return;
      appendTerminalBuffer(handle, data);
      if (channel === "agent") {
        this.captureNativeSessionFromTerminal(taskId, handle);
        if (!nativeWorkspace) this.scheduleDiffRefresh(taskId, handle);
      }
      screen.write(data, () => {
        if (handle.obsolete || this.sessions.get(key) !== handle) return;
        this.broadcast(key, { paneId: handle.paneId, type: channel === "project-shell" ? "shell.output" : "terminal.output", taskId, data });
        handle.activity?.output();
      });
    });
    processHandle.onExit(({ exitCode }) => {
      if (handle.obsolete || this.sessions.get(key) !== handle) return;
      handle.exited = { exitCode };
      handle.activity?.dispose(exitCode !== 0 && !handle.stopping);
      if (handle.diffRefresh) {
        clearTimeout(handle.diffRefresh);
        handle.diffRefresh = undefined;
      }
      this.clearSessionLinkRefresh(handle);
      const message = `\r\n[process exited with code ${exitCode}]\r\n`;
      appendTerminalBuffer(handle, message);
      if (channel === "agent") {
        this.captureNativeSessionFromTerminal(taskId, handle);
      }
      screen.write(message, () => {
        if (handle.obsolete || this.sessions.get(key) !== handle) return;
        this.broadcast(key, { paneId: handle.paneId, type: channel === "project-shell" ? "shell.output" : "terminal.output", taskId, data: message });
        this.broadcastStatus(taskId, handle);
      });
      if (channel === "agent") {
        void this.orchestrator.recordTerminalExited(taskId, command, exitCode).catch(() => undefined);
        void this.orchestrator.refreshSessionDiff(taskId).catch(() => undefined);
      }
    });

    return handle;
  }

  private attachSocket(taskId: string, handle: TerminalHandle, socket: TerminalSocket): Promise<void> {
    const key = terminalKey(taskId, handle.channel, handle.paneId);
    if (this.closed || handle.obsolete || handle.disposed || this.sessions.get(key) !== handle) {
      return Promise.resolve();
    }
    return new Promise((resolve) => handle.screen.write("", () => {
      if (this.closed || handle.obsolete || handle.disposed || this.sessions.get(key) !== handle) {
        resolve();
        return;
      }
      if (socket.readyState !== 1) { resolve(); return; }
      this.sendStatus(socket, taskId, handle);
      this.send(socket, {
        paneId: handle.paneId,
        type: handle.channel === "project-shell" ? "shell.output" : "terminal.output",
        taskId,
        data: handle.serializer.serialize({ scrollback: TERMINAL_SCROLLBACK }) + handle.mouseEncoding(),
      });
      handle.subscribers.add(socket);
      resolve();
    }));
  }

  private captureNativeSessionFromTerminal(taskId: string, handle: TerminalHandle): void {
    if (handle.task.backendId === "opencode" || handle.task.backendId === "hermes") return; // The native ID is fixed before launch.
    if (handle.task.workspaceKind === "native" && handle.task.backendId === "claude" && handle.task.agentSessionId) return;
    if (handle.task.backendId === "codex") {
      this.captureCodexSessionFromTerminal(taskId, handle);
      return;
    }
    if (handle.task.backendId === "claude") {
      this.captureClaudeSessionFromTerminal(taskId, handle);
      return;
    }
    if (handle.task.backendId === "qwen") {
      this.captureQwenSessionFromTerminal(taskId, handle);
      return;
    }
    if (handle.task.backendId === "copilot") {
      this.captureCopilotSessionFromTerminal(taskId, handle);
      return;
    }
    this.captureGeminiSessionFromTerminal(taskId, handle);
  }

  private captureGeminiSessionFromTerminal(taskId: string, handle: TerminalHandle): void {
    const sessionId = extractGeminiResumeSessionId(handle.buffer.join(""));
    if (!sessionId || sessionId === handle.reportedGeminiSessionId) {
      return;
    }
    handle.reportedGeminiSessionId = sessionId;
    void this.orchestrator.recordTerminalGeminiSession(taskId, sessionId).catch(() => undefined);
  }

  private captureCodexSessionFromTerminal(taskId: string, handle: TerminalHandle): void {
    const sessionId = extractCodexResumeSessionId(handle.buffer.join(""));
    if (!sessionId || sessionId === handle.reportedCodexSessionId) {
      return;
    }
    handle.reportedCodexSessionId = sessionId;
    void this.orchestrator.recordTerminalCodexSession(taskId, sessionId).catch(() => undefined);
  }

  private captureClaudeSessionFromTerminal(taskId: string, handle: TerminalHandle): void {
    const sessionId = extractClaudeResumeSessionId(handle.buffer.join(""));
    if (!sessionId || sessionId === handle.reportedClaudeSessionId) {
      return;
    }
    handle.reportedClaudeSessionId = sessionId;
    void this.orchestrator.recordTerminalClaudeSession(taskId, sessionId).catch(() => undefined);
  }

  private captureQwenSessionFromTerminal(taskId: string, handle: TerminalHandle): void {
    const sessionId = extractQwenResumeSessionId(handle.buffer.join(""));
    if (!sessionId || sessionId === handle.reportedQwenSessionId) {
      return;
    }
    handle.reportedQwenSessionId = sessionId;
    void this.orchestrator.recordTerminalQwenSession(taskId, sessionId).catch(() => undefined);
  }

  private captureCopilotSessionFromTerminal(taskId: string, handle: TerminalHandle): void {
    const sessionId = extractCopilotResumeSessionId(handle.buffer.join(""));
    if (!sessionId || sessionId === handle.reportedCopilotSessionId) {
      return;
    }
    handle.reportedCopilotSessionId = sessionId;
    void this.orchestrator.recordTerminalCopilotSession(taskId, sessionId).catch(() => undefined);
  }

  private broadcast(key: string, message: ServerMessage): void {
    const handle = this.sessions.get(key);
    if (!handle) {
      return;
    }
    for (const socket of handle.subscribers) {
      this.send(socket, message);
    }
  }

  private broadcastStatus(taskId: string, handle: TerminalHandle): void {
    for (const socket of handle.subscribers) {
      this.sendStatus(socket, taskId, handle);
    }
  }

  private sendStatus(socket: TerminalSocket, taskId: string, handle: TerminalHandle): void {
    this.send(socket, {
      paneId: handle.paneId,
      type: handle.channel === "project-shell" ? "shell.status" : "terminal.status",
      taskId,
      terminal: {
        cols: handle.cols,
        command: handle.command,
        cwd: handle.cwd,
        exitCode: handle.exited?.exitCode,
        rows: handle.rows,
        status: handle.exited ? "exited" : "running",
      },
    });
  }

  private send(socket: TerminalSocket, message: ServerMessage): void {
    socket.send(JSON.stringify(message));
  }

  private scheduleDiffRefresh(taskId: string, handle: TerminalHandle): void {
    if (handle.diffRefresh) {
      clearTimeout(handle.diffRefresh);
    }
    handle.diffRefresh = setTimeout(() => {
      handle.diffRefresh = undefined;
      void this.orchestrator.refreshSessionDiff(taskId).catch(() => undefined);
    }, 900);
  }

  private scheduleSessionLinkRefresh(taskId: string, handle: TerminalHandle): void {
    this.clearSessionLinkRefresh(handle);
    if (handle.task.backendId === "opencode" || handle.task.backendId === "hermes") return;
    handle.sessionLinkRefresh = setInterval(() => {
      if (handle.exited || handle.obsolete) {
        this.clearSessionLinkRefresh(handle);
        return;
      }
      void this.orchestrator.recordTerminalNativeSessionCandidate(taskId).catch(() => undefined);
    }, 5000);
    handle.sessionLinkRefresh.unref();
  }

  private clearSessionLinkRefresh(handle: TerminalHandle): void {
    if (handle.sessionLinkRefresh) {
      clearInterval(handle.sessionLinkRefresh);
      handle.sessionLinkRefresh = undefined;
    }
  }
}

function normalizeTerminalCommand(command?: string, task?: Task, worktreePath?: string): string {
  if (task) validateAgentSessionId(task.backendId, task.agentSessionId);
  const requested = command?.trim() || process.env.AGENT_WORKBENCH_TERMINAL_COMMAND?.trim() || defaultTerminalCommand(task);
  if (task?.backendId === "opencode") {
    const executable = shellQuote(process.env.OPENCODE_CLI_COMMAND ?? "opencode");
    const sessionId = openCodeCliSessionId(task);
    return sessionId ? `${executable} -s ${shellQuote(sessionId)}` : executable;
  }
  if (task?.backendId === "hermes") {
    validateHermesProfile(task.agentSessionProfile);
    const executable = process.env.HERMES_CLI_COMMAND ?? "hermes";
    return task.agentSessionId
      ? [executable, ...hermesSessionResumeArgs(task.agentSessionId, task.agentSessionProfile)].map(shellQuote).join(" ")
      : shellQuote(executable);
  }
  if (task?.backendId === "codex") {
    const sessionId = nativeCodexCliSessionId(task);
    const cd = worktreePath ? ` --cd ${shellQuote(worktreePath)}` : "";
    const executable = shellQuote(process.env.CODEX_CLI_COMMAND ?? "codex");
    return sessionId ? `${executable} resume${cd} ${shellQuote(sessionId)}` : `${executable}${cd}`;
  }
  if (task?.backendId === "claude") {
    const sessionId = nativeClaudeCliSessionId(task);
    const executable = shellQuote(process.env.CLAUDE_CODE_COMMAND ?? "claude");
    if (sessionId) {
      return task.agentSessionResumeMode === "resume" ? `${executable} --resume ${shellQuote(sessionId)}` : `${executable} --session-id ${shellQuote(sessionId)}`;
    }
    return executable;
  }
  if (task?.backendId === "qwen") {
    const sessionId = nativeQwenCliSessionId(task);
    if (sessionId) {
      return task.agentSessionResumeMode === "resume" ? `qwen --resume ${shellQuote(sessionId)}` : `qwen --session-id ${shellQuote(sessionId)}`;
    }
    return "qwen";
  }
  if (task?.backendId === "copilot") {
    const sessionId = nativeCopilotCliSessionId(task);
    if (sessionId) {
      return `copilot --resume=${shellQuote(sessionId)}`;
    }
    return "copilot";
  }
  if (!task || (task.backendId !== "gemini" && task.backendId !== "gemini-acp")) {
    return requested;
  }
  const sessionId = nativeGeminiCliSessionId(task);
  return sessionId ? `gemini --resume ${shellQuote(sessionId)}` : "gemini";
}

function defaultTerminalCommand(task?: Task): string {
  if (task?.backendId === "opencode") {
    return "opencode";
  }
  if (task?.backendId === "hermes") {
    return "hermes";
  }
  if (task?.backendId === "codex") {
    return "codex";
  }
  if (task?.backendId === "claude") {
    return "claude";
  }
  if (task?.backendId === "qwen") {
    return "qwen";
  }
  if (task?.backendId === "copilot") {
    return "copilot";
  }
  return "gemini";
}

function terminalKey(taskId: string, channel: "agent" | "project-shell", paneId = "main"): string {
  if (channel === "agent") return taskId;
  return paneId === "main" ? `${taskId}:project-shell` : `${taskId}:project-shell:${paneId}`;
}

function terminalWorktreeCommand(command: string, cwd: string, label = "isolated worktree", silent = false): string {
  const quotedCwd = shellQuote(cwd);
  return [
    `expected_cwd="$(cd ${quotedCwd} && pwd -P)"`,
    `cd ${quotedCwd}`,
    `if [ "$(pwd -P)" != "$expected_cwd" ]; then echo "[Agent Workbench terminal] refused to start outside expected directory"; pwd -P; exit 70; fi`,
    ...(silent ? [] : [`echo "[Agent Workbench terminal] ${label}: $(pwd -P)"`]),
    command,
  ].join("; ");
}

function openCodeCliSessionId(task: Task): string | undefined {
  if (task.backendId !== "opencode" || !task.agentSessionId) return undefined;
  if (!OPENCODE_SESSION_ID.test(task.agentSessionId)) {
    throw Object.assign(new Error("Invalid OpenCode session ID."), { statusCode: 400, code: "INVALID_OPENCODE_SESSION_ID" });
  }
  return task.agentSessionId;
}

function displaySessionId(task: Task): string {
  if ((task.backendId === "opencode" || task.backendId === "hermes") && task.agentSessionId) return task.agentSessionId;
  return nativeGeminiCliSessionId(task) ?? nativeCodexCliSessionId(task) ?? nativeClaudeCliSessionId(task) ?? nativeQwenCliSessionId(task) ?? nativeCopilotCliSessionId(task) ?? task.id;
}

function nativeGeminiCliSessionId(task: Task): string | undefined {
  return task.agentSessionId &&
    (task.backendId === "gemini" || task.backendId === "gemini-acp") &&
    (task.agentSessionKind === "native-cli" || (task.agentSessionKind === undefined && task.agentSessionOrigin === "imported"))
    ? task.agentSessionId
    : undefined;
}

function nativeCodexCliSessionId(task: Task): string | undefined {
  return task.agentSessionId &&
    task.backendId === "codex" &&
    (task.agentSessionKind === "native-cli" || (task.agentSessionKind === undefined && task.agentSessionOrigin === "imported"))
    ? task.agentSessionId
    : undefined;
}

function nativeClaudeCliSessionId(task: Task): string | undefined {
  return task.agentSessionId &&
    task.backendId === "claude" &&
    (task.agentSessionKind === "native-cli" || (task.agentSessionKind === undefined && task.agentSessionOrigin === "imported"))
    ? task.agentSessionId
    : undefined;
}

function nativeQwenCliSessionId(task: Task): string | undefined {
  return task.agentSessionId &&
    task.backendId === "qwen" &&
    (task.agentSessionKind === "native-cli" || (task.agentSessionKind === undefined && task.agentSessionOrigin === "imported"))
    ? task.agentSessionId
    : undefined;
}

function nativeCopilotCliSessionId(task: Task): string | undefined {
  return task.agentSessionId &&
    task.backendId === "copilot" &&
    (task.agentSessionKind === "native-cli" || (task.agentSessionKind === undefined && task.agentSessionOrigin === "imported"))
    ? task.agentSessionId
    : undefined;
}

function isGeminiTerminalCommand(command: string): boolean {
  return command === "gemini" || /^gemini\s+--resume(?:=|\s+)/.test(command);
}

function isCodexTerminalCommand(command: string): boolean {
  return command === "codex" || /^codex\s+(resume|--cd|--no-alt-screen)(?:\s|$)/.test(command);
}

function isClaudeTerminalCommand(command: string): boolean {
  return command === "claude" || /^claude\s+(--resume|--session-id|-r)(?:=|\s|$)/.test(command);
}

function isQwenTerminalCommand(command: string): boolean {
  return command === "qwen" || /^qwen\s+(--resume|--session-id|-r)(?:=|\s|$)/.test(command);
}

function isCopilotTerminalCommand(command: string): boolean {
  return command === "copilot" || /^copilot\s+(--resume|--continue)(?:=|\s|$)/.test(command);
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

async function checkCommand(name: string, args: string[]): Promise<{ name: string; ok: boolean; output: string }> {
  return new Promise((resolve) => {
    const maxOutputBytes = 64 * 1024;
    const child = spawn(name, args, { env: sanitizedChildEnv(), stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let outputBytes = 0;
    let settled = false;
    let truncated = false;
    const finish = (result: { name: string; ok: boolean; output: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ name, ok: false, output: "timed out" });
    }, 10_000);
    timer.unref();
    const append = (chunk: string) => {
      if (truncated) return;
      const chunkBytes = Buffer.byteLength(chunk, "utf8");
      if (outputBytes + chunkBytes > maxOutputBytes) {
        output = Buffer.from(`${output}${chunk}`, "utf8").subarray(0, maxOutputBytes).toString("utf8");
        truncated = true;
        child.kill("SIGKILL");
        return;
      }
      output += chunk;
      outputBytes += chunkBytes;
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    child.on("error", (error) => {
      finish({ name, ok: false, output: error.message });
    });
    child.on("close", (exitCode) => {
      finish({ name, ok: exitCode === 0 && !truncated, output: output.trim() });
    });
  });
}

function clampTerminalSize(value: number | undefined, min: number, max: number, fallback: number): number {
  if (!value || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function appendTerminalBuffer(handle: TerminalHandle, data: string): void {
  handle.buffer.push(data);
  let size = handle.buffer.reduce((total, chunk) => total + chunk.length, 0);
  while (size > 200_000 && handle.buffer.length > 1) {
    size -= handle.buffer.shift()?.length ?? 0;
  }
}

function extractGeminiResumeSessionId(raw: string): string | undefined {
  const text = stripTerminalControl(raw);
  const resumeMatch = text.match(/gemini\s+--resume\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  if (resumeMatch?.[1]) {
    return resumeMatch[1];
  }
  return undefined;
}

function extractCodexResumeSessionId(raw: string): string | undefined {
  const text = stripTerminalControl(raw);
  const resumeMatch = text.match(/codex\s+resume\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  if (resumeMatch?.[1]) {
    return resumeMatch[1];
  }
  return undefined;
}

function extractClaudeResumeSessionId(raw: string): string | undefined {
  const text = stripTerminalControl(raw);
  const resumeMatch = text.match(/claude\s+(?:--resume|-r|--session-id)\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  if (resumeMatch?.[1]) {
    return resumeMatch[1];
  }
  return undefined;
}

function extractQwenResumeSessionId(raw: string): string | undefined {
  const text = stripTerminalControl(raw);
  const resumeMatch = text.match(/qwen\s+(?:--resume|-r)\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  if (resumeMatch?.[1]) {
    return resumeMatch[1];
  }
  return undefined;
}

function extractCopilotResumeSessionId(raw: string): string | undefined {
  const text = stripTerminalControl(raw);
  const resumeMatch = text.match(/copilot\s+--resume(?:=|\s+)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  if (resumeMatch?.[1]) {
    return resumeMatch[1];
  }
  const sessionMatch = text.match(/\bSession ID:\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  return sessionMatch?.[1];
}

function stripTerminalControl(value: string): string {
  return value
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\r/g, "\n");
}

async function requireToken(request: FastifyRequest, reply: FastifyReply, expected: string, bindHost: string): Promise<void> {
  if (!isAllowedHost(request.headers.host, bindHost)) {
    await reply.code(403).send({ error: "Forbidden host." });
    return;
  }

  const query = request.query as { token?: string };
  const provided = extractToken({
    authorization: request.headers.authorization,
    queryToken: query.token,
  });

  const origin = request.headers.origin;
  if (origin && !isAllowedOrigin(origin, request.headers.host, bindHost)) {
    await reply.code(403).send({ error: "Forbidden origin." });
    return;
  }

  if (!tokenMatches(provided, expected)) {
    await reply.code(401).send({ error: "Unauthorized." });
    return;
  }
}

if (isStandaloneServerEntry()) {
  void startStandaloneServer();
}

function isStandaloneServerEntry(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  const modulePath = fileURLToPath(import.meta.url);
  if (resolve(entry) !== resolve(modulePath)) {
    return false;
  }
  return modulePath.replaceAll("\\", "/").endsWith("/apps/server/src/index.ts");
}

async function startStandaloneServer(): Promise<void> {
  const started = await createWorkbenchServer();
  if (isAllInterfaces(started.host)) {
    console.warn("Warning: Agent Workbench is listening on all interfaces. Keep the token private and prefer SSH port forwarding when possible.");
  }
  console.log(`Agent Workbench running at: ${started.url}`);
}

function numberFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

async function findWebAsset(relativePath: string, subdir?: string): Promise<string | undefined> {
  if (!relativePath || relativePath.includes("\0")) {
    return undefined;
  }
  const here = dirname(fileURLToPath(import.meta.url));
  const distRoots = [
    resolve(process.cwd(), "apps/web/dist"),
    resolve(here, "../../apps/web/dist"),
    resolve(here, "../../../apps/web/dist"),
    resolve(here, "../../../../apps/web/dist"),
  ];

  for (const distRoot of distRoots) {
    const root = subdir ? resolve(distRoot, subdir) : distRoot;
    const candidate = resolve(root, relativePath);
    if (candidate !== root && !candidate.startsWith(`${root}${sep}`)) {
      continue;
    }
    try {
      const [realRoot, realCandidate] = await Promise.all([realpath(root), realpath(candidate)]);
      if (realCandidate !== realRoot && !realCandidate.startsWith(`${realRoot}${sep}`)) {
        continue;
      }
      const info = await stat(realCandidate);
      if (!info.isFile()) {
        continue;
      }
      return realCandidate;
    } catch {
      // Try the next candidate.
    }
  }
  return undefined;
}

async function browseDirectories(inputPath?: unknown, allowMissing = false): Promise<DirectoryBrowserResponse> {
  const requested = typeof inputPath === "string" ? inputPath.trim() : undefined;
  if (inputPath !== undefined && requested === undefined) {
    throw Object.assign(new Error("Invalid directory path."), { code: "INVALID_PATH", statusCode: 400 });
  }
  const directoryPath = allowMissing && requested
    ? await prepareSessionDirectory(requested, false)
    : resolve(requested || homedir());
  let dirents;
  try {
    dirents = await readdir(directoryPath, { withFileTypes: true });
  } catch (error) {
    if (allowMissing && requested && (error as NodeJS.ErrnoException).code === "ENOENT") {
      return { path: directoryPath, parentPath: dirname(directoryPath), homePath: homedir(), entries: [], gitRepository: false, missing: true };
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot open directory ${directoryPath}: ${message}`);
  }

  const entries = await Promise.all(
    dirents
      .filter((dirent) => dirent.isDirectory())
      .map(async (dirent) => {
        const path = join(directoryPath, dirent.name);
        return {
          gitRepository: await isGitRepositoryDirectory(path),
          hidden: dirent.name.startsWith("."),
          name: dirent.name,
          path,
        };
      }),
  );

  entries.sort((left, right) => {
    if (left.gitRepository !== right.gitRepository) {
      return left.gitRepository ? -1 : 1;
    }
    if (left.hidden !== right.hidden) {
      return left.hidden ? 1 : -1;
    }
    return left.name.localeCompare(right.name);
  });

  const parentPath = dirname(directoryPath);
  return {
    entries,
    gitRepository: await isGitRepositoryDirectory(directoryPath),
    parentPath: parentPath === directoryPath ? undefined : parentPath,
    path: directoryPath,
  };
}

async function isGitRepositoryDirectory(path: string): Promise<boolean> {
  try {
    await access(join(path, ".git"));
    return true;
  } catch {
    return false;
  }
}

function contentType(path: string): string {
  switch (extname(path)) {
    case ".css":
      return "text/css";
    case ".js":
      return "text/javascript";
    case ".svg":
      return "image/svg+xml";
    case ".png":
      return "image/png";
    case ".gif":
      return "image/gif";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    default:
      return "application/octet-stream";
  }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function extractHostHeaderHostname(hostHeader: string): string | undefined {
  const trimmed = hostHeader.trim();
  if (!trimmed || /[\s/@\\]/.test(trimmed)) {
    return undefined;
  }
  try {
    const parsed = new URL(`http://${trimmed}`);
    const normalized = trimmed.toLowerCase();
    if (parsed.username || parsed.password) {
      return undefined;
    }
    if (normalized !== parsed.host && normalized !== `${parsed.hostname}:80`) {
      return undefined;
    }
    return parsed.hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

function normalizeHostForProtocol(hostHeader: string, protocol: "http:" | "https:"): string | undefined {
  if (!extractHostHeaderHostname(hostHeader)) {
    return undefined;
  }
  try {
    return new URL(`${protocol}//${hostHeader.trim()}`).host.toLowerCase();
  } catch {
    return undefined;
  }
}

function isAllowedHost(requestHost: string | undefined, bindHost: string): boolean {
  if (!requestHost) {
    return false;
  }
  const hostname = extractHostHeaderHostname(requestHost);
  if (!hostname) {
    return false;
  }
  if (process.env.AGENT_WORKBENCH_ALLOW_REMOTE_ORIGIN === "1") {
    return true;
  }
  if (isAllInterfaces(bindHost)) {
    return true;
  }
  if (isLoopbackHost(hostname)) {
    return true;
  }
  const normalizedBind = formatUrlHost(bindHost).toLowerCase();
  if (hostname === normalizedBind || hostname === bindHost.toLowerCase()) {
    return true;
  }
  const publicHost = process.env.AGENT_WORKBENCH_WEB_PUBLIC_HOST?.trim().toLowerCase();
  if (publicHost && (hostname === publicHost || hostname === formatUrlHost(publicHost))) {
    return true;
  }
  return false;
}

function isAllowedOrigin(origin: string, requestHost?: string, bindHost?: string): boolean {
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    if (parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash || origin.endsWith("/") || /[?#]/.test(origin)) {
      return false;
    }
    if (requestHost) {
      const normalizedRequestHost = normalizeHostForProtocol(requestHost, parsed.protocol);
      if (normalizedRequestHost && parsed.host.toLowerCase() === normalizedRequestHost) {
        return true;
      }
    }
    const hostname = parsed.hostname.toLowerCase();
    if (isLoopbackHost(hostname)) {
      return true;
    }
    if (bindHost && !isAllInterfaces(bindHost)) {
      const normalizedBind = bindHost.trim().toLowerCase();
      if (hostname === normalizedBind || hostname === formatUrlHost(normalizedBind)) {
        return true;
      }
    }
    const configuredHost = process.env.AGENT_WORKBENCH_HOST?.trim().toLowerCase();
    if (configuredHost && !isAllInterfaces(configuredHost) && (hostname === configuredHost || hostname === formatUrlHost(configuredHost))) {
      return true;
    }
    const publicHost = process.env.AGENT_WORKBENCH_WEB_PUBLIC_HOST?.trim().toLowerCase();
    if (publicHost && (hostname === publicHost || hostname === formatUrlHost(publicHost))) {
      return true;
    }
    return process.env.AGENT_WORKBENCH_ALLOW_REMOTE_ORIGIN === "1";
  } catch {
    return false;
  }
}

export function createAccessUrls(host: string, port: number, token: string): StartedServer["urls"] {
  const localHosts: string[] = [];
  const networkHosts: string[] = [];

  if (isAllInterfaces(host)) {
    localHosts.push("127.0.0.1");
    networkHosts.push(...nonInternalIPv4Addresses());
  } else if (isLoopbackHost(host)) {
    localHosts.push(host);
  } else {
    networkHosts.push(host);
  }

  const local = unique(localHosts).map((urlHost) => createUrl(urlHost, port, token));
  const network = unique(networkHosts).map((urlHost) => createUrl(urlHost, port, token));
  return {
    local,
    network,
    all: unique([...network, ...local]),
  };
}

function nonInternalIPv4Addresses(): string[] {
  const addresses: string[] = [];
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) {
        addresses.push(entry.address);
      }
    }
  }
  return addresses;
}

function createUrl(host: string, port: number, token: string): string {
  return `http://${formatUrlHost(host)}:${port}/?token=${encodeURIComponent(token)}`;
}

function formatUrlHost(host: string): string {
  if (host.includes(":") && !host.startsWith("[")) {
    return `[${host}]`;
  }
  return host;
}

export function isAllInterfaces(host: string): boolean {
  return host === "0.0.0.0" || host === "::" || host === "[::]";
}

function isLoopbackHost(host: string): boolean {
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
