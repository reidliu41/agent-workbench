import React, { useEffect, useState } from "react";
import {
  pullUrl,
  type NativeCliSession,
  type PullDetails,
  type PullEntry,
  type PullLink,
  type PullPage,
  type PullRef,
  type PullSection,
  type PullStart,
  type LinkedPull,
} from "@agent-workbench/protocol";
import { Diff } from "./Diff";
import { CheckList } from "./CheckList";
import { Preview } from "../NotesPanel";
import { type Api, linkChanged, linkPull, messageOf, query, refOf } from "./api";
import { SessionPicker, StartDialog } from "./Dialogs";
import "./pulls.css";

const sections = {
  Overview: [],
  Files: ["files"],
  Comments: ["comments", "reviews", "inline"],
  Commits: ["commits"],
  CI: ["checks", "statuses"],
} as const;
type Tab = keyof typeof sections;
const names = {
  comments: "Conversation",
  reviews: "Reviews",
  inline: "Inline comments",
  commits: "Commits",
  files: "Changed files",
  checks: "Checks",
  statuses: "Commit statuses",
};
type Link = PullLink & { reviewed?: string };
export type Actions = {
  sessions: NativeCliSession[];
  review?: NativeCliSession;
  agent: string;
  path?: string;
  open: (s: NativeCliSession) => void;
  start: (draft: PullStart) => void;
};

