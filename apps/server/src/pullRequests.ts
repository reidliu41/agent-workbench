import { existsSync, chmodSync } from "node:fs";
import Database from "better-sqlite3";
import type { FastifyInstance } from "fastify";
import {
  pullSections,
  repositoryName,
  type PullOverview,
  type PullEntry,
  type PullPage,
  type PullSection,
  type PullItem,
  type PullRow,
  type LinkedPull,
  type PullDetails,
  type PullRepository,
} from "@agent-workbench/protocol";
import {
  entries,
  createGitHubReader,
  labelNames,
  listPath,
  overview,
  preview,
  pullError,
  pullItems,
  sectionPath,
} from "./publicGitHub.js";

function openDatabase(file: string) {
  const db = new Database(file, { timeout: 500 });
  chmodSync(file, 0o600);
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS repos(repo TEXT PRIMARY KEY, labels TEXT DEFAULT '[]', folder TEXT, touched INTEGER);
    CREATE TABLE IF NOT EXISTS pulls(repo TEXT, number INTEGER, title TEXT, state TEXT, updated TEXT,
      starred INTEGER DEFAULT 0, viewed INTEGER, seen TEXT, PRIMARY KEY(repo,number));
    CREATE TABLE IF NOT EXISTS cache(path TEXT PRIMARY KEY, data TEXT, etag TEXT, checked INTEGER);
    CREATE TABLE IF NOT EXISTS links(repo TEXT, number INTEGER, backendId TEXT, sessionId TEXT,
      reviewed TEXT, PRIMARY KEY(repo,number,backendId,sessionId));
    CREATE INDEX IF NOT EXISTS session_links ON links(backendId,sessionId);
    CREATE INDEX IF NOT EXISTS recent ON pulls(repo,viewed DESC);
  `);
  return db;
}

type Query = Record<string, unknown>;
function repository(q: Query) {
  const repo = typeof q.repo === "string" && repositoryName(q.repo);
  if (!repo) pullError("Enter a GitHub repository as owner/name.");
  return repo;
}
function numberOf(value: unknown) {
  if (!/^[1-9]\d{0,9}$/.test(String(value)) || Array.isArray(value)) pullError("Invalid PR or page number.");
  return Number(value);
}
function session(q: Query) {
  const { backendId, sessionId } = q;
  if (
    typeof backendId !== "string" ||
    !["codex", "claude", "opencode"].includes(backendId) ||
    typeof sessionId !== "string" ||
    !/^[\w-]{1,160}$/.test(sessionId)
  )
    pullError("Invalid agent or session.");
  return [backendId, sessionId] as const;
}
function filters(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.some((label) => typeof label !== "string" || !label || /["\\\x00-\x1f]/.test(label) || label.length > 100) ||
    value.join("").length > 200
  )
    pullError("Choose fewer labels without quotes or backslashes.");
  return [...new Set<string>(value)].sort();
}
type Snapshot<T> = { data: T; checked: number };
type Stored = { data: string; etag: string | null; checked: number };
const itemColumns = "p.repo,p.number,p.title,p.state,p.updated,p.starred,p.seen";

// Only send the title, identifier and any local badges to the browser.
function row({ repo, number, title, starred, seen, updated }: PullItem): PullRow {
  return { repo, number, title, ...(starred && { starred: true }), ...(seen && seen !== updated && { changed: true }) };
}

export function registerPullRequests(app: FastifyInstance, storePath: string) {
  const githubGet = createGitHubReader();
  const file = storePath + ".pr.sqlite";
  let active: Database.Database | undefined;
  const db = () => (active ??= openDatabase(file));
  const onDisk = existsSync(file);
  const available = () => !!active || onDisk;
  app.addHook("onClose", async () => active?.close());
  const loading = new Map<string, Promise<Snapshot<unknown>>>();
  function cached<T>(path: string): Snapshot<T> | undefined {
    const row = db().prepare("SELECT data,checked FROM cache WHERE path=?").get(path) as Stored | undefined;
    return row && { data: JSON.parse(row.data), checked: row.checked };
  }
  function load<T>(path: string, live: boolean, normalize: (value: unknown, more: boolean) => T): Promise<Snapshot<T>> {
    const hit = !live && cached<T>(path);
    if (hit) return Promise.resolve(hit);
    const existing = loading.get(path);
    if (existing) return existing as Promise<Snapshot<T>>;
    const entry = db().prepare("SELECT etag FROM cache WHERE path=?").get(path) as Pick<Stored, "etag"> | undefined;
    const operation = githubGet(path.replace(/#.*$/, ""), entry?.etag ?? undefined)
      .then((result) => {
        const checked = Date.now();
        if (!result) {
          db().prepare("UPDATE cache SET checked=? WHERE path=?").run(checked, path);
          return cached<T>(path) ?? pullError("No cached version. Refresh to retry.", 502);
        }
        const data = normalize(result.value, result.more);
        db().prepare("INSERT OR REPLACE INTO cache VALUES (?,?,?,?)").run(path, JSON.stringify(data), result.etag, checked);
        return { data, checked };
      })
      .finally(() => loading.delete(path));
    loading.set(path, operation);
    return operation;
  }
  let saveItem: Database.Statement | undefined;
  function remember(pull: PullItem) {
    saveItem ??= db().prepare(`INSERT INTO pulls(repo,number,title,state,updated) VALUES (?,?,?,?,?)
      ON CONFLICT(repo,number) DO UPDATE SET title=excluded.title,state=excluded.state,updated=excluded.updated
      WHERE excluded.updated>=pulls.updated`);
    saveItem.run(pull.repo, pull.number, pull.title, pull.state, pull.updated);
  }
  const updateRepo = (repo: string) =>
    db()
      .prepare(
        `INSERT INTO repos(repo,touched) VALUES (?,?)
    ON CONFLICT(repo) DO UPDATE SET touched=excluded.touched`
      )
      .run(repo, Date.now());
  const pathFor = (repo: string, number: number) => "/repos/" + repo + "/pulls/" + number;

  async function lookup(repo: string, number: number) {
    const found = db()
      .prepare("SELECT " + itemColumns + " FROM pulls p WHERE repo=? AND number=?")
      .get(repo, number);
    if (found) return found as PullItem;
    // The issues endpoint also represents PRs. Discard bodies and do not open
    // the PR, mark it read or fetch any child resources during a lookup.
    const result = await load("/repos/" + repo + "/issues/" + number, false, (value) => preview(repo, number, value));
    db().transaction(() => {
      updateRepo(repo);
      remember(result.data);
    })();
    return result.data;
  }
  app.get<{ Querystring: Query }>("/api/pr/lookup", async ({ query: q }) => row(await lookup(repository(q), numberOf(q.number))));

  app.get("/api/pr/repos", async (): Promise<PullRepository[]> => {
    if (!available()) return [];
    return (
      db().prepare("SELECT * FROM repos ORDER BY touched DESC").all() as { repo: string; labels: string; folder?: string }[]
    ).map((row) => ({ repo: row.repo, folder: row.folder, labels: JSON.parse(row.labels) }));
  });
  app.patch<{ Body: Query }>("/api/pr/repos", async ({ body }) => {
    const repo = repository(body ?? {});
    if (body.labels !== undefined)
      db()
        .prepare("UPDATE repos SET labels=? WHERE repo=?")
        .run(JSON.stringify(filters(body.labels)), repo);
    db().prepare("UPDATE repos SET touched=? WHERE repo=?").run(Date.now(), repo);
    return { ok: true };
  });
  app.get<{ Querystring: Query }>("/api/pr/labels", async ({ query: q }) => {
    const path = "/repos/" + repository(q) + "/labels?per_page=100&page=" + numberOf(q.page ?? 1);
    return (await load(path, q.live === "1", (value, more) => ({ items: labelNames(value), more }))).data;
  });

  app.get<{ Querystring: Query }>("/api/pr/list", async ({ query: q }): Promise<PullPage<PullRow>> => {
    const repo = repository(q),
      page = numberOf(q.page ?? 1);
    const scope = String(q.scope || "open"),
      sort = String(q.sort || "newest");
    const local: Record<string, string> = {
      history: "p.viewed IS NOT NULL",
      starred: "p.starred=1",
      linked: "EXISTS(SELECT 1 FROM links l WHERE l.repo=p.repo AND l.number=p.number)",
    };
    const term = String(q.search ?? "").trim();
    if (term || Object.hasOwn(local, scope)) {
      const condition = Object.hasOwn(local, scope) ? local[scope] : "1";
      const items = db()
        .prepare(
          `SELECT ${itemColumns} FROM pulls p WHERE p.repo=? AND ${condition}
        AND (instr(lower(p.title),lower(?)) OR instr(CAST(p.number AS TEXT),?))
        ORDER BY ${scope === "history" ? "p.viewed" : "p.number"} DESC LIMIT 101 OFFSET ?`
        )
        .all(repo, term, term.replace(/^#/, "") || "#", (page - 1) * 100) as PullItem[];
      return { items: items.slice(0, 100).map(row), more: items.length > 100, checked: 0 };
    }
    if (!["open", "closed", "merged"].includes(scope) || !["updated", "oldest", "newest", "comments"].includes(sort))
      pullError("Invalid PR filter.");
    const labels = filters(q.label === undefined ? [] : Array.isArray(q.label) ? q.label : [q.label]);
    const path = listPath(repo, scope, sort, labels, page);
    const { data, checked } = await load(path, q.live === "1", (value, more) => {
      const { items, incomplete, total } = pullItems(repo, value);
      db().transaction(() => {
        db().prepare("INSERT OR IGNORE INTO repos(repo,touched) VALUES (?,?)").run(repo, Date.now());
        for (const pull of items) remember(pull);
      })();
      const canContinue = scope === "open" && sort !== "comments" && !labels.length;
      return {
        numbers: [...new Set(items.map((item) => item.number))],
        more: more || (canContinue && page === 10 && total > 1000),
        incomplete,
      };
    });
    const find = db().prepare("SELECT " + itemColumns + " FROM pulls p WHERE repo=? AND number=?");
    return {
      checked,
      items: data.numbers.map((number) => row(find.get(repo, number) as PullItem)),
      more: data.more,
      incomplete: data.incomplete,
    };
  });

  app.get<{ Querystring: Query }>("/api/pr/detail", async ({ query: q }, reply): Promise<PullDetails | null> => {
    const repo = repository(q),
      number = numberOf(q.number),
      path = pathFor(repo, number);
    const live = q.live === "1";
    const head = live ? await load(path, true, (value) => overview(repo, number, value)) : cached<PullOverview>(path);
    if (!head) return null;
    const pull = head.data;
    if (q.live === "parts" && (q.sha !== pull.sha || q.baseSha !== pull.baseSha))
      pullError("The PR changed. Refresh to load its current revision.", 409);
    if (live) {
      db().transaction(() => {
        remember(pull);
        db().prepare("INSERT OR IGNORE INTO repos(repo,touched) VALUES (?,?)").run(repo, Date.now());
        db().prepare("UPDATE pulls SET viewed=?,seen=? WHERE repo=? AND number=?").run(Date.now(), pull.updated, repo, number);
      })();
    }
    const detail: PullDetails = { overview: pull, checked: head.checked, errors: [], parts: {} };
    if (live || q.header === "1") return detail;
    // A click on a tab requests just its sections. Keep older clients working.
    const pending =
      q.section === undefined
        ? [...pullSections]
        : ([...new Set(Array.isArray(q.section) ? q.section : [q.section])] as PullSection[]);
    if (pending.some((section) => !pullSections.includes(section))) pullError("Unknown PR section.");
    let limited = false;
    // Two concurrent readers per open PR. Each section has its own ETag,
    // including CI, which can change without a new head commit.
    async function next() {
      while (pending.length && !reply.raw.destroyed) {
        const section = pending.shift()!;
        const key = sectionPath(pull, section, 1);
        try {
          const snapshot =
            q.live === "parts" && !limited
              ? await load(key, !pull.baseSha || !["files", "commits"].includes(section), (value, more) => ({
                  items: entries(section, value),
                  more,
                }))
              : cached<PullPage<PullEntry>>(key);
          if (snapshot) detail.parts[section] = { ...snapshot.data, checked: snapshot.checked };
        } catch (error) {
          if ((error as { statusCode?: number }).statusCode === 429) limited = true;
          const saved = cached<PullPage<PullEntry>>(key);
          if (saved) detail.parts[section] = { ...saved.data, checked: saved.checked };
          detail.errors.push(section + " · " + (error instanceof Error ? error.message : "Update failed"));
        }
      }
    }
    await Promise.all([next(), next()]);
    return detail;
  });
  app.get<{ Querystring: Query }>("/api/pr/page", async ({ query: q }) => {
    const section = q.section as PullSection,
      page = numberOf(q.page);
    const pull = cached<PullOverview>(pathFor(repository(q), numberOf(q.number)))?.data;
    if (!pull || !pullSections.includes(section) || q.sha !== pull.sha || q.baseSha !== pull.baseSha)
      pullError("Refresh the PR before loading more.", 409);
    const { data, checked } = await load(
      sectionPath(pull, section, page),
      !pull.baseSha || !["files", "commits"].includes(section),
      (value, more) => ({ items: entries(section, value), more })
    );
    return { ...data, checked };
  });
  app.patch<{ Body: Query }>("/api/pr/star", async ({ body }) => {
    const repo = repository(body ?? {}),
      number = numberOf(body.number);
    if (typeof body.starred !== "boolean") pullError("Choose a star state.");
    db().prepare("UPDATE pulls SET starred=? WHERE repo=? AND number=?").run(Number(body.starred), repo, number);
    return { ok: true };
  });

  function linksFor(agent: string, id: string): LinkedPull[] {
    if (!available()) return [];
    return db()
      .prepare(
        `SELECT ${itemColumns},l.reviewed FROM links l JOIN pulls p USING(repo,number)
      WHERE backendId=? AND sessionId=? ORDER BY l.rowid DESC`
      )
      .all(agent, id) as LinkedPull[];
  }

  app.get<{ Querystring: Query }>("/api/pr/links", async ({ query: q }) => {
    if (!available()) return [];
    if (q.backendId) return linksFor(...session(q));
    return db()
      .prepare("SELECT * FROM links WHERE repo=? AND number=? ORDER BY rowid DESC")
      .all(repository(q), numberOf(q.number));
  });
  app.post<{ Body: Query }>("/api/pr/link", async ({ body: q }) => {
    const repo = repository(q ?? {}),
      number = numberOf(q.number),
      [agent, id] = session(q);
    if (q.unlink === true) {
      db().prepare("DELETE FROM links WHERE repo=? AND number=? AND backendId=? AND sessionId=?").run(repo, number, agent, id);
    } else {
      await lookup(repo, number);
      const reviewed = q.reviewed && cached<PullOverview>(pathFor(repo, number))?.data.sha;
      if (q.reviewed && reviewed !== q.reviewed) pullError("The PR changed. Refresh before marking it reviewed.", 409);
      db().transaction(() => {
        updateRepo(repo);
        if (typeof q.folder === "string" && q.folder.length <= 4096)
          db().prepare("UPDATE repos SET folder=? WHERE repo=?").run(q.folder, repo);
        db().prepare("INSERT OR IGNORE INTO links(repo,number,backendId,sessionId) VALUES(?,?,?,?)").run(repo, number, agent, id);
        if (reviewed && q.reviewed === reviewed)
          db()
            .prepare("UPDATE links SET reviewed=? WHERE repo=? AND number=? AND backendId=? AND sessionId=?")
            .run(reviewed, repo, number, agent, id);
      })();
    }
    return linksFor(agent, id);
  });

  // Reading and deleting native sessions must keep working even if the
  // optional local PR database is missing or unreadable.
  return {
    links(agent: string, id: string) {
      try {
        return linksFor(agent, id);
      } catch {
        app.log.warn("Could not read PR links.");
        return [];
      }
    },
    remove(agent: string, ids: string[]) {
      try {
        if (!available()) return;
        const remove = db().prepare("DELETE FROM links WHERE backendId=? AND sessionId=?");
        db().transaction(() => {
          for (const id of ids) remove.run(agent, id);
        })();
      } catch {
        app.log.warn("Could not clean up PR links.");
      }
    },
  };
}
