import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { repositoryName, type PullRepository, type PullPage, type PullRow, type PullRef } from "@agent-workbench/protocol";
import { Divider } from "./Divider";
import { PullZoom } from "./PullZoom";
import { Detail, type Actions } from "./Detail";
import { Dialog, Labels, PullInput } from "./Dialogs";
import { type Api, linkChanged, messageOf, query, refOf } from "./api";
import "./pulls.css";

const scopes = ["Open", "Closed", "Merged", "Starred", "History", "Linked"];
export default function Workspace({ api, ...actions }: Actions & { api: Api }) {
  const [repos, setRepos] = useState<PullRepository[]>([]);
  const [repo, setRepo] = useState("");
  const [ready, setReady] = useState(false);
  const [scope, setScope] = useState("open");
  const [sort, setSort] = useState("newest");
  const [search, setSearch] = useState("");
  const [dialog, setDialog] = useState<"repo" | "open" | "labels">();
  const [input, setInput] = useState("");
  const [lookup, setLookup] = useState<PullRow>();
  const [selection, setSelection] = useState<PullRef>();

  const [page, setPage] = useState(0);
  const [items, setItems] = useState<PullRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState(0);
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const tooltip = useRef<HTMLDivElement>(null);
  function hideTitle() {
    if (tooltip.current) tooltip.current.hidden = true;
  }
  function showTitle(button: HTMLButtonElement) {
    const label = button.querySelector("span"),
      tip = tooltip.current;
    if (!label || !tip || label.scrollWidth <= label.clientWidth) return;
    const box = button.getBoundingClientRect();
    tip.style.setProperty("--pr-scale", getComputedStyle(button).getPropertyValue("--pr-scale"));
    tip.textContent = label.textContent;
    tip.hidden = false;
    const beside = box.right + tip.offsetWidth + 24 <= window.innerWidth;
    tip.style.left = (beside ? box.right + 12 : Math.min(box.left, window.innerWidth - tip.offsetWidth - 12)) + "px";
    const top = beside
      ? Math.min(box.top, window.innerHeight - tip.offsetHeight - 12)
      : box.bottom + tip.offsetHeight + 16 <= window.innerHeight
        ? box.bottom + 5
        : box.top - tip.offsetHeight - 5;
    tip.style.top = Math.max(8, top) + "px";
  }
  const request = useRef<AbortController | undefined>(undefined);
  const firstPage = useRef<{ repo: string; page: PullPage<PullRow> } | undefined>(undefined);
  const refreshed = useRef(false);
  const current = repos.find((r) => r.repo === repo);
  const labels = current?.labels ?? [];
  const local = !!search.trim() || ["history", "starred", "linked"].includes(scope);
  useEffect(() => {
    const controller = new AbortController();
    api<PullRepository[]>("/api/pr/repos", { signal: controller.signal })
      .then((rows) => {
        setRepos(rows);
        setRepo(rows[0]?.repo ?? "");
      })
      .catch((e) => setError(messageOf(e)))
      .finally(() => setReady(true));
    return () => {
      controller.abort();
      request.current?.abort();
    };
  }, [api]);

  async function list(next: number, live = false) {
    request.current?.abort();
    const controller = (request.current = new AbortController());
    setBusy(true);
    setError("");
    try {
      if (next === 1) refreshed.current = live;
      const initial = firstPage.current;
      firstPage.current = undefined;
      const result =
        initial?.repo === repo && !live && !local && next === 1 && scope === "open" && sort === "newest" && !labels.length
          ? initial.page
          : await api<PullPage<PullRow>>(
              query("list", {
                repo,
                scope,
                sort,
                label: labels,
                page: next,
                search: search.trim(),
                live: refreshed.current ? 1 : undefined,
              }),
              { signal: controller.signal }
            );
      if (controller.signal.aborted) return;
      setPage(next);
      setMore(result.more);
      setChecked(result.checked);
      setItems((previous) => {
        const rows = new Map<number, PullRow>();
        if (next > 1) for (const row of previous) rows.set(row.number, row);
        for (const row of result.items) rows.set(row.number, row);
        return [...rows.values()];
      });
      if (result.incomplete) setError("GitHub returned a partial result. Refresh to retry.");
    } catch (e) {
      if (!controller.signal.aborted) setError(messageOf(e));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  useEffect(() => {
    request.current?.abort();
    if (!repo || lookup) {
      setBusy(false);
      return;
    }
    setItems([]);
    setChecked(0);
    setMore(false);
    const timer = window.setTimeout(() => void list(1), search ? 180 : 0);
    const changed = () => {
      if (scope === "linked") void list(1);
    };
    window.addEventListener(linkChanged, changed);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(linkChanged, changed);
    };
  }, [repo, scope, sort, JSON.stringify(labels), search, lookup]);
  async function choose(next: string, filters?: string[]) {
    try {
      setSaving(true);
      const exists = repos.find((item) => item.repo === next);
      if (!exists) {
        firstPage.current = { repo: next, page: await api<PullPage<PullRow>>(query("list", { repo: next, scope: "open" })) };
        setRepos((old) => [{ repo: next, labels: [] }, ...old]);
      } else {
        await api("/api/pr/repos", { method: "PATCH", body: JSON.stringify({ repo: next, labels: filters }) });
        if (filters) setRepos((old) => old.map((row) => (row.repo === next ? { ...row, labels: filters } : row)));
      }
      if (!filters) {
        setSelection(undefined);
        setScope("open");
        setSort("newest");
      }
      setLookup(undefined);
      setSearch("");
      setRepo(next);
      setDialog(undefined);
      setInput("");
      setError("");
    } catch (e) {
      if (filters) throw e;
      setError(messageOf(e));
    } finally {
      setSaving(false);
    }
  }
  async function find(ref: PullRef) {
    const row = await api<PullRow>(query("lookup", ref));
    setRepos((old) => (old.some((r) => r.repo === row.repo) ? old : [...old, { repo: row.repo, labels: [] }]));
    request.current?.abort();
    setRepo(row.repo);
    setSearch("");
    setSelection(undefined);
    setLookup(row);
    setItems([row]);
    setMore(false);
    setChecked(0);
    setError("");
    setDialog(undefined);
  }
  function open(ref: PullRef) {
    setDialog(undefined);
    hideTitle();
    setSelection(refOf(ref));
  }
  async function star(item: PullRow) {
    const starred = !item.starred;
    try {
      await api("/api/pr/star", { method: "PATCH", body: JSON.stringify({ ...refOf(item), starred }) });
      setItems((old) =>
        old
          .map((r) => (r.repo === item.repo && r.number === item.number ? { ...r, starred } : r))
          .filter((r) => lookup || scope !== "starred" || r.starred)
      );
    } catch (e) {
      setError(messageOf(e));
    }
  }
  return (
    <section className="pr-workspace" aria-label="Pull requests">
      <header className="pr-toolbar">
        <h2>Pull requests</h2>
        {repo && (
          <select aria-label="PR repository" value={repo} disabled={saving} onChange={(e) => void choose(e.target.value)}>
            {repos.map((item) => (
              <option key={item.repo}>{item.repo}</option>
            ))}
          </select>
        )}
        <button
          className="secondary"
          onClick={() => {
            setError("");
            setDialog("repo");
          }}
        >
          + Repo
        </button>
        <span className="pr-spacer" />
        <PullZoom />
        <button title="Find an existing PR by number or URL" onClick={() => setDialog("open")}>Find PR</button>
        <button
          className="secondary"
          title="Refresh list"
          aria-label="Refresh pull requests"
          disabled={!repo || busy || !!lookup}
          onClick={() => void list(1, true)}
        >
          ↻
        </button>
      </header>
      <div className="pr-body" data-selected={!!selection}>
        <div className="pr-index">
          {lookup ? (
            <button
              className="secondary"
              onClick={() => {
                setLookup(undefined);
                setSelection(undefined);
              }}
            >
              ‹ Back to repository
            </button>
          ) : (
            repo && (
              <>
                <input
                  type="search"
                  aria-label="Search cached PRs"
                  placeholder="Search cached titles or numbers…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <div className="pr-filters">
                  <select
                    value={scope}
                    aria-label="PR state"
                    onChange={(e) => {
                      setScope(e.target.value);
                      setSearch("");
                    }}
                  >
                    {scopes.map((s) => (
                      <option key={s} value={s.toLowerCase()}>
                        {s}
                      </option>
                    ))}
                  </select>
                  {!local && (
                    <select aria-label="PR sort" value={sort} onChange={(e) => setSort(e.target.value)}>
                      <option value="newest">Newest</option>
                      <option value="oldest">Oldest</option>
                      <option value="updated">Updated</option>
                      <option value="comments">Most commented</option>
                    </select>
                  )}
                  {!local && (
                    <button
                      className="secondary"
                      title={labels.join(", ") || "Filter by label"}
                      aria-pressed={labels.length > 0}
                      onClick={() => setDialog("labels")}
                    >
                      {labels.length ? labels.join(" + ") : "Labels"} ▾
                    </button>
                  )}
                </div>
                <small>
                  {busy ? "Loading…" : items.length + " PRs"} ·{" "}
                  {local ? "Local cache" : checked ? "Checked " + new Date(checked).toLocaleString() : "Public · Read only"}
                </small>
              </>
            )
          )}
          {error && !dialog && <p role="alert">{error}</p>}
          {ready && !repo && (
            <div className="pr-empty">
              <strong>Start with a public repository</strong>
              <p>Add a repository or use Find PR to look up a PR by URL. No sign-in needed.</p>
              <button onClick={() => setDialog("repo")}>Add repository</button>
            </div>
          )}
          <div
            className="pr-list"
            onScroll={hideTitle}
            key={repo + scope + sort + JSON.stringify(labels) + search + (lookup?.number ?? "")}
          >
            {items.map((item) => (
              <div key={item.number} data-current={selection?.repo === repo && selection.number === item.number}>
                <button aria-label={"Star #" + item.number} aria-pressed={!!item.starred} onClick={() => star(item)}>
                  {item.starred ? "★" : "☆"}
                </button>
                <button
                  onClick={() => open(item)}
                  onPointerEnter={(e) => {
                    if (e.pointerType === "mouse") showTitle(e.currentTarget);
                  }}
                  onPointerLeave={hideTitle}
                  onBlur={hideTitle}
                  onFocus={(e) => {
                    if (e.currentTarget.matches(":focus-visible")) showTitle(e.currentTarget);
                  }}
                >
                  <code>#{item.number}</code>
                  <span>{item.title}</span>
                  {item.changed && <i title="Updated since your last visit">●</i>}
                </button>
              </div>
            ))}
            {more && (
              <button className="secondary" disabled={busy} onClick={() => list(page + 1)}>
                Load more · 100
              </button>
            )}
            {!items.length && repo && !busy && !error && <p className="empty">No matching pull requests.</p>}
          </div>
        </div>
        {selection && <Divider />}
        {selection && (
          <Detail
            key={selection.repo + "#" + selection.number}
            target={selection}
            api={api}
            close={() => setSelection(undefined)}
            actions={{ ...actions, path: repos.find((r) => r.repo === selection.repo)?.folder }}
            onRead={({ overview: p }) => {
              setItems((rows) =>
                rows.map((r) => (r.repo === p.repo && r.number === p.number ? { ...r, title: p.title, changed: false } : r))
              );
              if (!repos.some((r) => r.repo === p.repo)) {
                setRepos((rows) => [...rows, { repo: p.repo, labels: [] }]);
                if (!repo) {
                  setScope("history");
                  setRepo(p.repo);
                }
              } else if (repo === p.repo && scope === "history") void list(1);
            }}
          />
        )}
      </div>
      {createPortal(
        <div className="terminal-question-tooltip pr-title-preview" ref={tooltip} role="tooltip" hidden />,
        document.body
      )}
      {dialog === "open" && <PullInput api={api} repo={repo} open={find} close={() => setDialog(undefined)} />}
      {dialog === "labels" && (
        <Labels api={api} repo={repo} labels={labels} apply={(value) => choose(repo, value)} close={() => setDialog(undefined)} />
      )}
      {dialog === "repo" && (
        <Dialog title="Add repository" close={() => setDialog(undefined)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const name = repositoryName(input);
              if (name && !saving) void choose(name);
            }}
          >
            <label>
              Public GitHub repository
              <input
                autoFocus
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="owner/repository or GitHub URL"
              />
            </label>
            <small>Save the latest 100 open PRs on this Workbench.</small>
            {error && <p role="alert">{error}</p>}
            <footer>
              <button className="secondary" type="button" onClick={() => setDialog(undefined)}>
                Cancel
              </button>
              <button disabled={!repositoryName(input) || saving}>{saving ? "Loading…" : "Add repository"}</button>
            </footer>
          </form>
        </Dialog>
      )}
    </section>
  );
}