function Source({ href, children }: { href?: string; children: React.ReactNode }) {
  return href && /^https:\/\//i.test(href) ? (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ) : (
    <>{children}</>
  );
}
function Entry({ entry, section, split }: { entry: PullEntry; section: PullSection; split: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const title = (
    <>
      <strong>{entry.name}</strong>
      {entry.status && (
        <span className="pr-state" data-status={entry.status.toLowerCase()}>
          {entry.status}
        </span>
      )}
      {entry.date && <small>{new Date(entry.date).toLocaleString()}</small>}
    </>
  );
  return section === "files" ? (
    <details className="pr-file" onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary>
        {title} <b>+{entry.additions}</b> <i>−{entry.deletions}</i>
      </summary>
      {expanded &&
        (entry.text ? (
          <Diff patch={entry.text} split={split} />
        ) : (
          <p>
            <Source href={entry.url}>No inline patch returned. Open file on GitHub ↗</Source>
          </p>
        ))}
    </details>
  ) : (
    <article className="pr-entry">
      <header>
        <Source href={entry.url}>{title}</Source>
      </header>
      {entry.path && <code>{entry.path}</code>}
      {entry.text && (section === "commits" ? <pre>{entry.text}</pre> : <Preview text={entry.text} />)}
    </article>
  );
}

function Results({ api, item, section, split }: { api: Api; item: PullDetails; section: PullSection; split: boolean }) {
  const page = item.parts[section];
  const [more, setMore] = useState<PullPage<PullEntry>[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  if (!page) return null;
  const items = [page, ...more].flatMap((p) => p.items);
  const hasMore = (more.at(-1) ?? page).more;
  const ci = section === "checks" || section === "statuses";
  if (ci && !items.length && !hasMore) {
    if (section === "statuses" || item.parts.statuses?.items.length !== 0) return null;
    return <p className="empty">No CI results reported for this revision.</p>;
  }
  return (
    <section className="pr-results">
      {ci ? (
        <CheckList title={names[section]} items={items} more={hasMore} />
      ) : (
        <>
          <h4>{names[section]} · {items.length}{hasMore && "+"}</h4>
          {items.map((entry, i) => (
            <Entry entry={entry} section={section} split={split} key={i} />
          ))}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {hasMore && (
        <button
          className="secondary"
          disabled={loading}
          onClick={async () => {
            setLoading(true);
            try {
              const next = await api<PullPage<PullEntry>>(
                query("page", {
                  ...refOf(item.overview),
                  sha: item.overview.sha,
                  baseSha: item.overview.baseSha,
                  section,
                  page: more.length + 2,
                })
              );
              setMore([...more, next]);
              setError("");
            } catch (e) {
              setError(messageOf(e));
            } finally {
              setLoading(false);
            }
          }}
        >
          {loading ? "Loading…" : "Load more"}
        </button>
      )}
    </section>
  );
}

function LinkedSessions({ api, item, actions }: { api: Api; item: PullDetails; actions: Actions }) {
  const pull = item.overview;
  const [links, setLinks] = useState<Link[]>([]);
  const [dialog, setDialog] = useState<"new" | "link">();
  const [error, setError] = useState("");
  const [extra, setExtra] = useState<NativeCliSession[]>([]);
  const [loading, setLoading] = useState(false);
  const loaded = new Set(actions.sessions.map((s) => s.backendId));
  const sessions = [...actions.sessions, ...extra.filter((s) => !loaded.has(s.backendId))];
  const match = (link: PullLink) => sessions.find((s) => s.backendId === link.backendId && s.id === link.sessionId);
  useEffect(() => {
    let current = true;
    const read = () =>
      api<Link[]>(query("links", refOf(pull)))
        .then((result) => {
          if (current) setLinks(result);
        })
        .catch((e) => setError(messageOf(e)));
    void read();
    window.addEventListener(linkChanged, read);
    return () => {
      current = false;
      window.removeEventListener(linkChanged, read);
    };
  }, [api, pull.repo, pull.number]);
  // Resolve names from native catalogs without importing or starting sessions.
  useEffect(() => {
    const missing = (dialog === "link" ? ["codex", "claude", "opencode"] : [...new Set(links.map((l) => l.backendId))]).filter(
      (agent) => !actions.sessions.some((s) => s.backendId === agent)
    );
    if (!missing.length) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    void Promise.allSettled(
      missing.map((backendId) =>
        api<{ sessions: NativeCliSession[] }>("/api/native-sessions?backendId=" + backendId, { signal: controller.signal })
      )
    ).then((results) => {
      if (controller.signal.aborted) return;
      setExtra(results.flatMap((r) => (r.status === "fulfilled" ? r.value.sessions : [])));
      setLoading(false);
      if (results.some((r) => r.status === "rejected")) setError("Some agent sessions could not be loaded.");
    });
    return () => controller.abort();
  }, [links, dialog, api, actions.agent]);
  return (
    <section className="pr-related">
      <header>
        <strong>Sessions · {links.length}</strong>
        <button className="secondary" onClick={() => setDialog("link")}>
          Link existing
        </button>
        <button onClick={() => setDialog("new")}>+ New session</button>
      </header>
      {links.map((link) => {
        const s = match(link);
        return (
          <div key={link.backendId + link.sessionId}>
            <button className="secondary pr-linked-name" title={s?.cwd} disabled={!s} onClick={() => s && actions.open(s)}
              aria-current={actions.review?.backendId === link.backendId && actions.review.id === link.sessionId || undefined}>
              {s?.displayName ?? (loading ? "Loading…" : link.sessionId)} <small>· {s?.backendName ?? link.backendId}</small>
            </button>
            {link.reviewed && link.reviewed !== pull.sha && (
              <Source href={`https://github.com/${pull.repo}/compare/${link.reviewed}...${pull.sha}`}>Changes ↗</Source>
            )}
            <button
              className="secondary"
              disabled={link.reviewed === pull.sha}
              title="Mark this revision reviewed locally for this session"
              onClick={() => linkPull(api, { ...link, reviewed: pull.sha }).catch((e) => setError(messageOf(e)))}
            >
              {link.reviewed === pull.sha ? "Reviewed" : "Mark reviewed"}
            </button>
            <button
              className="secondary"
              title="Unlink · Keep this session"
              aria-label={"Unlink " + (s?.displayName ?? link.sessionId)}
              onClick={() => linkPull(api, { ...link, unlink: true }).catch((e) => setError(messageOf(e)))}
            >
              ×
            </button>
          </div>
        );
      })}
      {error && <p role="alert">{error}</p>}
      {dialog === "link" && (
        <SessionPicker
          api={api}
          pull={pull}
          links={links}
          sessions={sessions}
          loading={loading}
          close={() => setDialog(undefined)}
        />
      )}
      {dialog === "new" && (
        <StartDialog
          api={api}
          initialAgent={actions.agent}
          start={actions.start}
          pull={pull}
          path={actions.path ?? sessions.find((s) => s.cwd.split(/[\\/]/).pop()?.toLowerCase() === pull.repo.split("/")[1])?.cwd}
          close={() => setDialog(undefined)}
        />
      )}
    </section>
  );
}

export function Detail({
  api,
  target,
  close,
  actions,
  onRead,
  update,
}: {
  api: Api;
  target: PullRef;
  close: () => void;
  actions?: Actions;
  onRead?: (item: PullDetails) => void;
  update?: (content: string) => void;
}) {
  const [item, setItem] = useState<PullDetails>();
  const [tab, setTab] = useState<Tab>("Overview");
  const [split, setSplit] = useState(false);
  const [pending, setPending] = useState(false);
  const [warnings, setWarnings] = useState<Partial<Record<Tab, string[]>>>({});
  const detailRef = React.useRef<HTMLElement>(null);
  const tabsRef = React.useRef<HTMLElement>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [reload, setReload] = useState(0);
  const { repo, number } = target;
  useEffect(() => {
    const controller = new AbortController();
    const read = (live?: string) =>
      api<PullDetails | null>(query("detail", { repo, number, live, header: 1 }), { signal: controller.signal });
    setWarnings({});
    setError("");
    setBusy(true);
    void (async () => {
      const saved = await read();
      if (controller.signal.aborted) return;
      if (saved) setItem(saved);
      const head = await read("1");
      if (!head || controller.signal.aborted) return;
      setItem(head);
      onRead?.(head);
    })()
      .catch((e) => {
        if (!controller.signal.aborted) setError(messageOf(e));
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [repo, number, reload, api]);
  const pull = item?.overview;
  // The overview costs one request. Only revalidate the currently selected
  // section, and reuse it when moving between tabs of the same open PR.
  useEffect(() => {
    if (!pull || busy || tab === "Overview" || warnings[tab]) return;
    const controller = new AbortController();
    const { sha, baseSha } = pull;
    setPending(true);
    void api<PullDetails>(query("detail", { repo, number, live: "parts", section: sections[tab], sha, baseSha }), {
      signal: controller.signal,
    })
      .then((result) => {
        if (controller.signal.aborted) return;
        setItem((current) => current && { ...current, parts: { ...current.parts, ...result.parts } });
        setWarnings((old) => ({ ...old, [tab]: result.errors.map(messageOf) }));
      })
      .catch((e) => {
        if (!controller.signal.aborted) setWarnings((old) => ({ ...old, [tab]: [messageOf(e)] }));
      })
      .finally(() => {
        if (!controller.signal.aborted) setPending(false);
      });
    return () => {
      controller.abort();
      setPending(false);
    };
  }, [api, repo, number, pull, busy, tab, warnings]);
  const reviewed = (target as LinkedPull).reviewed;
  return (
    <section ref={detailRef} className="pr-detail" aria-label="Pull request details">
      <header className="pr-top">
        <Source href={pullUrl(target)}>
          <span>{repo}</span> #{number} ↗
        </Source>
        {pull && (
          <span className="pr-state" data-status={pull.state}>
            {pull.draft ? "Draft" : pull.state}
          </span>
        )}
        <span className="pr-spacer" />
        <button
          className="secondary"
          disabled={busy || pending}
          aria-label="Refresh PR"
          title="Refresh PR"
          onClick={() => setReload((v) => v + 1)}
        >
          ↻
        </button>
        <button className="secondary" aria-label="Close PR" onClick={close}>
          ×
        </button>
      </header>
      {busy && (
        <div role="status" className="pr-progress">
          {item ? "Checking for updates…" : "Opening pull request…"}
        </div>
      )}
      {error && (
        <p role="alert">
          {item && "Showing saved data. "}
          {error}
        </p>
      )}
      {pull && item && (
        <>
          <div className="pr-summary">
            <h2>{pull.title}</h2>
            <div>
              @{pull.author} · {pull.files} {pull.files === 1 ? "file" : "files"} · <b>+{pull.additions}</b>{" "}
              <i>−{pull.deletions}</i>
              {pull.state === "open" &&
                (pull.mergeable === false
                  ? " · Conflicts"
                  : pull.mergeable === true
                    ? " · No conflicts"
                    : " · Conflicts unknown")}
            </div>
            <small>
              {pull.branch} → {pull.base} · {pull.sha?.slice(0, 8)}
            </small>
            {update && reviewed && reviewed !== pull.sha && (
              <button
                className="secondary"
                onClick={() =>
                  update(
                    "Review changes since my last review of " +
                      pullUrl(pull) +
                      "\nhttps://github.com/" +
                      repo +
                      "/compare/" +
                      reviewed +
                      "..." +
                      pull.sha
                  )
                }
              >
                Insert follow-up prompt
              </button>
            )}
          </div>
          {actions && <LinkedSessions api={api} item={item} actions={actions} />}
          <nav ref={tabsRef} aria-label="PR tabs">
            {(Object.keys(sections) as Tab[]).map((name) => (
              <button
                key={name}
                className="secondary"
                aria-pressed={tab === name}
                onClick={() => {
                  const view = detailRef.current,
                    nav = tabsRef.current;
                  if (view && nav && nav.getBoundingClientRect().top < view.getBoundingClientRect().top + 50)
                    view.scrollTop += nav.getBoundingClientRect().top - view.getBoundingClientRect().top - 50;
                  setTab(name);
                }}
              >
                {name}
              </button>
            ))}
          </nav>
          {pending && (
            <div role="status" className="pr-progress">
              Loading {tab}…
            </div>
          )}
          {warnings[tab]?.length ? (
            <div className="pr-warnings" role="alert">
              {warnings[tab]?.map((e) => (
                <div key={e}>{e}</div>
              ))}
            </div>
          ) : null}
          <div className="pr-content" key={tab}>
            {tab === "Files" && item.parts.files && (
              <div className="pr-diff-mode" role="group" aria-label="Diff view">
                <button className="secondary" aria-pressed={!split} onClick={() => setSplit(false)}>
                  Unified
                </button>
                <button className="secondary" aria-pressed={split} onClick={() => setSplit(true)}>
                  Split
                </button>
              </div>
            )}
            {tab === "Overview" ? (
              <Preview text={pull.body || "No description."} />
            ) : (
              sections[tab].map((section) => (
                <Results key={section + item.checked} api={api} section={section} item={item} split={split} />
              ))
            )}
            <small>Checked {new Date(item.checked).toLocaleString()}</small>
          </div>
        </>
      )}
    </section>
  );
}
