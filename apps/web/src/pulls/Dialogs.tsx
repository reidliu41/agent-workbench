import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  parsePull,
  pinnedFirst,
  pullUrl,
  type NativeCliSession,
  type PullLink,
  type PullOverview,
  type PullRepository,
  type PullRef,
  type PullStart,
  type SavedPrompt,
} from "@agent-workbench/protocol";
import { agents } from "../AgentSelector";
import { ChoiceSelect } from "../ChoiceSelect";
import { type Api, linkPull, messageOf, query, refOf } from "./api";
import "./pulls.css";

const choices = agents.filter((a) => a.id !== "brainstorm-mix");
export function Dialog({ title, close, children, anchor }: {
  title: string; close: () => void; children: React.ReactNode; anchor?: DOMRect;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    if (!anchor) return () => dialog.close();
    const place = () => {
      if (window.innerWidth < 540) {
        dialog.style.cssText = "";
        return;
      }
      const left = Math.min(anchor.left, window.innerWidth - dialog.offsetWidth - 12);
      const bottomLimit = window.innerHeight - dialog.offsetHeight - 12;
      const above = anchor.top - dialog.offsetHeight - 5;
      const top = anchor.bottom + 5 <= bottomLimit ? anchor.bottom + 5 : above >= 12 ? above : bottomLimit;
      dialog.style.margin = "0";
      dialog.style.left = Math.max(12, left) + "px";
      dialog.style.top = Math.max(12, top) + "px";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(dialog);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      dialog.close();
    };
  }, [anchor]);
  return createPortal(
    <dialog
      className={anchor ? "pr-dialog pr-tag-dialog" : "pr-dialog"}
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div>
        <header>
          <strong>{title}</strong>
          <button type="button" className="secondary" aria-label="Close" onClick={close}>
            ×
          </button>
        </header>
        {children}
      </div>
    </dialog>,
    document.body
  );
}

export function PullInput({
  repo,
  session,
  api,
  close,
  open,
}: {
  repo?: string;
  session?: NativeCliSession;
  api: Api;
  close: () => void;
  open?: (ref: PullRef) => Promise<void>;
}) {
  const [target, setTarget] = useState(repo);
  const [repos, setRepos] = useState<PullRepository[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!session) return;
    api<PullRepository[]>("/api/pr/repos")
      .then((rows) => {
        setRepos(rows);
        setTarget(rows.find((item) => item.folder === session.cwd)?.repo ?? rows[0]?.repo);
      })
      .catch((e) => setError(messageOf(e)));
  }, [session, api]);
  const ref = parsePull(text, target);
  return (
    <Dialog title={session ? "Link PR" : "Find PR"} close={close}>
      {session && <p>{session.displayName}</p>}
      {repos.length > 0 && (
        <label>
          Repository
          <ChoiceSelect label="Repository" value={target ?? ""} onChange={setTarget}
            choices={repos.map(r => ({ id: r.repo, name: r.repo }))} />
        </label>
      )}
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!ref || busy) return;

          setBusy(true);
          try {
            if (open) return await open(ref);
            if (!session) return;
            await linkPull(api, { ...ref, sessionId: session.id, backendId: session.backendId });
            close();
          } catch (e) {
            setError(messageOf(e));
            setBusy(false);
          }
        }}
      >
        <label>
          PR number or URL
          <input
            autoFocus
            placeholder={target ? "#123 or GitHub PR URL" : "owner/repo#123 or GitHub PR URL"}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <small>
          {ref ? ref.repo + " #" + ref.number : target ? "Numbers use " + target + "." : "Include a repository for the first PR."}
        </small>
        {error && <p role="alert">{error}</p>}
        <footer>
          <button className="secondary" type="button" onClick={close}>
            Cancel
          </button>
          <button disabled={!ref || busy}>{busy ? "Loading…" : session ? "Link PR" : "Find PR"}</button>
        </footer>
      </form>
    </Dialog>
  );
}

