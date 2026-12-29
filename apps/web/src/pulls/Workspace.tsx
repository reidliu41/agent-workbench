import {
  type PullPage,
  type PullRef,
  type PullRepository,
  type PullReview,
  type PullRow,
  type PullTag,
  repositoryName,
} from "@agent-workbench/protocol";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChoiceSelect } from "../ChoiceSelect";
import { type Api, linkChanged, messageOf, query, refOf, retryAtReset } from "./api";
import { type Actions, Detail } from "./Detail";
import { Dialog, Labels, PullInput } from "./Dialogs";
import { Divider } from "./Divider";
import { FilterButton, PullFilters } from "./PullFilters";
import { PullClock, PullMetadata } from "./PullMetadata";
import { PullTags, TagButton, type TagTarget } from "./PullTags";
import { PullZoom } from "./PullZoom";
import "./pulls.css";

const filters = {
  state: {
    open: "Open",
    closed: "Closed",
    merged: "Merged",
    tagged: "Tagged",
    history: "History",
    linked: "Linked",
  },
  sort: { newest: "Newest", oldest: "Oldest", updated: "Updated", comments: "Most commented" },
};
const statePaths = {
  open: "M9 4.8A5.3 5.3 0 1 0 15.2 11",
  merged: "M5 15v-1c0-3 5-2.5 5-6V5m5 10v-1c0-3-5-2.5-5-6M6.8 7.6 10 4.4l3.2 3.2",
  closed: "M6 6l8 8m0-8-8 8",
};

function PullState({ state }: { state: PullRow["state"] }) {
  return (
    <svg
      className="pr-state-icon"
      data-status={state}
      role="img"
      aria-label={filters.state[state]}
      viewBox="0 0 20 20"
    >
      <rect x=".5" y=".5" width="19" height="19" rx="5" />
      <path d={statePaths[state]} />
      {state === "open" && <circle cx="13.75" cy="6.25" r="1.55" />}
    </svg>
  );
}

function savedFilter(name: keyof typeof filters) {
  try {
    const value = localStorage.getItem(`agent-workbench.pr-${name}`);
    if (name === "state" && value === "starred") return "tagged";
    if (value && Object.hasOwn(filters[name], value)) return value;
  } catch {
    /* Storage is optional. */
  }
  return name === "state" ? "open" : "newest";
}

