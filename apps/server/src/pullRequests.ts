import { registerReviewDrafts } from "./reviewDrafts.js";
import { existsSync, chmodSync } from "node:fs";
import Database from "better-sqlite3";
import type { FastifyInstance } from "fastify";
import { migratePullTags, registerPullTags, tagId } from "./pullTags.js";
import {
  pullSections,
  repositoryName,
  type PullOverview,
  type PullEntry,
  type PullPage,
  type PullSection,
  type PullItem,
  type PullRef,
  type PullRow,
  type PullReview,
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
      author TEXT, created TEXT, eventAt TEXT, review TEXT, reviewChecked INTEGER,
      viewed INTEGER, seen TEXT, PRIMARY KEY(repo,number));
    CREATE TABLE IF NOT EXISTS cache(path TEXT PRIMARY KEY, data TEXT, etag TEXT, checked INTEGER);
    CREATE TABLE IF NOT EXISTS links(repo TEXT, number INTEGER, backendId TEXT, sessionId TEXT,
      PRIMARY KEY(repo,number,backendId,sessionId));
    CREATE INDEX IF NOT EXISTS session_links ON links(backendId,sessionId);
    CREATE INDEX IF NOT EXISTS recent ON pulls(repo,viewed DESC);
  `);
  db.transaction(() => {
    migratePullTags(db);
    const column = db.prepare("SELECT 1 FROM pragma_table_info('pulls') WHERE name=?");
    if (!column.get("reviewChecked")) db.exec("ALTER TABLE pulls ADD COLUMN reviewChecked INTEGER");
    if (column.get("eventAt")) return;
    for (const name of ["author", "created", "eventAt", "review"]) db.exec("ALTER TABLE pulls ADD COLUMN " + name + " TEXT");
    // Keep saved pages usable offline. On the next refresh a 304 would leave old rows without metadata.
    db.exec(`UPDATE cache SET etag=NULL WHERE path LIKE '/search/issues?%' OR path LIKE '/repos/%/pulls?%'
      OR path GLOB '/repos/*/pulls/[0-9]*' AND instr(path,'?')=0`);
  }).immediate();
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
function queryLabels(q: Query) {
  return filters(q.label === undefined ? [] : Array.isArray(q.label) ? q.label : [q.label]);
}
type Snapshot<T> = { data: T; checked: number; fromCache?: boolean };
type Stored = { data: string; etag: string | null; checked: number };
const itemColumns = "p.repo,p.number,p.title,p.state,p.updated,p.author,p.created,p.eventAt,p.review,p.reviewChecked,p.seen";
const rowColumns = itemColumns + `,(SELECT group_concat(tag) FROM pr_tag_links t
  WHERE t.repo=p.repo AND t.number=p.number) AS tagList`;
type SavedItem = PullItem & { reviewChecked?: number; tagList?: string };

// List and lookup responses never include the PR body.
function row({ repo, number, title, state, author, eventAt, review, reviewChecked, tagList, seen, updated }: SavedItem): PullRow {
  return {
    repo, number, title, state,
    author: author || undefined, eventAt: eventAt || undefined, review: review ?? (reviewChecked ? null : undefined),
    ...(tagList && { tagIds: tagList.split(",").map(Number) }), ...(seen && seen !== updated && { changed: true }),
  };
}

// Both the gateway and review CLI use the same overview cache and schema.
// Opening a local draft must not mark a PR read or request its other tabs.
function pullLibrary(file: string, readOnly = false) {
  const githubGet = createGitHubReader();
  let active: Database.Database | undefined;
  const onDisk = existsSync(file);
  const db = () => (active ??= readOnly && onDisk
    ? new Database(file, { readonly: true, fileMustExist: true, timeout: 500 })
    : openDatabase(file));
  const available = () => !!active || onDisk;
  const loading = new Map<string, Promise<Snapshot<unknown>>>();
  function cached<T>(path: string): Snapshot<T> | undefined {
    const row = db().prepare("SELECT data,checked FROM cache WHERE path=?").get(path) as Stored | undefined;
    return row && { data: JSON.parse(row.data), checked: row.checked };
  }
  function load<T>(path: string, live: boolean | "replace", normalize: (value: unknown, more: boolean) => T): Promise<Snapshot<T>> {
    const hit = !live && cached<T>(path);
    if (hit) return Promise.resolve({ ...hit, fromCache: true });
    // Cached CLI listings never need a writable connection. Upgrade only on a cache miss or refresh.
    if (active?.readonly) {
      active.close();
      active = undefined;
      readOnly = false;
    }
    const existing = loading.get(path);
    if (existing) return existing as Promise<Snapshot<T>>;
    const entry = db().prepare("SELECT etag FROM cache WHERE path=?").get(path) as Pick<Stored, "etag"> | undefined;
    const operation = githubGet(path.replace(/#.*$/, ""), live === "replace" ? undefined : entry?.etag ?? undefined)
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
    saveItem ??= db().prepare(`INSERT INTO pulls(repo,number,title,state,updated,author,created,eventAt) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(repo,number) DO UPDATE SET title=excluded.title,state=excluded.state,updated=excluded.updated,
        author=excluded.author,created=excluded.created,eventAt=excluded.eventAt,
        review=CASE WHEN excluded.updated=pulls.updated AND excluded.state=pulls.state THEN pulls.review END,
        reviewChecked=CASE WHEN excluded.updated=pulls.updated AND excluded.state=pulls.state THEN pulls.reviewChecked END
      WHERE excluded.updated>=pulls.updated`);
    saveItem.run(pull.repo, pull.number, pull.title, pull.state, pull.updated, pull.author || null, pull.created || null, pull.eventAt || null);
  }
  const updateRepo = (repo: string) =>
    db()
      .prepare(
        `INSERT INTO repos(repo,touched) VALUES (?,?)
    ON CONFLICT(repo) DO UPDATE SET touched=excluded.touched`
      )
      .run(repo, Date.now());
  const pathFor = (repo: string, number: number) => "/repos/" + repo + "/pulls/" + number;
  const head = async ({ repo, number }: PullRef, live = false) =>
    (await load(pathFor(repo, number), live, (value) => overview(repo, number, value))).data;
  function link({ repo, number }: PullRef, backendId: string, sessionId: string) {
    return db().prepare("INSERT OR IGNORE INTO links(repo,number,backendId,sessionId) VALUES(?,?,?,?)")
      .run(repo, number, backendId, sessionId);
  }
  return { db, available, cached, load, pathFor, head, link, remember, updateRepo, githubGet, close: () => active?.close() };
}

export function reviewLibrary(file: string, listing: boolean) {
  const { db, available, cached, pathFor, head, link, remember, updateRepo, close } = pullLibrary(file, listing);
  return {
    db, head, close,
    links(backendId: string, sessionId: string) {
      if (!available()) return [];
      return db().prepare("SELECT repo,number FROM links WHERE backendId=? AND sessionId=? ORDER BY rowid DESC")
        .all(backendId, sessionId) as PullRef[];
    },
    cachedHead(ref: PullRef) {
      return available() ? cached<PullOverview>(pathFor(ref.repo, ref.number))?.data : undefined;
    },
    linkDraft(pull: PullOverview, backendId: string, sessionId: string) {
      if (link(pull, backendId, sessionId).changes) {
        remember(pull);
        updateRepo(pull.repo);
      }
    }
  };
}

export function registerPullRequests(app: FastifyInstance, storePath: string) {
  const file = storePath + ".pr.sqlite";
  const { db, available, cached, load, pathFor, head, link, remember, updateRepo, githubGet, close } = pullLibrary(file);
  registerPullTags(app, db);
  app.addHook("onClose", async () => { close(); });
  registerReviewDrafts(app,{
    db, session,
    target: q=>({repo:repository(q),number:numberOf(q.number)}),
    head,
    files: async (pull,page)=>(await load(sectionPath(pull,"files",page),!pull.baseSha,
      (value,more)=>({items:entries("files",value),more}))).data,
    comments: pull=>cached<PullPage<PullEntry>>(sectionPath(pull,"inline",1))?.data.items ?? [],
  });

  async function lookup(repo: string, number: number, fillMetadata = false) {
    const find = db().prepare("SELECT " + rowColumns + " FROM pulls p WHERE repo=? AND number=?");
    const found = find.get(repo, number) as SavedItem | undefined;
    if (found && (!fillMetadata || found.created)) return found;
    // The issues endpoint also represents PRs. Discard bodies and do not open
    // the PR, mark it read or fetch any child resources during a lookup.
    const result = await load("/repos/" + repo + "/issues/" + number, found ? "replace" : false, (value) => preview(repo, number, value))
      .catch((error) => { if (!found) throw error; });
    if (!result) return found!;
    db().transaction(() => {
      updateRepo(repo);
      remember(result.data);
    })();
    return find.get(repo, number) as SavedItem;
  }
  app.get<{ Querystring: Query }>("/api/pr/lookup", async ({ query: q }) => row(await lookup(repository(q), numberOf(q.number), true)));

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
      tagged: "EXISTS(SELECT 1 FROM pr_tag_links t WHERE t.repo=p.repo AND t.number=p.number)",
      linked: "EXISTS(SELECT 1 FROM links l WHERE l.repo=p.repo AND l.number=p.number)",
    };
    const term = String(q.search ?? "").trim();
    const tags = (q.tag === undefined ? [] : Array.isArray(q.tag) ? q.tag : [q.tag]).map(tagId);
    const localScope = Object.hasOwn(local, scope);
    if (term || tags.length || localScope) {
      const conditions = ["p.repo=?"];
      const values = [repo];
      if (localScope) conditions.push(local[scope]!);
      else if (tags.length) {
        conditions.push("p.state=?");
        values.push(scope);
      }
      if (tags.length) {
        conditions.push("p.number IN (SELECT number FROM pr_tag_links WHERE repo=? AND tag IN (SELECT value FROM json_each(?)))");
        values.push(repo, JSON.stringify(tags));
      }
      if (term) {
        conditions.push("(instr(lower(p.title),lower(?)) OR instr(CAST(p.number AS TEXT),?))");
        values.push(term, term.replace(/^#/, "") || "#");
      }
      const items = db()
        .prepare(
          `SELECT ${rowColumns} FROM pulls p WHERE ${conditions.join(" AND ")}
        ORDER BY ${scope === "history" ? "p.viewed" : "p.number"} DESC LIMIT 101 OFFSET ?`
        )
        .all(...values, (page - 1) * 100) as SavedItem[];
      return { items: items.slice(0, 100).map(row), more: items.length > 100, checked: 0 };
    }
    if (!["open", "closed", "merged"].includes(scope) || !["updated", "oldest", "newest", "comments"].includes(sort))
      pullError("Invalid PR filter.");
    const labels = queryLabels(q);
    const path = listPath(repo, scope, sort, labels, page);
    const readPage = (live: boolean | "replace") => load(path, live, (value, more) => {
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
    const find = db().prepare("SELECT " + rowColumns + " FROM pulls p WHERE repo=? AND number=?");
    const readItems = (numbers: number[]) => numbers.map((number) => find.get(repo, number) as SavedItem);
    let snapshot = await readPage(q.live === "1");
    let items = readItems(snapshot.data.numbers);
    // Rehydrate a legacy page with one list GET, never a detail request per PR.
    let warning: string | undefined;
    if (snapshot.fromCache && items.some((item) => !item.created)) {
      try {
        snapshot = await readPage("replace");
        items = readItems(snapshot.data.numbers);
      } catch (error) {
        if (!(error instanceof Error) || !("code" in error) || error.code !== "PULL_ERROR") throw error;
        warning = "Showing cached titles. " + error.message;
      }
    }
    const { checked, data } = snapshot;
    return { checked, items: items.map(row), more: data.more, incomplete: data.incomplete, warning };
  });

  // Anonymous search supports review qualifiers but doesn't include a decision
  // on ordinary list rows. The browser fills each page after showing the titles.
  app.get<{ Querystring: Query }>("/api/pr/review-status", async ({ query: q }, reply) => {
    const repo = repository(q);
    const numbers = String(q.numbers ?? "").split(",").map(numberOf);
    if (numbers.length > 100) pullError("Choose up to 100 PRs.");
    const labels = queryLabels(q);
    const batch = db().prepare(`SELECT number,created,state,updated FROM pulls
      WHERE repo=? AND number IN (${numbers.map(() => "?")}) AND created IS NOT NULL ORDER BY created`)
      .all(repo, ...numbers) as Pick<PullItem, "number" | "created" | "state" | "updated">[];
    const since = batch[0]?.created, until = batch.at(-1)?.created;
    if (!since || !until) pullError("Refresh the PR list to load creation dates first.");
    const scope = batch.every((p) => p.state === batch[0]!.state) ? batch[0]!.state : "";
    const matches = new Map<number, { status: PullReview; updated: string; state: string }[]>();
    let incomplete = batch.length !== numbers.length;
    const statuses = ["approved", "changes_requested", "required"] as const;
    for (const [index, status] of statuses.entries()) {
      if (reply.raw.destroyed) return;
      githubGet.checkReviewBudget(statuses.length - index);
      const path = listPath(repo, scope, String(q.sort), labels, 1, { status, since, until });
      const { data } = await load(path, true, (value, more) => {
        const results = pullItems(repo, value);
        return {
          items: results.items.map(({ number, updated, state }) => ({ number, updated, state })),
          partial: more || results.incomplete || results.total > results.items.length,
        };
      });
      incomplete ||= data.partial;
      for (const { number, updated, state } of data.items) {
        matches.set(number, [...(matches.get(number) ?? []), { status, updated, state }]);
      }
    }
    // Never infer approval from a missing match, stale index or conflicting results.
    const save = db().prepare("UPDATE pulls SET review=?,reviewChecked=? WHERE repo=? AND number=? AND updated=? AND state=?");
    const reviews: Record<number, PullReview | null> = {};
    db().transaction(() => {
      for (const p of batch) {
        const hits = matches.get(p.number);
        const hit = hits?.length === 1 ? hits[0] : undefined;
        const review = hit && hit.updated === p.updated && hit.state === p.state ? hit.status : null;
        if (hits && !review) incomplete = true;
        if (save.run(review, review || !incomplete ? Date.now() : null, repo, p.number, p.updated, p.state).changes) reviews[p.number] = review;
        else incomplete = true;
      }
    })();
    return { reviews, incomplete };
  });

  app.get<{ Querystring: Query }>("/api/pr/detail", async ({ query: q }, reply): Promise<PullDetails | null> => {
    const repo = repository(q),
      number = numberOf(q.number),
      path = pathFor(repo, number);
    const live = q.live === "1";
    const head = live ? await load(path, true, (value) => overview(repo, number, value)) : cached<PullOverview>(path);
    if (!head) return null;
    const pull = { ...head.data };
    if (q.live === "parts" && (q.sha !== pull.sha || q.baseSha !== pull.baseSha))
      pullError("The PR changed. Refresh to load its current revision.", 409);
    if (live) {
      db().transaction(() => {
        remember(pull);
        db().prepare("INSERT OR IGNORE INTO repos(repo,touched) VALUES (?,?)").run(repo, Date.now());
        const saved = db().prepare("UPDATE pulls SET viewed=?,seen=? WHERE repo=? AND number=? RETURNING review,updated")
          .get(Date.now(), pull.updated, repo, number) as Pick<PullItem, "review" | "updated">;
        if (saved.review && saved.updated === pull.updated) pull.review = saved.review;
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
  app.patch<{ Body: Query }>("/api/pr/tag", async ({ body }) => {
    const repo = repository(body ?? {}),
      number = numberOf(body.number), id = tagId(body.id);
    if (typeof body.enabled !== "boolean") pullError("Choose whether to apply the tag.");
    return db().transaction(() => {
      if (!db().prepare("SELECT 1 FROM pulls WHERE repo=? AND number=?").get(repo, number)) pullError("Unknown PR.", 404);
      if (!db().prepare("SELECT 1 FROM pr_tags WHERE id=?").get(id)) pullError("Tag no longer exists.", 404);
      if (body.enabled) db().prepare("INSERT OR IGNORE INTO pr_tag_links VALUES(?,?,?)").run(repo, number, id);
      else db().prepare("DELETE FROM pr_tag_links WHERE repo=? AND number=? AND tag=?").run(repo, number, id);
      return db().prepare("SELECT tag FROM pr_tag_links WHERE repo=? AND number=? ORDER BY tag").pluck().all(repo, number) as number[];
    }).immediate();
  });

  function linksFor(agent: string, id: string): LinkedPull[] {
    if (!available()) return [];
    return db()
      .prepare(
        `SELECT ${itemColumns} FROM links l JOIN pulls p USING(repo,number)
      WHERE backendId=? AND sessionId=? ORDER BY l.rowid DESC`
      )
      .all(agent, id) as LinkedPull[];
  }

  app.get<{ Querystring: Query }>("/api/pr/links", async ({ query: q }) => {
    if (!available()) return [];
    if (q.backendId) return linksFor(...session(q));
    return db()
      .prepare("SELECT repo,number,backendId,sessionId FROM links WHERE repo=? AND number=? ORDER BY rowid DESC")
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
      db().transaction(() => {
        updateRepo(repo);
        if (typeof q.folder === "string" && q.folder.length <= 4096)
          db().prepare("UPDATE repos SET folder=? WHERE repo=?").run(q.folder, repo);
        link({repo, number}, agent, id);
      })();
    }
    return linksFor(agent, id);
  });

  // Reading and deleting native sessions must keep working even if the
  // optional local PR database is missing or unreadable.
  return {
    links(agent: string, id: string, fromDraft = false) {
      try {
        // The first draft may have created the database after this gateway started.
        if (fromDraft && !available() && existsSync(file)) db();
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
