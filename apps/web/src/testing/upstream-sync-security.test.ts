import { closeSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CaptureStore,
  captureScope,
  captureTaskScope,
  createBackup,
  NEW_SESSION_DIRECTORY_DEPTH_LIMIT,
  prepareSessionDirectory,
  validateSessionDirectoryPath,
} from "@agent-workbench/core";
import { CAPTURE_FILE_LIMIT, type NativeCliSession, type Task } from "@agent-workbench/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { readStudyNote, writeStudyNote } from "../../../server/src/studyNotes.js";
import { groupSessionsByProject, normalizeProjectPath } from "../projects";

const roots: string[] = [];

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "mfv-upstream-sync-"));
  roots.push(root);
  return root;
}

async function store(storeRoot: string): Promise<CaptureStore> {
  const captures = new CaptureStore(storeRoot);
  await captures.create(
    captureScope("hermes", "Session.v1:alpha-123"),
    "screenshot",
    async (output, preview) => {
      await writeFile(output, "original");
      await writeFile(preview, "preview");
      return { width: 320, height: 200 };
    },
  );
  return captures;
}

function task(sessionId: string, profile?: string): Task {
  const now = new Date().toISOString();
  return {
    id: "01234567-89ab-4def-8123-456789abcdef",
    projectId: "project",
    backendId: "hermes",
    title: "Security test",
    prompt: "",
    status: "created",
    agentSessionId: sessionId,
    agentSessionProfile: profile,
    workspaceKind: "native",
    createdAt: now,
    updatedAt: now,
  };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("hardened new-session directory creation", () => {
  it("rejects relative paths, traversal, null bytes, and excessive depth", () => {
    expect(() => validateSessionDirectoryPath("relative/folder")).toThrow(/absolute path/);
    expect(() => validateSessionDirectoryPath("../outside")).toThrow(/absolute path/);
    expect(() => validateSessionDirectoryPath("/tmp/safe/../../outside")).toThrow(
      /parent traversal/,
    );
    expect(() => validateSessionDirectoryPath("/tmp/nul\0byte")).toThrow(/invalid characters/);
    expect(() => validateSessionDirectoryPath(`/${"deep/".repeat(33)}folder`)).toThrow(/too deep/);
  });

  it("creates a bounded missing directory and rejects symlink escapes", async () => {
    const root = await temporaryRoot();
    const target = join(root, "nested", "session");
    expect(await prepareSessionDirectory(target, true)).toBe(target);
    const outside = join(root, "outside");
    await mkdir(outside, { mode: 0o700 });
    const linked = join(root, "linked");
    await symlink(outside, linked);
    await expect(prepareSessionDirectory(join(linked, "escape"), true)).rejects.toMatchObject({
      code: "PATH_ESCAPE",
      statusCode: 403,
    });
    const excessive = join(
      root,
      ...Array.from(
        { length: NEW_SESSION_DIRECTORY_DEPTH_LIMIT + 1 },
        (_, index) => `missing-${index}`,
      ),
    );
    await expect(prepareSessionDirectory(excessive, true)).rejects.toMatchObject({
      code: "PATH_ESCAPE",
      statusCode: 403,
    });
  });
});

describe("capture storage", () => {
  it("stores bounded media in private directories and scopes Hermes profiles", async () => {
    const root = await temporaryRoot();
    const captures = await store(join(root, "captures"));
    try {
      const profileScope = captureTaskScope(task("Session.v1:alpha-123", "research"));
      await captures.create(profileScope, "recording", async (output, preview) => {
        await writeFile(output, "video");
        await writeFile(preview, "preview");
        return { width: 1280, height: 720 };
      });
      expect(captures.list(captureScope("hermes", "Session.v1:alpha-123")).total).toBe(1);
      expect(captures.list(profileScope).total).toBe(1);
      expect(captures.list().total).toBe(2);
      const item = captures.list(profileScope).items[0];
      expect(item).toBeDefined();
      if (!item) throw new Error("expected capture");
      const media = captures.open(item);
      try {
        expect(readFileSync(media.fd, "utf8")).toBe("video");
      } finally {
        closeSync(media.fd);
      }
      expect(captures.root.startsWith(root)).toBe(true);
      expect(() => captureScope("hermes", "../escape")).toThrow(/Invalid capture session/);
      expect(() => captures.get("../escape", profileScope)).toThrow(/Invalid capture ID/);
    } finally {
      captures.close();
    }
  });

  it("rejects oversized output without indexing it", async () => {
    const root = await temporaryRoot();
    const captures = new CaptureStore(join(root, "captures"));
    try {
      await expect(
        captures.create(
          captureScope("codex", "11234567-89ab-4def-8123-456789abcdef"),
          "screenshot",
          async (output, preview) => {
            await writeFile(output, "x");
            await truncate(output, CAPTURE_FILE_LIMIT + 1);
            await writeFile(preview, "preview");
            return { width: 100, height: 100 };
          },
        ),
      ).rejects.toMatchObject({ code: "CAPTURE_ERROR" });
      expect(captures.summary().count).toBe(0);
    } finally {
      captures.close();
    }
  });
});

describe("local backup export", () => {
  it("redacts sensitive fields and remains inside its private destination", async () => {
    const root = await temporaryRoot();
    const destination = join(root, "export");
    const source = join(root, "store.json");
    await mkdir(destination, { mode: 0o700 });
    await writeFile(
      source,
      JSON.stringify({
        projects: [{ id: "project", path: "/workspace/project" }],
        auth: {
          accessToken: "access-token-secret",
          nested: { apiKey: "api-key-secret", sessionCookie: "cookie-secret" },
        },
        values: ["Bearer bearer-secret", "https://user:password@example.invalid/repository"],
      }),
    );
    const result = await createBackup(destination, source);
    const raw = await readFile(result.path, "utf8");
    const parsed = JSON.parse(raw) as { format: string; state: { auth: Record<string, unknown> } };
    expect(result.path).toBe(join(destination, "backup.json"));
    expect(result.redactions).toBeGreaterThan(0);
    expect(parsed.format).toBe("agent-workbench-state");
    expect(raw).not.toContain("access-token-secret");
    expect(raw).not.toContain("api-key-secret");
    expect(raw).not.toContain("cookie-secret");
    expect(raw).not.toContain("bearer-secret");
    expect(raw).not.toContain("user:password");
    expect(raw).toContain("[REDACTED]");

    const outside = join(root, "outside.json");
    await writeFile(outside, "do-not-export");
    const linked = join(root, "linked.json");
    await symlink(outside, linked);
    await expect(createBackup(destination, linked)).rejects.toMatchObject({
      code: "BACKUP_ERROR",
      statusCode: 403,
    });
    expect(await readFile(outside, "utf8")).toBe("do-not-export");
  });
});

describe("study notes", () => {
  it("keeps Hermes profiles isolated and returns logical paths only", async () => {
    const root = await temporaryRoot();
    const notes = join(root, "notes");
    const first = await writeStudyNote(notes, task("Session.v1:alpha-123"), "# Default", null);
    const second = await writeStudyNote(
      notes,
      task("Session.v1:alpha-123", "research"),
      "# Research",
      null,
    );
    expect(first.path.startsWith("hermes/")).toBe(true);
    expect(second.path).not.toBe(first.path);
    expect(second.path).not.toContain(root);
    expect((await readStudyNote(notes, task("Session.v1:alpha-123"))).text).toBe("# Default");
    const research = await readStudyNote(notes, task("Session.v1:alpha-123", "research"));
    expect(research.text).toBe("# Research");
    await expect(
      writeStudyNote(notes, task("Session.v1:alpha-123", "research"), "stale", null),
    ).rejects.toMatchObject({
      code: "STUDY_NOTE_ERROR",
      statusCode: 409,
    });
  });

  it("does not follow a note symlink outside the note store", async () => {
    const root = await temporaryRoot();
    const notes = join(root, "notes");
    const targeted = task("Session.v1:alpha-123", "research");
    await writeStudyNote(notes, targeted, "inside", null);
    const path = join(notes, "hermes", "research:Session.v1%3Aalpha-123.md");
    await rm(path);
    const outside = join(root, "outside.md");
    await writeFile(outside, "outside-secret");
    await symlink(outside, path);
    await expect(readStudyNote(notes, targeted)).rejects.toMatchObject({
      code: "STUDY_NOTE_ERROR",
      statusCode: 403,
    });
    expect(await readFile(outside, "utf8")).toBe("outside-secret");
  });
});

describe("cross-agent project grouping", () => {
  it("normalizes working directories and includes Hermes alongside every native agent", () => {
    const backends = ["claude", "codex", "opencode", "hermes"] as const;
    const sessions = backends.map(
      (backendId, index): NativeCliSession => ({
        backendId,
        backendName: backendId === "hermes" ? "Mad Hermes" : backendId,
        id: backendId === "hermes" ? "Session.v1:alpha-123" : `session-${backendId}`,
        cwd: index % 2 ? "/workspace/alpha/./" : "/workspace/alpha/",
        displayName: backendId,
        firstUserMessage: "",
        startTime: "2026-01-01T00:00:00.000Z",
        lastUpdated: `2026-01-0${index + 1}T00:00:00.000Z`,
        messageCount: 0,
        profile: backendId === "hermes" ? "research" : undefined,
      }),
    );
    const groups = groupSessionsByProject(sessions);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.path).toBe("/workspace/alpha");
    expect(new Set(groups[0]?.sessions.map((session) => session.backendId))).toEqual(
      new Set(["claude", "codex", "opencode", "hermes"]),
    );
    expect(groups[0]?.sessions[0]?.backendId).toBe("hermes");
    expect(normalizeProjectPath("C:\\work\\alpha\\")).toBe(normalizeProjectPath("c:/work/alpha"));
  });
});