export function Labels({
  repo,
  labels,
  apply,
  close,
  api,
}: {
  repo: string;
  labels: string[];
  apply: (labels: string[]) => Promise<void>;
  close: () => void;
  api: Api;
}) {
  const [selected, set] = useState(labels);
  const [names, setNames] = useState(labels);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function load(page: number, live?: number) {
    setBusy(true);
    setError("");
    try {
      const data = await api<{ items: string[]; more: boolean }>(query("labels", { repo, page, live }));
      setNames((old) => [...new Set([...(page === 1 ? selected : old), ...data.items])]);
      setPage(data.more ? page + 1 : 0);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void load(1);
  }, []);
  const matches = [...new Set([...selected, ...names])].filter((name) =>
    name.toLowerCase().includes(search.trim().toLowerCase())
  );
  if (search.trim() && !matches.includes(search.trim())) matches.unshift(search.trim());
  return (
    <Dialog title="Filter by label" close={close}>
      <input
        type="search"
        placeholder="Find or type an exact label…"
        aria-label="Search labels"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      <small>Match all selected labels on GitHub.</small>
      <div className="pr-choices">
        {matches.map((name) => (
          <label key={name}>
            <input
              type="checkbox"
              checked={selected.includes(name)}
              onChange={(e) => set(e.target.checked ? [...selected, name] : selected.filter((l) => l !== name))}
            />
            {name}
          </label>
        ))}
        {!!page && (
          <button className="secondary" disabled={busy} onClick={() => load(page)}>
            {busy ? "Loading…" : "More labels"}
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button className="secondary" disabled={busy} onClick={() => load(1, 1)}>
          Refresh labels
        </button>
        <button className="secondary" onClick={() => set([])}>
          Clear
        </button>
        <button onClick={() => apply(selected).catch((e) => setError(messageOf(e)))}>Apply</button>
      </footer>
    </Dialog>
  );
}

export function SessionPicker({
  pull,
  links,
  sessions,
  loading,
  close,
  api,
}: {
  pull: PullRef;
  links: PullLink[];
  sessions: NativeCliSession[];
  loading: boolean;
  close: () => void;
  api: Api;
}) {
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const items = sessions.filter(
    (s) =>
      !links.some((l) => l.backendId === s.backendId && l.sessionId === s.id) &&
      [s.displayName, s.id, s.cwd, s.backendName].join(" ").toLowerCase().includes(search.trim().toLowerCase())
  );
  return (
    <Dialog title="Link existing session" close={close}>
      <small>
        {pull.repo} #{pull.number}
      </small>
      <input
        placeholder="Search sessions…"
        aria-label="Find session to link"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {error && <p role="alert">{error}</p>}
      <div className="pr-choices pr-session-choices">
        {items.map((s) => (
          <button
            className="secondary pr-session-choice"
            title={`${s.displayName}\n${s.cwd}\n${s.id}`}
            disabled={busy}
            key={s.backendId + s.id}
            onClick={async () => {
              setBusy(true);
              try {
                await linkPull(api, { ...refOf(pull), backendId: s.backendId, sessionId: s.id });
                close();
              } catch (e) {
                setError(messageOf(e));
                setBusy(false);
              }
            }}
          >
            <strong>{s.displayName}</strong>
            <small>
              {s.backendName} ·
              <span>{s.cwd}</span>
              <code>{s.id.slice(0, 8)}</code>
            </small>
          </button>
        ))}
        {!items.length && <small>{loading ? "Loading sessions…" : "No matching unlinked sessions."}</small>}
      </div>
    </Dialog>
  );
}

export function StartDialog({
  pull,
  initialAgent,
  path,
  api,
  close,
  start,
}: {
  pull: PullOverview;
  initialAgent: string;
  path?: string;
  api: Api;
  close: () => void;
  start: (draft: PullStart) => void;
}) {
  const [agent, setAgent] = useState(choices.some((a) => a.id === initialAgent) ? initialAgent : "codex");
  const [prompts, setPrompts] = useState<SavedPrompt[]>([]);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState("");
  const [content, setContent] = useState("");
  useEffect(() => {
    api<SavedPrompt[]>("/api/prompts")
      .then((rows) => setPrompts(pinnedFirst(rows)))
      .catch((e) => setError(messageOf(e)));
  }, [api]);
  return (
    <Dialog title="New PR session" close={close}>
      <small>{pullUrl(pull)}</small>
      <label>
        Agent
        <ChoiceSelect label="Agent" value={agent} choices={choices} onChange={setAgent} />
      </label>
      <label>
        Prompt
        <ChoiceSelect
          label="Prompt"
          value={selected}
          choices={[
            { id: "", name: "No prompt · Link only" },
            { id: "custom", name: "Write a prompt…" },
            ...prompts.map(p => ({ id: p.id, name: p.title })),
          ]}
          onChange={value => {
            setSelected(value);
            const prompt = prompts.find((p) => p.id === value);
            setContent(value ? "PR: " + pullUrl(pull) + "\nHead: " + pull.sha + "\n\n" + (prompt?.content ?? "") : "");
          }}
        />
      </label>
      {selected && (
        <>
          <textarea aria-label="PR prompt" rows={6} value={content} onChange={(e) => setContent(e.target.value)} />
          <small>Sent once to the new agent after you confirm creation. Your template stays unchanged.</small>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <footer>
        <button className="secondary" onClick={close}>
          Cancel
        </button>
        <button
          disabled={!!selected && !content.trim()}
          onClick={() => {
            close();
            start({ ...refOf(pull), agent, path, prompt: content || undefined });
          }}
        >
          Choose folder →
        </button>
      </footer>
    </Dialog>
  );
}