export default function Workspace({
  api,
  closeReview,
  ...actions
}: Actions & { api: Api; closeReview: () => void }) {
  const [repos, setRepos] = useState<PullRepository[]>([]);
  const [repo, setRepo] = useState("");
  const [ready, setReady] = useState(false);
  const [scope, setScope] = useState(() => savedFilter("state"));
  const [sort, setSort] = useState(() => savedFilter("sort"));
  const [search, setSearch] = useState("");
  const [dialog, setDialog] = useState<"repo" | "open" | "labels">();
  const [input, setInput] = useState("");
  const [lookup, setLookup] = useState<PullRow>();
  const [selection, select] = useState<PullRef>();
  function setSelection(next?: PullRef) {
    if (actions.review && (next?.repo !== selection?.repo || next?.number !== selection?.number))
      closeReview();
    select(next);
  }
  const [tags, setTags] = useState<PullTag[]>([]);
  const [tagFilter, setTagFilter] = useState<number[]>([]);
  const [tagMenu, setTagMenu] = useState<TagTarget>();
  const tagById = new Map(tags.map((t) => [t.id, t]));
  const marks = (ids?: number[]) => ids?.flatMap((id) => tagById.get(id) ?? []) ?? [];

  const [page, setPage] = useState(0);
  const [items, setItems] = useState<PullRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState(0);
  const [reviewNotice, setReviewNotice] = useState("");
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const reviewRequest = useRef<AbortController | undefined>(undefined);
  const tooltip = useRef<HTMLDivElement>(null);
  function hidePreview() {
    if (tooltip.current) tooltip.current.hidden = true;
  }
  function showPreview(button: HTMLButtonElement, icon?: SVGSVGElement) {
    const label = button.querySelector(".pr-row-title"),
      tip = tooltip.current;
    if (!label || !tip || (!icon && label.scrollWidth <= label.clientWidth)) return hidePreview();
    const box = (icon ?? button).getBoundingClientRect();
    tip.style.setProperty("--pr-scale", getComputedStyle(button).getPropertyValue("--pr-scale"));
    tip.classList.toggle("is-state", !!icon);
    tip.textContent = icon?.getAttribute("aria-label") ?? label.textContent;
    tip.hidden = false;
    const beside = !icon && box.right + tip.offsetWidth + 24 <= window.innerWidth;
    tip.style.left =
      (beside ? box.right + 12 : Math.min(box.left, window.innerWidth - tip.offsetWidth - 12)) +
      "px";
    const top = beside
      ? Math.min(box.top, window.innerHeight - tip.offsetHeight - 12)
      : box.bottom + tip.offsetHeight + 16 <= window.innerHeight
        ? box.bottom + 5
        : box.top - tip.offsetHeight - 5;
    tip.style.top = `${Math.max(8, top)}px`;
  }
  const request = useRef<AbortController | undefined>(undefined);
  const firstPage = useRef<
    { repo: string; scope: string; sort: string; page: PullPage<PullRow> } | undefined
  >(undefined);
  const refreshed = useRef(false);
  const current = repos.find((r) => r.repo === repo);
  const labels = current?.labels ?? [];
  const localScope = ["history", "tagged", "linked"].includes(scope);
  const local = !!search.trim() || localScope || tagFilter.length > 0;
  function changeFilter(name: keyof typeof filters, value: string) {
    if (name === "state") {
      setScope(value);
      setSearch("");
    } else setSort(value);
    try {
      localStorage.setItem(`agent-workbench.pr-${name}`, value);
    } catch {
      /* Keep the in-memory selection. */
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    api<PullTag[]>("/api/pr/tags", { signal: controller.signal })
      .then(setTags)
      .catch((e) => {
        if (!controller.signal.aborted) setError(messageOf(e));
      });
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
      reviewRequest.current?.abort();
    };
  }, [api]);

  async function list(next: number, live = false, canRetry = true) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    if (next === 1) resetReviews();
    setError("");
    const showFailure = (error: unknown, cached = false) => {
      if (controller.signal.aborted) return;
      const at =
        canRetry && retryAtReset(error, controller.signal, () => void list(next, live, false));
      const notice = cached ? "Showing cached titles." : "GitHub search limit reached.";
      setError(at ? `${notice} Retrying at ${at}.` : messageOf(error));
    };
    try {
      if (next === 1) refreshed.current = live;
      const initial = firstPage.current;
      firstPage.current = undefined;
      const result =
        initial?.repo === repo &&
        !live &&
        !local &&
        next === 1 &&
        scope === initial.scope &&
        sort === initial.sort &&
        !labels.length
          ? initial.page
          : await api<PullPage<PullRow>>(
              query("list", {
                repo,
                scope,
                sort,
                label: labels,
                tag: tagFilter,
                page: next,
                search: search.trim(),
                live: refreshed.current ? 1 : undefined,
              }),
              { signal: controller.signal },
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
      if (result.warning) return showFailure(result.warning, true);
      if (!local) void checkReviews(result.items, refreshed.current);
      if (result.incomplete) setError("GitHub returned a partial result. Refresh to retry.");
    } catch (e) {
      showFailure(e);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: list, checkReviews and resetReviews are render-local closures over the filter states; listing them would refetch on every render, and sort/labels/tagFilter are intentional triggers for this effect.
  useEffect(() => {
    request.current?.abort();
    resetReviews();
    if (!repo || lookup) {
      setBusy(false);
      if (lookup) void checkReviews([lookup]);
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
  }, [repo, scope, sort, JSON.stringify(labels), search, lookup, tagFilter]);

  function resetReviews() {
    reviewRequest.current?.abort();
    reviewRequest.current = undefined;
    setReviewNotice("");
  }

  // Pages in one view share a cancellation signal. Loading more leaves the
  // previous page in flight, while switching the repository or filters cancels it.
  async function checkReviews(rows: PullRow[], refresh = false, canRetry = true) {
    const batch = rows.filter((r) => r.eventAt && (refresh || r.review === undefined));
    if (!batch.length) return;
    reviewRequest.current ??= new AbortController();
    const { signal } = reviewRequest.current;
    setReviewNotice("Checking reviews…");
    try {
      const result = await api<{ reviews: Record<number, PullReview | null>; incomplete: boolean }>(
        query("review-status", {
          repo,
          numbers: batch.map((r) => r.number).join(","),
          sort,
          label: lookup ? [] : labels,
        }),
        { signal },
      );
      if (signal.aborted) return;
      setItems((items) =>
        items.map((r) =>
          r.repo === repo && Object.hasOwn(result.reviews, r.number)
            ? { ...r, review: result.reviews[r.number] }
            : r,
        ),
      );
      setReviewNotice(result.incomplete ? "Some reviews unavailable" : "");
    } catch (e) {
      if (signal.aborted) return;
      const at =
        canRetry && retryAtReset(e, signal, () => void checkReviews(batch, refresh, false));
      setReviewNotice(at ? `Reviews resume at ${at}` : `Reviews unavailable. ${messageOf(e)}`);
    }
  }
  async function choose(next: string, labels?: string[]) {
    try {
      setSaving(true);
      const exists = repos.find((item) => item.repo === next);
      if (!exists) {
        // Local views cannot register a new repository. Fetch one public page to add it.
        const initial = { repo: next, scope: localScope ? "open" : scope, sort };
        firstPage.current = {
          ...initial,
          page: await api<PullPage<PullRow>>(query("list", initial)),
        };
        setRepos((old) => [{ repo: next, labels: [] }, ...old]);
      } else {
        await api("/api/pr/repos", {
          method: "PATCH",
          body: JSON.stringify({ repo: next, labels }),
        });
        if (labels)
          setRepos((old) => old.map((row) => (row.repo === next ? { ...row, labels } : row)));
      }
      if (!labels) setSelection(undefined);
      setLookup(undefined);
      setSearch("");
      setRepo(next);
      setDialog(undefined);
      setInput("");
      setError("");
    } catch (e) {
      if (labels) throw e;
      setError(messageOf(e));
    } finally {
      setSaving(false);
    }
  }
  async function find(ref: PullRef) {
    const row = await api<PullRow>(query("lookup", ref));
    setRepos((old) =>
      old.some((r) => r.repo === row.repo) ? old : [...old, { repo: row.repo, labels: [] }],
    );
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
    hidePreview();
    setSelection(refOf(ref));
  }
  function updateCatalog(next: PullTag[]) {
    setTags(next);
    const keep = new Set(next.map((t) => t.id));
    if (tagFilter.some((id) => !keep.has(id))) setTagFilter(tagFilter.filter((id) => keep.has(id)));
    setItems((rows) =>
      rows.map((r) =>
        r.tagIds?.some((id) => !keep.has(id))
          ? { ...r, tagIds: r.tagIds.filter((id) => keep.has(id)) }
          : r,
      ),
    );
  }
  function closeTags() {
    setTagMenu(undefined);
    // Keep the picker open while removing tags. Refill the filtered page only
    // when removing an item would otherwise shift the next page's offset.
    if (
      !lookup &&
      items.some(
        (r) =>
          (scope === "tagged" && !r.tagIds?.length) ||
          (tagFilter.length && !r.tagIds?.some((id) => tagFilter.includes(id))),
      )
    )
      void list(1);
  }
  return (
    <>
      <section className="pr-workspace" aria-label="Pull requests">
        <header className="pr-toolbar">
          <h2>Pull requests</h2>
          {repo && (
            <ChoiceSelect
              label="PR repository"
              value={repo}
              disabled={saving}
              onChange={(value) => void choose(value)}
              choices={repos.map((r) => ({ id: r.repo, name: r.repo }))}
            />
          )}
          <button
            type="button"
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
          <button
            type="button"
            title="Find an existing PR by number or URL"
            onClick={() => setDialog("open")}
          >
            Find PR
          </button>
          <button
            type="button"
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
                type="button"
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
                  <PullFilters
                    state={
                      <ChoiceSelect
                        label="PR state"
                        value={scope}
                        onChange={(value) => changeFilter("state", value)}
                        choices={Object.entries(filters.state).map(([id, name]) => ({ id, name }))}
                      />
                    }
                    sort={
                      !local && (
                        <ChoiceSelect
                          label="PR sort"
                          value={sort}
                          onChange={(value) => changeFilter("sort", value)}
                          choices={Object.entries(filters.sort).map(([id, name]) => ({ id, name }))}
                        />
                      )
                    }
                    labels={
                      !local && (
                        <FilterButton
                          className="secondary"
                          aria-label="Filter by GitHub label"
                          hint={labels.join(", ") || "Filter by GitHub label"}
                          aria-pressed={labels.length > 0}
                          onClick={() => setDialog("labels")}
                        >
                          {labels.length ? labels.join(" + ") : "Labels"} ▾
                        </FilterButton>
                      )
                    }
                    tags={
                      <TagButton
                        tags={marks(tagFilter)}
                        open={(anchor) => setTagMenu({ anchor })}
                      />
                    }
                  />
                </>
              )
            )}
            {repo && (
              <small className="pr-list-status" role="status">
                {busy ? "Loading…" : items.length + (items.length === 1 ? " PR" : " PRs")}
                {reviewNotice
                  ? ` · ${reviewNotice}`
                  : local && !lookup
                    ? " · Local cache"
                    : checked
                      ? ` · Checked ${new Date(checked).toLocaleString()}`
                      : null}
              </small>
            )}
            {error && !dialog && <p role="alert">{error}</p>}
            {ready && !repo && (
              <div className="pr-empty">
                <strong>Start with a public repository</strong>
                <p>Add a repository or use Find PR to look up a PR by URL. No sign-in needed.</p>
                <button type="button" onClick={() => setDialog("repo")}>
                  Add repository
                </button>
              </div>
            )}
            <div
              className="pr-list"
              onScroll={hidePreview}
              key={
                repo +
                scope +
                sort +
                JSON.stringify(labels) +
                search +
                (lookup?.number ?? "") +
                JSON.stringify(tagFilter)
              }
            >
              {!!items.length && (
                <PullClock>
                  {items.map((item) => (
                    <div
                      key={item.number}
                      data-current={selection?.repo === repo && selection.number === item.number}
                    >
                      <TagButton
                        tags={marks(item.tagIds)}
                        item={item}
                        open={(anchor) => setTagMenu({ anchor, item })}
                      />
                      <button
                        type="button"
                        onClick={() => open(item)}
                        onPointerOver={(e) => {
                          if (e.pointerType !== "mouse") return;
                          if (e.target instanceof Element && e.target.closest("small"))
                            return hidePreview();
                          showPreview(
                            e.currentTarget,
                            e.target instanceof SVGSVGElement ? e.target : undefined,
                          );
                        }}
                        onPointerLeave={hidePreview}
                        onBlur={hidePreview}
                        onFocus={(e) => {
                          if (e.currentTarget.matches(":focus-visible"))
                            showPreview(e.currentTarget);
                        }}
                      >
                        {item.state && <PullState state={item.state} />}
                        <span className="pr-row-copy">
                          <span className="pr-row-title">{item.title}</span>
                          <PullMetadata item={item} />
                        </span>
                        {item.changed && <i title="Updated since your last visit">●</i>}
                      </button>
                    </div>
                  ))}
                </PullClock>
              )}
              {more && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => list(page + 1)}
                >
                  Load more · 100
                </button>
              )}
              {!items.length && repo && !busy && !error && (
                <p className="empty">No matching pull requests.</p>
              )}
            </div>
          </div>
          {selection && <Divider />}
          {selection && (
            <Detail
              key={`${selection.repo}#${selection.number}`}
              target={selection}
              api={api}
              close={() => setSelection(undefined)}
              actions={{ ...actions, path: repos.find((r) => r.repo === selection.repo)?.folder }}
              onRead={({ overview: p }) => {
                setItems((rows) =>
                  rows.map((r) =>
                    r.repo === p.repo && r.number === p.number
                      ? {
                          ...r,
                          title: p.title,
                          state: p.state,
                          author: p.author,
                          eventAt: p.eventAt,
                          review: p.review,
                          changed: false,
                        }
                      : r,
                  ),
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
          <div
            className="terminal-question-tooltip pr-title-preview"
            ref={tooltip}
            role="tooltip"
            hidden
          />,
          document.body,
        )}
        {dialog === "open" && (
          <PullInput api={api} repo={repo} open={find} close={() => setDialog(undefined)} />
        )}
        {tagMenu && (
          <PullTags
            api={api}
            target={tagMenu}
            tags={tags}
            catalog={updateCatalog}
            close={closeTags}
            selected={
              tagMenu.item
                ? (items.find((r) => r.number === tagMenu.item?.number)?.tagIds ?? [])
                : tagFilter
            }
            change={(ids) => {
              const item = tagMenu.item;
              if (!item) return setTagFilter(ids);
              setItems((rows) =>
                rows.map((r) =>
                  r.number === item.number && r.repo === item.repo ? { ...r, tagIds: ids } : r,
                ),
              );
            }}
          />
        )}
        {dialog === "labels" && (
          <Labels
            api={api}
            repo={repo}
            labels={labels}
            apply={(value) => choose(repo, value)}
            close={() => setDialog(undefined)}
          />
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
              <small>Load up to 100 PRs with titles, authors, states and dates.</small>
              {error && <p role="alert">{error}</p>}
              <footer>
                <button className="secondary" type="button" onClick={() => setDialog(undefined)}>
                  Cancel
                </button>
                <button type="submit" disabled={!repositoryName(input) || saving}>
                  {saving ? "Loading…" : "Add repository"}
                </button>
              </footer>
            </form>
          </Dialog>
        )}
      </section>
      {actions.review && <Divider session />}
    </>
  );
}
