import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import websocket from "@fastify/websocket";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { access, readFile, readdir } from "node:fs/promises";
import { homedir, networkInterfaces } from "node:os";
import { dirname, extname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as pty from "node-pty";
import headless from "@xterm/headless";
import serialize from "@xterm/addon-serialize";
import { codexResumeArgs } from "./codexTerminal.js";
import { CodexHistoryBridge } from "./codexHistoryBridge.js";
import { socketTickets } from "./socketTickets.js";
import { VoiceApprovals } from "./voiceApprovals.js";
import { connectSideChat } from "./sideChat.js";
import { trackMouseEncoding } from "./terminalMouseEncoding.js";
import { ShellLayouts } from "./shellLayouts.js";
import { shellLeaves, type ShellChange, type ShellResult } from "@agent-workbench/protocol";
import { ShellInputrc } from "./shellInputrc.js";
import { inspectSelectionShell } from "./shellSelection.js";
import { ShellPromptReadiness } from "./shellPrompt.js";
import { SHELL_SELECTION_LIMIT, VOICE_WINDOW_MS, type ShellSelectionTarget, type RunShellSelectionRequest } from "@agent-workbench/protocol";
import { codexBrowserEnvironment } from "./codexBrowserEnvironment.js";
import { readLessonReply } from "./learnReplies.js";
import { registerPullRequests } from "./pullRequests.js";
export { reviewLibrary } from "./pullRequests.js";
import { registerNoteBoard } from "./noteBoard.js";
import { registerDocuments } from "./documents.js";
import { registerStudyNotes } from "./studyNotes.js";
import { registerBackups, type BackupState } from "./backups.js";
import { registerUploadCleanup } from "./uploadCleanup.js";
import { SessionHandoffs } from "./sessionHandoffs.js";
import { NativeSkillLibrary } from "./skillLibrary.js";
import { registerCaptures } from "./captures.js";
import { ActivityCenter } from "./activityCenter.js";
import { AgentActivity } from "./agentActivity.js";
import { SKILL_CONTENT_LIMIT, SKILL_NAME_PATTERN, type DeleteSkillRequest, type SaveSkillRequest } from "@agent-workbench/protocol";
import type { HandoffBackendId, HandoffFields } from "@agent-workbench/protocol";
import type { Terminal as HeadlessTerminal } from "@xterm/headless";
import type { SerializeAddon } from "@xterm/addon-serialize";
import { SessionGraphError, PROMPT_TITLE_LIMIT, PROMPT_CONTENT_LIMIT, PROMPT_CONTROL_PATTERN, SESSION_ICONS, TERMINAL_SCROLLBACK, TERMINAL_THEME } from "@agent-workbench/protocol";
import { assertSessionId, childEnvironment, redactSensitiveText, codexAnswerLines, CodexTurnActivity, EventBus, GitClient, WorkbenchOrchestrator, createLocalToken, createWorkbenchStore, extractToken, openCodeSessionWorking, readSessionQuestions } from "@agent-workbench/core";
import { ClaudeTerminalBackend, CodexTerminalBackend, CopilotTerminalBackend, GeminiAcpBackend, GeminiBackend, GenericPtyBackend, QwenTerminalBackend, OpenCodeTerminalBackend } from "@agent-workbench/adapters";
import type {
  ClientMessage,
  MixAction,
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
  NativeCliSession,
  NativeCliProjectSession,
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
  ActivityAction,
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

export interface ServerOptions {
  host?: string;
  port?: number;
  token?: string;
  storePath?: string;
  worktreeRoot?: string;
  logger?: boolean;
  skillHome?: string;
  mixProxy?: NodeJS.ProcessEnv;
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

// Session state lives for the lifetime of the host. Only the HTTP routes and
// handlers for newly connected sockets change during a managed restart.
export async function createSessionHost(options: ServerOptions) {
  const storePath = options.storePath ?? process.env.AGENT_WORKBENCH_STORE_PATH;
  const worktreeRoot = options.worktreeRoot ?? process.env.AGENT_WORKBENCH_WORKTREE_ROOT ?? join(homedir(), ".agent-workbench", "worktrees");
  const eventBus = new EventBus();
  const store = createWorkbenchStore(storePath);
  const orchestrator = new WorkbenchOrchestrator({
    mixProxy: options.mixProxy,
    store,
    git: new GitClient(),
    eventBus,
    backends: [new GeminiAcpBackend(), new GeminiBackend(), new CodexTerminalBackend(), new ClaudeTerminalBackend(), new OpenCodeTerminalBackend(), new QwenTerminalBackend(), new CopilotTerminalBackend(), new GenericPtyBackend()],
    worktreeRoot,
  });
  await orchestrator.init();
  const skills = new NativeSkillLibrary(options.skillHome);
  const center = new ActivityCenter(store.path + ".activity.json");
  orchestrator.mix.onActivity = (sessionId, title, state) => center.transition({ backendId: "brainstorm-mix", sessionId, title }, state);
  const terminals = new TerminalManager(orchestrator, center);
  const handoffs = new SessionHandoffs(store, orchestrator, (id) => terminals.ensureClaudeHandoffTarget(id));
  await Promise.all([handoffs.init(), center.init()]);

  const backups: BackupState = { busy: false, activitySnapshot: () => center.snapshot() };
  const handoffTimer = setInterval(() => { void handoffs.observeReplies().catch(() => undefined); }, 5000);
  handoffTimer.unref();
  return {
    worktreeRoot, eventBus, store, orchestrator, skills, center, terminals, handoffs, backups,
    async close() {
      clearInterval(handoffTimer);
      await backups.ready?.dispose();
      await orchestrator.mix.close();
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
  const { app, activate } = await prepareGateway(sessions, { ...options, host, port, token }, false);
  app.addHook("onClose", () => sessions.close());
  activate();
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
}

export async function prepareGateway(
  sessions: Awaited<ReturnType<typeof createSessionHost>>,
  options: ServerOptions & { host: string; port: number; token: string },
  managed: boolean,
) {
  const { host, port, token } = options;
  const { worktreeRoot, eventBus, store, orchestrator, skills, center, terminals, handoffs, backups } = sessions;
  const logRequests = options.logger ?? process.env.AGENT_WORKBENCH_LOGGER === "1";
  const app = Fastify({ logger: logRequests ? {
    serializers: {
      req: (req: FastifyRequest) => ({ method: req.method, url: redactSensitiveText(req.url.split("?", 1)[0] ?? "", token), remoteAddress: req.ip }),
      err: (error: Error) => ({
        type: error.name,
        message: redactSensitiveText(error.message, token),
        stack: redactSensitiveText(error.stack ?? "", token),
      }),
    },
  } : false });
  const tickets = socketTickets();
  function socketAuthorized(request: FastifyRequest): boolean {
    const origin = request.headers.origin;
    if (origin && !isAllowedOrigin(origin, request.headers.host)) return false;
    const protocols = request.headers["sec-websocket-protocol"];
    if (protocols !== undefined) return tickets.consume(request.url, protocols);
    // Existing tabs and non-browser clients can reconnect during an upgrade.
    return extractToken({
      authorization: request.headers.authorization, queryToken: (request.query as { token?: string }).token,
    }) === token;
  }
  // A retired router must never close established terminal and approval sockets.
  await app.register(websocket, managed ? { options: { clientTracking: false } } : {});

  // The default 404 message includes the full request URL, including legacy query credentials.
  app.setNotFoundHandler((request, reply) => {
    const path = redactSensitiveText(request.url.split("?", 1)[0] ?? "", token);
    reply.code(404).send({ message: "Route " + request.method + ":" + path + " not found", error: "Not Found", statusCode: 404 });
  });

  app.setErrorHandler((error, _request, reply) => {
    const normalized = normalizeApiError(error, token);
    reply.code(normalized.statusCode).send(normalized);
  });

  app.addHook("preHandler", async (request, reply) => {
    if (request.routeOptions.url === "/api/health") {
      return;
    }
    if (request.url.startsWith("/ws")) {
      return;
    }
    if (!request.url.startsWith("/api/")) {
      return;
    }
    if (isBackupDownload(request)) return;
    await requireToken(request, reply, token);
  });

  // Authenticate before accepting the larger browser library body.
  const isBackupDownload = registerBackups(app, store.path, backups, (request, reply) => requireToken(request, reply, token));
  registerUploadCleanup(app, backups);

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
    version: "0.1.0",
    features: { review: 1, checks: 1, docs: 1, backup: 1, backupProgress: 1, uploadCleanup: 1, mix: 1, learn: 1, studyNotes: 1, sideChat: 1, nativeSkills: 1, nativeSkillDeletion: 1, sessionActivity: 1, shellCommands: 1, shellPanes: terminals.shellLayouts ? 1 : undefined, nativeOpenCode: 1, capture: 1, voiceApproval: 1, approvalChoices: 1, voiceWindowMs: VOICE_WINDOW_MS },
    storagePath: store.path,
  }));

  app.get("/api/storage/status", async () => store.health());

  app.patch("/api/activity", {
    schema: { body: {
      type: "object", required: ["action"], additionalProperties: false,
      properties: { action: { type: "string", enum: ["readAll", "read", "unread", "mute", "unmute"] },
        id: { type: "string", minLength: 1, maxLength: 64 } },
    } },
  }, async (request, reply) => {
    const input = request.body as ActivityAction;
    if (input.action !== "readAll" && !input.id) return reply.code(400).send({ message: "Select an activity." });
    center.apply(input);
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
        envVar: "AGENT_WORKBENCH_MIX_TIMEOUT_MS",
        id: "brainstorm-mix",
        label: "Mix",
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
      allInterfaces: host === "0.0.0.0",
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
    const [node, git, gemini, codex, claude, opencode, qwen, copilot, storage] = await Promise.all([
      checkCommand("node", ["-v"]),
      checkCommand("git", ["--version"]),
      checkCommand(process.env.GEMINI_CLI_COMMAND ?? "gemini", ["--version"]),
      checkCommand(process.env.CODEX_CLI_COMMAND ?? "codex", ["--version"]),
      checkCommand(process.env.CLAUDE_CODE_COMMAND ?? "claude", ["--version"]),
      checkCommand(process.env.OPENCODE_CLI_COMMAND ?? "opencode", ["--version"]),
      checkCommand(process.env.QWEN_CODE_COMMAND ?? "qwen", ["--version"]),
      checkCommand(process.env.COPILOT_CLI_COMMAND ?? "copilot", ["--version"]),
      store.health(),
    ]);
    const usesJsonStore = extname(storage.path).toLowerCase() === ".json";
    return {
      checks: [node, git, gemini, codex, claude, opencode, qwen, copilot],
      host,
      port,
      storage: {
        backupExists: storage.backupExists,
        exists: storage.exists,
        lastRecovery: storage.lastRecovery,
        path: storage.path,
      },
      warnings: [
        host === "0.0.0.0" ? "Server is listening on all interfaces. Keep the token private and prefer SSH port forwarding." : undefined,
        usesJsonStore && !storage.backupExists ? "JSON storage backup has not been created yet." : undefined,
        gemini.ok ? undefined : "Gemini CLI is not available; structured Gemini ACP sessions will not work until it is installed and authenticated.",
        codex.ok ? undefined : "Codex CLI is not available; Codex terminal sessions will not work until it is installed and authenticated.",
        claude.ok ? undefined : "Claude Code is not available; Claude terminal sessions will not work until it is installed and authenticated.",
        qwen.ok ? undefined : "Qwen Code is not available; Qwen terminal sessions will not work until it is installed and authenticated.",
        copilot.ok ? undefined : "GitHub Copilot CLI is not available; Copilot terminal sessions will not work until it is installed and authenticated.",
      ].filter((warning): warning is string => Boolean(warning)),
    };
  });

  // Only the mobile entry point is inside the installed app's service-worker scope.
  app.get("/mobile/", async (_request, reply) => {
    reply.header("Referrer-Policy", "strict-origin");
    const index = await findWebAsset("mobile/index.html");
    if (!index) return reply.code(404).send({ error: "Web build not found." });
    return reply.type("text/html").header("Cache-Control", "no-store").send(createReadStream(index));
  });
  for (const file of ["app.webmanifest", "sw.js", "aw-192.png", "aw-512.png"]) {
    app.get("/mobile/" + file, async (_request, reply) => {
      const path = await findWebAsset(join("mobile", file));
      if (!path) return reply.code(404).send({ error: "Asset not found." });
      return reply.type(contentType(path)).header("Cache-Control", "no-cache").send(createReadStream(path));
    });
  }

  app.get("/", async (request, reply) => {
    reply.header("Referrer-Policy", "strict-origin").header("Cache-Control", "no-store");
    const indexPath = await findWebAsset("index.html");
    if (indexPath) {
      return reply.type("text/html").send(await readFile(indexPath, "utf8"));
    }

    const webHost = process.env.AGENT_WORKBENCH_WEB_PUBLIC_HOST ?? request.hostname.split(":")[0] ?? "127.0.0.1";
    const webPort = numberFromEnv("AGENT_WORKBENCH_WEB_PORT", 5173);
    const devUi = `http://${webHost}:${webPort}/`;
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
    <p>In development, open the Web UI at <a href="${devUi}">${devUi}</a> with your private sign-in link.</p>
    <p>Health endpoint: <code>/api/health</code></p>
  </body>
</html>`);
  });

  app.get("/assets/*", async (request, reply) => {
    const params = request.params as { "*": string };
    const assetPath = await findWebAsset(join("assets", params["*"]));
    if (!assetPath) {
      return reply.code(404).send({ error: "Asset not found." });
    }
    return reply.type(contentType(assetPath)).send(createReadStream(assetPath));
  });

  app.get("/api/filesystem/directories", async (request): Promise<DirectoryBrowserResponse> => {
    const query = request.query as { path?: string; allowMissing?: string };
    const directory = await browseDirectories(query.path, query.allowMissing === "1");
    return { ...directory, homePath: homedir() };
  });

  // Catalog folders may never have been imported as Workbench projects.
  // Pinning one must not create a project or bind its sessions.
  app.get("/api/project-pins", async () => store.listProjectPins());
  app.patch("/api/project-pins", async (request, reply) => {
    const body = request.body as { path?: unknown; pinned?: unknown } | undefined;
    if (typeof body?.path !== "string" || !isAbsolute(body.path) || body.path.length > 4096 ||
      body.path.includes("\0") || typeof body.pinned !== "boolean") {
      return reply.code(400).send({ error: "Invalid project pin." });
    }
    return store.setProjectPin(body.path, body.pinned);
  });
  app.get("/api/projects", async () => orchestrator.listProjects());

  app.get("/api/projects/:id/branches", async (request): Promise<ProjectBranchListResponse> => {
    const params = request.params as { id: string };
    return orchestrator.listProjectBranches(params.id);
  });

  app.post("/api/projects", async (request) => {
    const body = request.body as Partial<CreateProjectRequest>;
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
      setImmediate(() => terminals.stop(taskId));
    }
    return { ok: true, ...result };
  });

  app.get("/api/projects/:id/gemini-sessions", async (request): Promise<GeminiProjectSession[]> => {
    const params = request.params as { id: string };
    return orchestrator.listProjectGeminiSessions(params.id);
  });

  app.get("/api/projects/:id/native-sessions", async (request): Promise<NativeCliProjectSession[]> => {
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
  const sessionTask = async (id: string) => {
    const task = await store.getTask(id);
    if (!task) throw new Error("Session not found.");
    return task;
  };
  registerNoteBoard(app, store.path);
  const saveSessionNotes = registerStudyNotes(app, store.path, sessionTask, (id, text) => orchestrator.updateSessionNotes(id, text));
  const pulls = registerPullRequests(app, store.path);
  const captures = await registerCaptures(app, store.path, skills, sessionTask, item => terminals.captureReady(item.backend, item.session));
  const docSkills = typeof skills.bundledSkill !== "function" && typeof skills.captureSkill === "function"
    ? new NativeSkillLibrary(options.skillHome) : skills;
  const docs = await registerDocuments(app, store.path, docSkills,
    sessionTask, center, (backend, session, doc) => {
      if (doc.action === "review") doc.links = pulls.links(backend, session, true);
      TerminalManager.documentNotice(terminals, backend, session, doc);
    });
  app.get("/api/sessions/:id/skills", async (request, reply) => {
    reply.header("cache-control", "no-store");
    return skills.list(await sessionTask((request.params as { id: string }).id));
  });
  app.get("/api/sessions/:id/skills/:locationId/:name", async (request, reply) => {
    const { id, locationId, name } = request.params as { id: string; locationId: string; name: string };
    reply.header("cache-control", "no-store");
    return skills.get(await sessionTask(id), locationId, name);
  });
  const skillParamsSchema = { type: "object", required: ["id", "locationId", "name"], properties: {
    id: { type: "string", minLength: 1 }, locationId: { type: "string", pattern: "^[a-f0-9]{24}$" },
    name: { type: "string", maxLength: 64, pattern: SKILL_NAME_PATTERN },
  } };
  app.get("/api/sessions/:id/skills/:locationId/:name/deletion", { schema: { params: skillParamsSchema } }, async (request, reply) => {
    const { id, locationId, name } = request.params as { id: string; locationId: string; name: string };
    reply.header("cache-control", "no-store");
    return skills.previewDeletion(await sessionTask(id), locationId, name);
  });
  app.delete("/api/sessions/:id/skills/:locationId/:name", { bodyLimit: 16384, schema: {
    params: skillParamsSchema,
    body: { type: "object", additionalProperties: false, required: ["confirmedDirectory", "revision"], properties: {
      confirmedDirectory: { type: "string", minLength: 1, maxLength: 4096 }, revision: { type: "string", pattern: "^[a-f0-9]{64}$" },
    } },
  } }, async (request) => {
    const { id, locationId, name } = request.params as { id: string; locationId: string; name: string };
    return skills.delete(await sessionTask(id), locationId, name, request.body as DeleteSkillRequest);
  });
  for (const method of ["POST", "PUT"] as const) app.route({ method, url: "/api/sessions/:id/skills", bodyLimit: SKILL_CONTENT_LIMIT * 4 + 4096,
    schema: { body: { ...skillBodySchema, required: [...skillBodySchema.required, ...(method === "PUT" ? ["revision"] : [])] } },
    handler: async (request) => skills.save(await sessionTask((request.params as { id: string }).id), request.body as SaveSkillRequest, method === "PUT"),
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

  app.get("/api/sessions/:id/learn/:requestId", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const { id, requestId } = request.params as { id: string; requestId: string };
    if (!/^[a-f0-9]{32}$/.test(requestId)) return reply.code(400).send({ message: "Invalid lesson request." });
    const task = await store.getTask(id);
    if (!task) return reply.code(404).send({ message: "Session not found." });
    if (!task.agentSessionId) return {};
    const { version } = request.query as { version?: string };
    try {
      return await readLessonReply(task.backendId, task.agentSessionId, requestId, version);
    } catch {
      return reply.code(503).send({ message: "The native session transcript is unavailable." });
    }
  });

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
      schema: { body: { type: "object", required: ["action", "id"], properties: {
        id: { type: "string", minLength: 1, maxLength: 64 },
        action: { enum: ["tab", "right", "down", "rename", "resize", "close"] },
        name: { type: "string", minLength: 1, maxLength: 48, pattern: "^[^\\x00-\\x1f\\x7f]+$" },
        ratio: { type: "number", exclusiveMinimum: 0, exclusiveMaximum: 1 },
        confirm: { type: "object", required: ["shellId", "revision"], properties: {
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

  app.get("/api/native-sessions", async (request) => {
    const query = request.query as { backendId?: string; refresh?: string };
    const backend = query.backendId ?? "codex";
    const catalog = await orchestrator.listNativeSessions(backend, query.refresh === "1");
    if (backend === "codex") terminals.observeCodex(catalog.sessions);
    return catalog;
  });

  // Older hosts own only the original Shell.
  const closeShells = (id: string) => {
    if (terminals.closeProjectShells) terminals.closeProjectShells(id);
    else terminals.stopProjectShell(id);
  };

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
    for (const id of result.deletedTaskIds) closeShells(id);
    return result;
  });

  app.delete("/api/native-sessions/opencode/:sessionId", {
    schema: {
      params: { type: "object", required: ["sessionId"], properties: { sessionId: { type: "string", pattern: "^ses_[a-zA-Z0-9]{1,128}$" } } },
      body: { type: "object", required: ["confirmedSessionId"], additionalProperties: false, properties: { confirmedSessionId: { type: "string" } } },
    },
  }, async (request, reply) => {
    const { sessionId } = request.params as { sessionId: string };
    if ((request.body as { confirmedSessionId: string }).confirmedSessionId !== sessionId) return reply.code(400).send({ message: "Confirm the exact native session ID before deleting." });
    const result = await orchestrator.deleteNativeOpenCodeSession(sessionId);
    center.remove("opencode", result.deletedSessionIds);
    pulls.remove("opencode", result.deletedSessionIds);
    for (const id of result.deletedTaskIds) { terminals.stop(id); closeShells(id); }
    return result;
  });
  const boardBackendSchema = { type: "string", enum: ["codex", "claude", "opencode", "gemini", "gemini-acp", "qwen", "copilot", "brainstorm-mix"] };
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
    const catalog = await orchestrator.listNativeSessions(backendId);
    try { return await store.updateSessionGraph(backendId, operation, catalog.sessions.map((session) => session.id), revision); }
    catch (error) {
      if (error instanceof SessionGraphError) return reply.code(error.statusCode).send({ message: error.message });
      throw error;
    }
  });
  app.get("/api/native-sessions/launch-options", {
    schema: { querystring: { type: "object", required: ["backendId"], properties: {
      backendId: { type: "string", enum: ["codex", "claude", "opencode"] },
      sessionId: { type: "string", minLength: 1, maxLength: 512 },
    } } },
  }, async request => {
    const { backendId, sessionId } = request.query as { backendId: string; sessionId?: string };
    return orchestrator.launchOptions(backendId, sessionId);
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
        launch: { type: "object", required: ["network"], additionalProperties: false, properties: {
          network: { type: "string", enum: ["auto", "proxy", "direct"] }, model: { type: "string", maxLength: 128 },
          effort: { type: "string", maxLength: 32 },
        } },
        saveDefault: { type: "boolean" },
      },
    } },
  }, async request => {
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

  app.post("/api/native-sessions/open", async (request) => {
    const input = request.body as OpenNativeCliSessionRequest;
    if (!input || typeof input.backendId !== "string") throw new Error("Missing required field: backendId");
    if (input.title !== undefined && typeof input.title !== "string") throw new Error("Invalid title.");
    if (input.cwd !== undefined && typeof input.cwd !== "string") throw new Error("Invalid cwd.");
    if (input.sessionId !== undefined && typeof input.sessionId !== "string") throw new Error("Invalid sessionId.");
    if (input.taskId !== undefined && typeof input.taskId !== "string") throw new Error("Invalid taskId.");
    const task = await orchestrator.openNativeSession(input);
    const pullLinks = input.sessionId && pulls.links(input.backendId, input.sessionId);
    return pullLinks?.length ? { ...task, pullLinks } : task;
  });

  app.get("/api/mix/defaults", async () => orchestrator.mix.defaults());
  app.get("/api/mix/member-options", async () => orchestrator.mix.memberOptions());
  app.get("/api/mix/:id/status", async request => {
    const { id } = request.params as { id: string };
    await orchestrator.mix.open(id);
    return orchestrator.mix.status(id);
  });

  app.get("/api/mix/:id", async request => {
    const { id } = request.params as { id: string };
    const { before } = request.query as { before?: string };
    await orchestrator.mix.open(id);
    return before === undefined ? orchestrator.mix.snapshot(id) : orchestrator.mix.history(id, Number(before));
  });

  app.post("/api/mix/:id", { bodyLimit: 100_000 }, async request => {
    const { id } = request.params as { id: string };
    await orchestrator.mix.open(id);
    orchestrator.mix.action(id, request.body as MixAction);
    return { ok: true };
  });

  app.delete("/api/native-sessions/brainstorm-mix/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    if ((request.body as { confirmedSessionId?: string })?.confirmedSessionId !== id) {
      return reply.code(400).send({ message: "Confirm the exact Mix ID before deleting." });
    }
    await orchestrator.mix.open(id);
    const result = await orchestrator.mix.remove(id);
    center.remove("brainstorm-mix", result.deletedSessionIds);
    return result;
  });

  // High-frequency output stays on the selected room's authenticated connection.
  app.get("/ws/mix/:id", { websocket: true }, (socket, request) => {
    if (!socketAuthorized(request)) return socket.close(1008, "Unauthorized");
    const { id } = request.params as { id: string };
    void orchestrator.mix.open(id).then(() => {
      if (socket.readyState !== socket.OPEN) return;
      const unsubscribe = orchestrator.mix.subscribe(id, update => {
        if (socket.readyState !== socket.OPEN) return;
        if (socket.bufferedAmount > 2_000_000) { socket.close(1013); return; }
        socket.send(JSON.stringify(update));
      });
      socket.once("close", unsubscribe);
    }).catch(() => socket.close(1008, "Mix unavailable"));
  });

  app.get("/api/sessions/overview", async () => orchestrator.listSessionOverviews());

  app.post("/api/sessions", async (request) => {
    const body = request.body as Partial<CreateSessionRequest>;
    if (!body.projectId || typeof body.projectId !== "string") {
      throw new Error("Missing required field: projectId");
    }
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

  app.patch("/api/sessions/:id", async (request) => {
    const params = request.params as { id: string };
    const body = (request.body ?? {}) as Partial<UpdateSessionRequest & RenameSessionRequest>;
    if (Object.prototype.hasOwnProperty.call(body, "notes")) {
      if (typeof body.notes !== "string") {
        throw new Error("Missing required field: notes");
      }
      return saveSessionNotes(params.id, body.notes);
    }
    if (typeof body.title !== "string") {
      throw new Error("Missing required field: title or notes");
    }
    return orchestrator.renameSession(params.id, body.title);
  });

  app.post("/api/sessions/:id/messages", async (request) => {
    const params = request.params as { id: string };
    const body = request.body as Partial<SendSessionMessageRequest>;
    if (!body.prompt || typeof body.prompt !== "string") {
      throw new Error("Missing required field: prompt");
    }
    return orchestrator.sendSessionMessage(params.id, body.prompt, {
      brainstormParticipants: body.brainstormParticipants,
    });
  });

  app.post("/api/sessions/:id/mode", async (request) => {
    const params = request.params as { id: string };
    const body = request.body as Partial<SetSessionModeRequest>;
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

  app.get("/api/sessions/:id/files", async (request, reply) => {
    const params = request.params as { id: string };
    const query = request.query as { path?: string };
    if (!query.path || typeof query.path !== "string") {
      throw new Error("Missing required field: path");
    }
    const file = await orchestrator.readSessionFile(params.id, query.path, true);
    if (typeof file.content === "string") return file;
    // Preserve the normal JSON response without buffering a whole large file
    // or its escaped representation. The UTF-8 decoder carries split characters.
    const { content: source, ...metadata } = file;
    async function* encode() {
      yield JSON.stringify(metadata).slice(0, -1) + ',"content":"';
      for await (const chunk of source) yield JSON.stringify(chunk).slice(1, -1);
      if (source.bytesRead !== metadata.size) throw new Error("File changed while reading.");
      yield '"}';
    }
    const body = Readable.from(encode(), { objectMode: false });
    body.once("close", () => source.destroy());
    return reply.type("application/json; charset=utf-8").send(body);
  });

  app.get("/api/sessions/:id/files/raw", async (request, reply) => {
    const params = request.params as { id: string };
    const query = request.query as { path?: string };
    if (!query.path || typeof query.path !== "string") {
      throw new Error("Missing required field: path");
    }
    reply.header("cache-control", "no-store");
    // A warm gateway restart keeps the previous session host and its file API.
    if (typeof orchestrator.streamSessionFile !== "function") {
      const file = await orchestrator.sessionFileReadInfo(params.id, query.path);
      return reply.type(file.mimeType).send(createReadStream(file.absolutePath));
    }
    const file = await orchestrator.streamSessionFile(params.id, query.path);
    return reply.type(file.mimeType).send(file.stream);
  });

  app.get("/api/sessions/:id/tree", async (request): Promise<SessionTreeEntry[]> => {
    const params = request.params as { id: string };
    return orchestrator.listSessionTree(params.id);
  });

  app.put("/api/sessions/:id/files", async (request): Promise<SessionFileContentResponse> => {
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

  app.post("/api/sessions/:id/directories", async (request): Promise<SessionTreeEntry> => {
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

  app.post("/api/sessions/:id/delivery/commit", async (request) => {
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

  app.post("/api/sessions/:id/push", async (request) => {
    const params = request.params as { id: string };
    const body = (request.body ?? {}) as Partial<CreateBranchRequest>;
    return orchestrator.pushSessionBranch(params.id, {
      commitMessage: body.commitMessage,
      remote: body.remote,
    });
  });

  app.post("/api/sessions/:id/pr", async (request) => {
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
    closeShells(params.id);
    setImmediate(() => terminals.stop(params.id));
    return { ok: true };
  });

  app.delete("/api/sessions/:id", async (request) => {
    const params = request.params as { id: string };
    await orchestrator.deleteSession(params.id);
    closeShells(params.id);
    setImmediate(() => terminals.stop(params.id));
    return { ok: true };
  });

  app.post("/api/tasks", async (request) => {
    const body = request.body as Partial<CreateTaskRequest>;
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
    const body = request.body as Partial<RespondApprovalRequest>;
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

  app.get("/ws/side-chat/:id", { websocket: true }, (socket, request) => {
    if (!socketAuthorized(request)) return socket.close(1008, "Unauthorized");
    terminals.sideChat((request.params as { id: string }).id, socket);
  });

  app.get("/ws/voice", { websocket: true }, (socket, request) => {
    if (!socketAuthorized(request)) return socket.close(1008, "Unauthorized");
    terminals.voice.connect(socket);
  });

  app.get("/ws", { websocket: true }, (connection, request) => {
    const query = request.query as { activity?: string; mobile?: string; shellOnly?: string };
    if (!socketAuthorized(request)) {
      connection.close(1008, "Unauthorized");
      return;
    }

    if (query.mobile === "1") terminals.markMobile(connection);
    const unsubscribe = query.activity === "1" || query.shellOnly === "1" ? () => undefined : eventBus.onMessage((message: ServerMessage) => {
      connection.send(JSON.stringify(message));
    });

    function sendError(error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      connection.send(JSON.stringify({ type: "error", error: redactSensitiveText(message, token) }));
    }
    connection.on("message", (raw: { toString(): string }) => {
      try {
        const message = JSON.parse(raw.toString()) as ClientMessage;
        if (message.type === "subscribe.activity") {
          terminals.watchActivity(connection, message.backendId, query.activity === "1" ? message.center : undefined);
          return;
        }
        if (query.activity === "1") return;
        if (query.mobile !== "1" && (message.type === "terminal.open" || message.type === "shell.open" ||
            message.type === "terminal.resize" || message.type === "shell.resize")) {
          const viewer: TerminalSocket = connection;
          viewer.fitViewport = message.fitViewport === true && !message.preserveSize;
        }
        if (message.type === "subscribe.task") {
          connection.send(JSON.stringify({ type: "subscribed", taskId: message.taskId }));
        }
        if (message.type === "approval.respond" && message.taskId && message.approvalId && message.decision) {
          void orchestrator.respondToApproval(message.taskId, message.approvalId, message.decision).catch(sendError);
        }
        if (message.type === "terminal.open" && message.taskId) {
          void terminals.open(message.taskId, connection, {
            command: message.command,
            preserveSize: message.preserveSize === true,
            cols: message.cols,
            rows: message.rows,
          }).catch(sendError);
        }
        if (message.type === "terminal.restart" && message.taskId) {
          void terminals.restart(message.taskId, connection, {
            command: message.command,
            cols: message.cols,
            rows: message.rows,
          }).catch(sendError);
        }
        if (message.type === "terminal.clear" && message.taskId) {
          terminals.clear(message.taskId);
        }
        if (message.type === "terminal.input" && message.taskId && typeof message.data === "string") {
          terminals.write(message.taskId, message.data);
        }
        if (message.type === "terminal.resize" && message.taskId) {
          terminals.resize(message.taskId, message.cols, message.rows, connection);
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
            preserveSize: message.preserveSize === true,
            cols: message.cols,
            rows: message.rows,
          }, message.paneId).catch(sendError);
        }
        if (message.type === "shell.restart" && message.taskId) {
          void terminals.restartProjectShell(message.taskId, connection, {
            cols: message.cols,
            rows: message.rows,
          }, message.paneId).catch(sendError);
        }
        if (message.type === "shell.clear" && message.taskId) {
          terminals.clearProjectShell(message.taskId, message.paneId);
        }
        if (message.type === "shell.input" && message.taskId && typeof message.data === "string") {
          terminals.writeProjectShell(message.taskId, message.data, message.paneId);
        }
        if (message.type === "shell.resize" && message.taskId) {
          terminals.resizeProjectShell(message.taskId, message.cols, message.rows, connection, message.paneId);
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

  return { app, activate() {
    docs.activate();
    terminals.docsRoot = docs.root;
    terminals.reviewDB = store.path + ".pr.sqlite";
    terminals.captures = { ...captures, async beforeLaunch(backend) {
      await Promise.all([captures.beforeLaunch(backend), docs.beforeLaunch(backend)]);
    } };
    if (managed) TerminalManager.upgradeSizing(terminals);
  } };
}

type TerminalSize = Pick<ClientMessage, "cols" | "rows" | "preserveSize">;

interface TerminalSocket {
  readonly readyState: number;
  fitViewport?: boolean;
  send(data: string): void;
}

interface WorkbenchApiError {
  code: string;
  error: string;
  hint?: string;
  message: string;
  statusCode: number;
}

function normalizeApiError(error: unknown, token: string): WorkbenchApiError {
  const source = error as { code?: unknown; message?: unknown; statusCode?: unknown };
  const rawMessage = typeof source.message === "string" && source.message.trim() ? redactSensitiveText(source.message, token) : "Unexpected server error.";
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

  if ((code === "CHECK_ERROR" || code === "DOC_ERROR" || code === "PULL_ERROR" || code === "NOTE_BOARD_ERROR" || code === "STUDY_NOTE_ERROR" || code === "SESSION_FOLDER_ERROR" || code === "SESSION_FILE_ERROR") && typeof source.statusCode === "number") return apiError(source.statusCode, code, rawMessage);
  if (code === "CODEX_SESSION_BUSY") return apiError(409, code, rawMessage);
  if (code === "CODEX_DELETE_FAILED") return apiError(500, code, rawMessage);
  if (rawMessage.startsWith("Missing required field:")) {
    return apiError(400, "BAD_REQUEST", rawMessage, "Check the request payload and include the required field.");
  }
  if (rawMessage.includes("not found") || rawMessage.includes("Not found")) {
    return apiError(404, "NOT_FOUND", rawMessage, "Refresh the page and verify the project or session still exists.");
  }
  if (code === "MIX_INPUT") return apiError(400, code, rawMessage);
  if (/^(Invalid (?:session |launch |model ID|OpenCode model|OPENCODE_CONFIG_CONTENT)|No proxy is configured)/.test(rawMessage)) {
    return apiError(400, "BAD_REQUEST", rawMessage);
  }
  if (rawMessage.includes("already running")) {
    return apiError(409, "SESSION_BUSY", rawMessage, "Wait for the current turn to finish, or stop it before sending another message.");
  }
  if (rawMessage.includes("No session changes") || rawMessage.includes("No snapshot")) {
    return apiError(409, "NO_ACTIONABLE_CHANGES", rawMessage, "Continue the session until it creates changes, or choose another session.");
  }
  if (rawMessage.includes("local changes") || rawMessage.includes("conflict") || rawMessage.includes("Patch does not apply cleanly")) {
    return apiError(409, "APPLY_CONFLICT", rawMessage, "Review the Apply panel. Use export patch, create branch, or force apply only when you understand the overwrite risk.");
  }
  if (rawMessage.includes("Permission denied")) {
    return apiError(403, "PERMISSION_DENIED", rawMessage, "Check filesystem ownership and repository permissions for the worktree and original repository.");
  }
  if (rawMessage.includes("Failed to initialize checkpointing") && rawMessage.includes("initial-branch")) {
    return apiError(500, "BACKEND_CHECKPOINT_FAILED", simplifyServerError(rawMessage), "Upgrade Git or restart Workbench with Gemini checkpointing disabled.");
  }
  if (rawMessage.includes("gh") && (rawMessage.includes("not found") || rawMessage.includes("auth"))) {
    return apiError(424, "GITHUB_CLI_UNAVAILABLE", rawMessage, "Install and authenticate `gh`, or use branch/push output to create the PR manually.");
  }
  if (rawMessage.includes("origin") || rawMessage.includes("push branch")) {
    return apiError(409, "GIT_REMOTE_UNAVAILABLE", rawMessage, "Check the repository origin remote and push permissions.");
  }

  const explicitStatus = typeof source.statusCode === "number" && source.statusCode >= 400 ? source.statusCode : 500;
  return apiError(explicitStatus, code ?? "INTERNAL_ERROR", simplifyServerError(rawMessage), "Open diagnostics for the session and retry after checking the underlying command output.");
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
    .replace(/\n\s+/g, "\n")
    .trim();
}

function codexSessionBusy(message: string): Error {
  return Object.assign(new Error(message), { code: "CODEX_SESSION_BUSY" });
}

interface TerminalHandle {
  codexSocket?: string;
  cancelSideChat?: () => void;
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
  exited?: {
    exitCode: number;
  };
  obsolete?: boolean;
  reportedCodexSessionId?: string;
  reportedClaudeSessionId?: string;
  reportedCopilotSessionId?: string;
  reportedGeminiSessionId?: string;
  reportedQwenSessionId?: string;
  sessionLinkRefresh?: NodeJS.Timeout;
  process: pty.IPty;
  rows: number;
  subscribers: Set<TerminalSocket>;
  fittingViewer?: WeakRef<TerminalSocket>;
  task: Task;
}

// Older tabs echo every wider size back at their local width, even when hidden.
// The first echo can arrive before attachSocket finishes flushing the snapshot.
function allowTerminalResize(handle: TerminalHandle, socket?: TerminalSocket): boolean {
  if (!socket) return true;
  if (socket.readyState !== 1) return false;
  const current = handle.fittingViewer?.deref();
  if (socket.fitViewport) {
    if (current !== socket) handle.fittingViewer = new WeakRef(socket);
    return true;
  }
  if (current?.readyState === 1) return false;
  // Opening at exactly the existing size does not call resize.
  for (const viewer of handle.subscribers) {
    if (viewer.fitViewport && viewer.readyState === 1) return false;
  }
  return true;
}

class TerminalManager {
  captures?: Awaited<ReturnType<typeof registerCaptures>>;

  // A warm reload retains both the manager and existing socket handlers.
  // Adopt only the two sizing entry points on pre-upgrade session hosts.
  static upgradeSizing(host: TerminalManager): void {
    if (host.viewportSizing) return;
    host.resize = TerminalManager.prototype.resize;
    host.resizeProjectShell = TerminalManager.prototype.resizeProjectShell;
    host.viewportSizing = true;
  }
  private viewportSizing = true;

  docsRoot?: string;
  reviewDB?: string;
  static documentNotice(host: TerminalManager, backend: string, session: string, doc: ServerMessage["doc"]) {
    for (const [key, { channel, task }] of host.sessions) {
      if (channel === "agent" && task.backendId === backend && task.agentSessionId === session)
        host.broadcast(key, { type: "docs.notice", taskId: task.id, doc });
    }
  }

  captureReady(backend: string, session: string) {
    for (const [key, handle] of this.sessions) {
      const task = handle.task;
      if (handle.channel === "agent" && task.backendId === backend && (task.agentSessionId || task.id) === session) {
        this.broadcast(key, { type: "capture.ready", taskId: task.id });
      }
    }
  }
  private readonly sessions = new Map<string, TerminalHandle>();
  private readonly deletingCodex = new Set<string>();
  private readonly phones = new WeakSet<TerminalSocket>();

  markMobile(socket: TerminalSocket): void { this.phones.add(socket); }

  // A PTY has one physical size. Desktop subscribers keep control of it
  // while phones mirror the screen at the same character dimensions.
  private mirrorsDesktop(handle: TerminalHandle, socket?: TerminalSocket): boolean {
    if (!socket || !this.phones.has(socket)) return false;
    for (const subscriber of handle.subscribers) if (!this.phones.has(subscriber)) return true;
    return false;
  }

  private updatePhones(handle: TerminalHandle): void {
    for (const socket of handle.subscribers) {
      if (this.phones.has(socket)) this.sendStatus(socket, handle.task.id, handle);
    }
  }
  private readonly activitySubscribers = new Map<TerminalSocket, string>();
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
  readonly voice = new VoiceApprovals();
  private readonly codexHistory = new CodexHistoryBridge(this.voice);
  readonly shellLayouts = new ShellLayouts();
  private readonly shellInputrc = new ShellInputrc();
  private readonly selectionRequests = new Map<string, { signature: string; result: Promise<{ sent: true }> }>();

  constructor(private readonly orchestrator: WorkbenchOrchestrator, private readonly center: ActivityCenter) {}

  async close(): Promise<void> {
    this.activitySubscribers.clear();
    this.codexTurns.close();
    for (const handle of this.sessions.values()) {
      handle.cancelSideChat?.();
      handle.activity?.dispose();
    }
    await Promise.all([this.codexHistory.close(), this.shellInputrc.close()]);
  }

  watchActivity(socket: TerminalSocket, backendId?: string, mode?: ClientMessage["center"]): void {
    if (backendId === "brainstorm-mix" && mode) {
      this.activitySubscribers.delete(socket);
      this.send(socket, { type: "session.activity", activity: [] });
      this.center.watch(socket, mode);
      return;
    }
    if (backendId !== "codex" && backendId !== "claude" && backendId !== "opencode" && backendId !== "all") return;
    if (!mode || this.activitySubscribers.get(socket) !== backendId) {
      this.activitySubscribers.set(socket, backendId);
      this.send(socket, this.activitySnapshot(backendId));
    }
    this.center.watch(socket, mode);
  }

  observeCodex(sessions: NativeCliSession[]) {
    // Reuse the normal catalog. Do not keep previews or refresh the CLI for Activity.
    const present = new Map<string, { title: string; taskId?: string }>();
    let added = false;
    for (const session of sessions) {
      if (!this.codexCatalog.has(session.id)) added = true;
      present.set(session.id, {
        title: session.customization?.name || session.id.slice(0, 8), taskId: session.taskId,
      });
    }
    for (const id of this.externalWorking) if (!present.has(id)) this.forgetCodex(id);
    this.codexCatalog = present;
    if (sessions.length) this.codexTurns.start(added);
    else this.codexTurns.close();
  }

  forgetCodex(id: string) {
    this.codexCatalog.delete(id);
    this.codexTurns.forget(id);
    if (this.externalWorking.delete(id)) {
      this.center.transition({ backendId: "codex", sessionId: id, title: "" }, "idle");
      this.publishActivity("codex");
    }
  }

  renameActivity(backend: string, sessionId: string, name?: string) {
    const entry = backend === "codex" && this.codexCatalog.get(sessionId);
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
    if (backendId === "codex" || backendId === "all") {
      for (const sessionId of this.externalWorking) activity.push({
        backendId: "codex", sessionId, taskId: this.codexCatalog.get(sessionId)?.taskId ?? sessionId,
      });
    }
    for (const handle of this.sessions.values()) {
      const agent = handle.task.backendId;
      if (!handle.working || handle.exited || handle.obsolete || handle.channel !== "agent" || (backendId !== "all" && agent !== backendId)) continue;
      if (agent === "codex" || agent === "claude" || agent === "opencode") activity.push({ backendId: agent, taskId: handle.task.id, sessionId: handle.task.agentSessionId ?? handle.task.id });
    }
    return { type: "session.activity", activity };
  }

  private publishActivity(backendId: string): void {
    const payloads = new Map<string, string>();
    for (const [socket, backend] of this.activitySubscribers) if (backend === backendId || backend === "all") {
      const payload = payloads.get(backend) ?? JSON.stringify(this.activitySnapshot(backend));
      payloads.set(backend, payload);
      try { socket.send(payload); } catch { this.activitySubscribers.delete(socket); }
    }
  }

  async ensureClaudeHandoffTarget(sessionId: string): Promise<number> {
    const task = await this.orchestrator.openNativeSession({ backendId: "claude", sessionId });
    const context = await this.orchestrator.sessionTerminalContext(task.id);
    const handle = await this.agentTerminal(context.task, context.worktreePath, 120, 32);
    return handle.process.pid;
  }

  private async agentTerminal(task: Task, cwd: string, cols: number, rows: number, customCommand?: string): Promise<TerminalHandle> {
    const { backendId, agentSessionId } = task;
    if (agentSessionId !== undefined) assertSessionId(agentSessionId, backendId);
    this.checkCodexDeletion(backendId, agentSessionId);
    const key = terminalKey(task.id, "agent");
    const current = this.sessions.get(key);
    if (current && !current.exited) return current;
    const native = task.workspaceKind === "native" && agentSessionId && ["codex", "claude", "opencode"].includes(backendId);
    let displayName: string | undefined;
    let args: string[] | undefined, env: NodeJS.ProcessEnv | undefined, command: string, codexSocket: string | undefined;
    if (native && agentSessionId) {
      await this.captures?.beforeLaunch(backendId);
      const launch = await this.orchestrator.nativeLaunch(backendId, agentSessionId);
      displayName = launch.name;
      env = launch.env;
      args = backendId === "codex"
        ? await codexResumeArgs(cwd, agentSessionId, undefined, (socket, legacy) => {
          codexSocket = socket;
          return this.codexHistory.socket(socket, legacy);
        }, launch)
        : backendId === "claude" ? [...launch.args, task.agentSessionResumeMode === "resume" ? "--resume" : "--session-id", agentSessionId]
        : [...launch.args, "-s", agentSessionId];
      const executable = agentExecutable(backendId);
      command = [executable, ...args].map((value, index, all) => shellQuote(all[index - 1] === "--settings" ? "<local settings>" : value)).join(" ");
    } else {
      command = normalizeTerminalCommand(customCommand, task, cwd);
    }
    // Another client may have started this terminal while we resolved its CLI settings.
    this.checkCodexDeletion(backendId, agentSessionId);
    const existing = this.sessions.get(key);
    if (existing && !existing.exited) return existing;
    existing?.screen.dispose();
    const handle = this.start(key, "agent", task.id, task, cwd, cols, rows, command, args, env);
    handle.displayName = displayName;
    handle.codexSocket = codexSocket;
    void this.orchestrator.recordTerminalStarted(task.id, handle.command, handle.cwd).catch(() => undefined);
    return handle;
  }

  sideChat(taskId: string, client: Parameters<typeof connectSideChat>[0]): void {
    const handle = this.sessions.get(terminalKey(taskId, "agent"));
    if (!handle?.codexSocket || handle.task.backendId !== "codex" || !handle.task.agentSessionId ||
        handle.obsolete || handle.exited) return client.close(1008, "Side Chat requires a running Codex Auto session.");
    if (handle.cancelSideChat) return client.close(1013, "A side question is already running in this session.");
    handle.cancelSideChat = connectSideChat(client, handle.codexSocket, handle.task.agentSessionId,
      () => { handle.cancelSideChat = undefined; });
  }

  async open(taskId: string, socket: TerminalSocket, size: TerminalSize & { command?: string } = {}): Promise<void> {
    const context = await this.orchestrator.sessionTerminalContext(taskId);
    const cols = clampTerminalSize(size.cols, 2, 240, 120);
    const rows = clampTerminalSize(size.rows, 1, 80, 32);
    const handle = await this.agentTerminal(context.task, context.worktreePath, cols, rows, size.command);
    if (!size.preserveSize && (handle.cols !== cols || handle.rows !== rows)) this.resize(taskId, cols, rows, socket);
    await this.attachSocket(taskId, handle, socket);
  }

  async restart(taskId: string, socket: TerminalSocket, size: { command?: string; cols?: number; rows?: number } = {}): Promise<void> {
    const key = terminalKey(taskId, "agent");
    const existing = this.sessions.get(key);
    if (existing) this.checkCodexDeletion(existing.task.backendId, existing.task.agentSessionId);
    if (existing && !existing.exited) {
      existing.obsolete = true;
      existing.activity?.dispose();
      existing.subscribers.delete(socket);
      if (existing.diffRefresh) {
        clearTimeout(existing.diffRefresh);
        existing.diffRefresh = undefined;
      }
      this.clearSessionLinkRefresh(existing);
      existing.process.kill();
      existing.screen.dispose();
    }
    this.sessions.delete(key);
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

  resize(taskId: string, cols?: number, rows?: number, socket?: TerminalSocket): void {
    const handle = this.sessions.get(terminalKey(taskId, "agent"));
    if (!handle || handle.exited || this.mirrorsDesktop(handle, socket) || !allowTerminalResize(handle, socket)) {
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
    for (const handle of this.sessions.values()) {
      if (handle.subscribers.delete(socket) && !this.phones.has(socket)) this.updatePhones(handle);
    }
  }

  private checkCodexDeletion(backendId: string, sessionId?: string): void {
    if (backendId === "codex" && sessionId && this.deletingCodex.has(sessionId)) {
      throw codexSessionBusy("This Codex session is being deleted.");
    }
  }

  async deleteCodexSession(sessionId: string) {
    this.checkCodexDeletion("codex", sessionId);
    this.deletingCodex.add(sessionId);
    try {
      const result = await this.orchestrator.deleteNativeCodexSession(sessionId, async () => {
        const agents = [...this.sessions.values()].filter(handle => handle.channel === "agent" && !handle.exited &&
          handle.task.backendId === "codex" && handle.task.agentSessionId === sessionId);
        if (agents.some(handle => handle.working)) {
          throw codexSessionBusy("Codex is still working. Wait for it to finish or use Stop in Agent CLI before deleting.");
        }
        // A private Codex process holds the thread writer lock even at an idle prompt.
        // Remote clients share the daemon used by Codex delete and can stay attached.
        await Promise.all(agents.filter(handle => handle.privateCodex).map(handle => this.stopForDeletion(handle)));
      });
      for (const id of result.deletedTaskIds) { this.stop(id); this.closeProjectShells(id); }
      return result;
    } finally {
      this.deletingCodex.delete(sessionId);
    }
  }

  async stopClaudeSession(sessionId: string): Promise<void> {
    await Promise.all([...this.sessions.values()].filter((handle) => handle.channel === "agent" &&
      handle.task.backendId === "claude" && handle.task.agentSessionId === sessionId && !handle.exited).map(handle => this.stopForDeletion(handle)));
  }

  private stopForDeletion(handle: TerminalHandle): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      handle.obsolete = true;
      const failed = () => {
        clearTimeout(timer);
        exit.dispose();
        handle.obsolete = false;
        const codex = handle.task.backendId === "codex";
        const message = `${codex ? "Codex" : "Claude"} did not stop. The conversation was not deleted. Try again after it exits.`;
        reject(codex ? codexSessionBusy(message) : new Error(message));
      };
      const timer = setTimeout(failed, 2000);
      const exit = handle.process.onExit(({ exitCode }) => {
        clearTimeout(timer);
        exit.dispose();
        handle.exited = { exitCode };
        handle.activity?.dispose();
        if (handle.diffRefresh) clearTimeout(handle.diffRefresh);
        this.clearSessionLinkRefresh(handle);
        this.broadcastStatus(handle.task.id, handle);
        handle.screen.dispose();
        const key = terminalKey(handle.task.id, "agent");
        if (this.sessions.get(key) === handle) this.sessions.delete(key);
        resolve();
      });
      try { handle.process.kill(); } catch { failed(); }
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
    if (!handle) return;
    handle.obsolete = true;
    this.sessions.delete(key);
    if (!handle.exited) {
      handle.process.onExit(({ exitCode }) => {
        handle.exited = { exitCode };
        this.broadcastStatus(handle.task.id, handle);
      });
      handle.process.kill();
    }
    handle.screen.dispose();
  }

  closeProjectShells(taskId: string): void {
    for (const pane of this.shellLayouts.get(taskId).tabs.flatMap(shellLeaves))
      this.disposeShell(terminalKey(taskId, "project-shell", pane.id));
    this.shellLayouts.forget(taskId);
  }

  async openProjectShell(taskId: string, socket: TerminalSocket, size: TerminalSize & { startExited?: boolean } = {}, paneId = "main"): Promise<void> {
    // Showing a hidden split again must not relaunch a stopped command.
    const previous = this.sessions.get(terminalKey(taskId, "project-shell", paneId));
    const handle = previous?.exited && size.startExited === false
      ? previous : await this.projectShell(taskId, paneId, size, socket);
    await this.attachSocket(taskId, handle, socket);
    const layout = this.shellLayouts.get(taskId);
    if (layout.version && socket.readyState === 1) this.send(socket, { type: "shell.layout", taskId, shellLayout: layout });
  }

  private async projectShell(taskId: string, paneId: string, size: TerminalSize = {}, socket?: TerminalSocket): Promise<TerminalHandle> {
    const context = await this.orchestrator.sessionTerminalContext(taskId);
    this.shellLayouts.require(taskId, paneId);
    const cols = clampTerminalSize(size.cols, 2, 240, 120);
    const rows = clampTerminalSize(size.rows, 1, 80, 32);
    const key = terminalKey(taskId, "project-shell", paneId);
    let existing = this.sessions.get(key);
    const shell = process.env.SHELL || "/bin/bash";
    const command = process.env.AGENT_WORKBENCH_PROJECT_SHELL_COMMAND?.trim() || `exec ${shellQuote(shell)} -l`;
    const inputrc = existing && !existing.exited ? undefined : await this.shellInputrc.path();
    const inherited = this.shellLayouts.directory(paneId);
    const cwd = inherited && await access(inherited).then(() => true, () => false) ? inherited : context.worktreePath;
    this.shellLayouts.require(taskId, paneId);
    // A simultaneous socket attachment and confirmed run must share one PTY.
    existing = this.sessions.get(key);
    if (existing?.exited) { existing.obsolete = true; existing.screen.dispose(); }
    const handle = existing && !existing.exited ? existing : this.start(key, "project-shell", taskId, context.task, cwd, cols, rows, command, undefined, { INPUTRC: inputrc! });
    handle.paneId = paneId;
    if (existing?.exited) {
      existing.subscribers.forEach(viewer => { if (viewer !== socket && viewer.readyState === 1) handle.subscribers.add(viewer); });
      this.broadcastStatus(taskId, handle);
    }
    this.shellLayouts.started(paneId);
    if (!size.preserveSize && existing && !existing.exited && (existing.cols !== cols || existing.rows !== rows)) this.resizeProjectShell(taskId, cols, rows, socket, paneId);
    return handle;
  }

  async selectionTarget(taskId: string, paneId = "main"): Promise<ShellSelectionTarget> {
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
    const existing = this.sessions.get(key);
    if (existing && !existing.exited) {
      existing.obsolete = true;
      existing.subscribers.delete(socket);
      existing.process.kill();
      existing.screen.dispose();
    }
    this.sessions.delete(key);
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

  resizeProjectShell(taskId: string, cols?: number, rows?: number, socket?: TerminalSocket, paneId = "main"): void {
    const handle = this.sessions.get(terminalKey(taskId, "project-shell", paneId));
    if (!handle || handle.exited || this.mirrorsDesktop(handle, socket) || !allowTerminalResize(handle, socket)) {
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

  private start(key: string, channel: "agent" | "project-shell", taskId: string, task: Task, cwd: string, cols: number, rows: number, command: string, nativeArgs?: string[], extraEnv: NodeJS.ProcessEnv = {}): TerminalHandle {
    const shell = process.env.SHELL || "/bin/bash";
    const nativeWorkspace = task.workspaceKind === "native";
    const guardedCommand = terminalWorktreeCommand(command, cwd, channel === "project-shell" ? "session worktree" : "isolated worktree", nativeWorkspace);
    // Native launches supply the entire environment, including intentional removals.
    let env = nativeArgs ? childEnvironment(extraEnv) : childEnvironment(process.env, extraEnv);
    delete env.GEMINI_CLI_IDE_WORKSPACE_PATH;
    delete env.NO_COLOR;
    const nativeAgent = nativeWorkspace && channel === "agent" && ["codex", "claude", "opencode"].includes(task.backendId);
    if (nativeAgent && task.backendId === "codex") env = codexBrowserEnvironment(env);
    if (nativeAgent && !task.agentSessionId) throw new Error("The agent session has no native session ID.");
    const executable = nativeAgent ? agentExecutable(task.backendId) : shell;
    const args = nativeAgent ? nativeArgs! : ["-lc", guardedCommand];
    const processHandle = pty.spawn(executable, args, {
      cols,
      cwd,
      env: {
        ...env,
        AGENT_WORKBENCH_SESSION_ID: task.id,
        AGENT_WORKBENCH_AGENT_SESSION_ID: task.agentSessionId ?? "",
        ...(this.reviewDB && nativeWorkspace ? { AGENT_WORKBENCH_REVIEW_DB: this.reviewDB } : {}),
        ...(this.docsRoot && nativeWorkspace ? { AGENT_WORKBENCH_DOCS_DIR: this.docsRoot } : {}),
        ...(this.captures && nativeWorkspace ? {
          AGENT_WORKBENCH_CAPTURE_BACKEND: task.backendId,
          AGENT_WORKBENCH_CAPTURE_DIR: this.captures.root,
        } : {}),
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
      privateCodex: nativeAgent && task.backendId === "codex" && args[0] === "--no-daemon",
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
    if (channel === "agent" && (task.backendId === "codex" || task.backendId === "claude" || task.backendId === "opencode")) {
      const backendId = task.backendId;
      handle.activity = new AgentActivity(screen, (working) => {
        handle.working = working;
        this.publishActivity(task.backendId);
      }, task.backendId === "opencode" ? () => openCodeSessionWorking(task.agentSessionId ?? "") : undefined, state => {
        if (!nativeAgent || (handle.stopping && state !== "idle")) return;
        if (backendId === "codex" && this.externalWorking.delete(task.agentSessionId!)) {
          this.codexTurns.forget(task.agentSessionId!);
          this.publishActivity("codex");
        }
        this.center.transition({ backendId, sessionId: task.agentSessionId!, title: handle.displayName || task.title }, state);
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
      if (handle.obsolete) return;
      appendTerminalBuffer(handle, data);
      if (channel === "agent") {
        this.captureNativeSessionFromTerminal(taskId, handle);
        if (!nativeWorkspace) this.scheduleDiffRefresh(taskId, handle);
      }
      screen.write(data, () => {
        if (handle.obsolete) return;
        this.broadcast(key, { paneId: handle.paneId, type: channel === "project-shell" ? "shell.output" : "terminal.output", taskId, data });
        handle.activity?.output();
      });
    });
    processHandle.onExit(({ exitCode }) => {
      handle.cancelSideChat?.();
      if (handle.obsolete) {
        return;
      }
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
        if (handle.obsolete) return;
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
    return new Promise((resolve) => handle.screen.write("", () => {
      // A closed connection cannot own the terminal size after detach.
      if (socket.readyState !== 1) return resolve();
      this.sendStatus(socket, taskId, handle);
      this.send(socket, {
        paneId: handle.paneId,
        type: handle.channel === "project-shell" ? "shell.output" : "terminal.output",
        taskId,
        data: handle.serializer.serialize({ scrollback: TERMINAL_SCROLLBACK }) + handle.mouseEncoding(),
      });
      handle.subscribers.add(socket);
      if (!this.phones.has(socket)) this.updatePhones(handle);
      resolve();
    }));
  }

  private captureNativeSessionFromTerminal(taskId: string, handle: TerminalHandle): void {
    if (handle.task.backendId === "opencode") return; // The native ID is fixed before launch.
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
        mirror: this.mirrorsDesktop(handle, socket) || undefined,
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
    if (handle.task.backendId === "opencode") return;
    handle.sessionLinkRefresh = setInterval(() => {
      if (handle.exited || handle.obsolete) {
        this.clearSessionLinkRefresh(handle);
        return;
      }
      void this.orchestrator.recordTerminalNativeSessionCandidate(taskId).catch(() => undefined);
    }, 5000);
  }

  private clearSessionLinkRefresh(handle: TerminalHandle): void {
    if (handle.sessionLinkRefresh) {
      clearInterval(handle.sessionLinkRefresh);
      handle.sessionLinkRefresh = undefined;
    }
  }
}

function normalizeTerminalCommand(command?: string, task?: Task, worktreePath?: string): string {
  const requested = command?.trim() || process.env.AGENT_WORKBENCH_TERMINAL_COMMAND?.trim() || defaultTerminalCommand(task);
  if (task?.backendId === "opencode") {
    const executable = shellQuote(process.env.OPENCODE_CLI_COMMAND ?? "opencode");
    return task.agentSessionId ? `${executable} -s ${shellQuote(task.agentSessionId)}` : executable;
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
      return task.agentSessionResumeMode === "resume" ? `qwen --resume ${sessionId}` : `qwen --session-id ${sessionId}`;
    }
    return "qwen";
  }
  if (task?.backendId === "copilot") {
    const sessionId = nativeCopilotCliSessionId(task);
    if (sessionId) {
      return `copilot --resume=${sessionId}`;
    }
    return "copilot";
  }
  if (!task || (task.backendId !== "gemini" && task.backendId !== "gemini-acp")) {
    return requested;
  }
  const sessionId = nativeGeminiCliSessionId(task);
  return sessionId ? `gemini --resume ${sessionId}` : "gemini";
}

function defaultTerminalCommand(task?: Task): string {
  if (task?.backendId === "opencode") return "opencode";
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

function agentExecutable(backendId: string): string {
  if (backendId === "opencode") return process.env.OPENCODE_CLI_COMMAND ?? "opencode";
  if (backendId === "claude") return process.env.CLAUDE_CODE_COMMAND ?? "claude";
  return process.env.CODEX_CLI_COMMAND ?? "codex";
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

function displaySessionId(task: Task): string {
  if (task.backendId === "opencode" && task.agentSessionId) return task.agentSessionId;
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
    const child = spawn(name, args, { env: childEnvironment(), stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    child.on("error", (error) => {
      resolve({ name, ok: false, output: redactSensitiveText(error.message) });
    });
    child.on("close", (exitCode) => {
      resolve({ name, ok: exitCode === 0, output: redactSensitiveText(output.trim()) });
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

async function requireToken(request: FastifyRequest, reply: FastifyReply, expected: string): Promise<void> {
  const query = request.query as { token?: string };
  const provided = extractToken({
    authorization: request.headers.authorization,
    queryToken: query.token,
  });

  const origin = request.headers.origin;
  if (origin && !isAllowedOrigin(origin, request.headers.host)) {
    await reply.code(403).send({ error: "Forbidden origin." });
    return;
  }

  if (provided !== expected) {
    await reply.code(401).send({ error: "Unauthorized." });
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
  if (started.host === "0.0.0.0") {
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

async function findWebAsset(relativePath: string): Promise<string | undefined> {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(process.cwd(), "apps/web/dist", relativePath),
    resolve(here, "../../apps/web/dist", relativePath),
    resolve(here, "../../../apps/web/dist", relativePath),
    resolve(here, "../../../../apps/web/dist", relativePath),
  ];

  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Try the next candidate.
    }
  }
  return undefined;
}

async function browseDirectories(inputPath?: string, allowMissing = false): Promise<DirectoryBrowserResponse> {
  const directoryPath = resolve(inputPath?.trim() || homedir());
  let dirents;
  try {
    dirents = await readdir(directoryPath, { withFileTypes: true });
  } catch (error) {
    if (allowMissing && inputPath?.trim() && (error as NodeJS.ErrnoException).code === "ENOENT") {
      return { path: directoryPath, parentPath: dirname(directoryPath), entries: [], gitRepository: false, missing: true };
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
    case ".webmanifest":
      return "application/manifest+json";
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

function isAllowedOrigin(origin: string, requestHost?: string): boolean {
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    if (requestHost && parsed.host === requestHost) {
      return true;
    }
    const hostname = parsed.hostname;
    if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1") {
      return true;
    }
    if (hostname === process.env.AGENT_WORKBENCH_HOST || hostname === process.env.AGENT_WORKBENCH_WEB_PUBLIC_HOST) {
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

function isAllInterfaces(host: string): boolean {
  return host === "0.0.0.0" || host === "::" || host === "[::]";
}

function isLoopbackHost(host: string): boolean {
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
