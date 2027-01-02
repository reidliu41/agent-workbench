import { LoginError, openSocket } from "./gatewayAuth";
import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { MixAction, MixJob, MixMember, MixMemberOptions, MixMessage, MixModelStatus, MixPage, MixSettings, MixState, MixUpdate } from "@agent-workbench/protocol";
import { MixAvatar, MixMembers } from "./MixMembers";
import { RichMessage } from "./RichMessage";
import { mobile } from "./mobile";
import { useSessionPanel, type PanelMemory } from "./useWorkspaceNavigation";

type Props = {
  panelMemory: PanelMemory;
  id: string;
  visible: boolean;
  title: string;
  token: string;
  notes: React.ReactNode;
  api: <T>(path: string, init?: RequestInit) => Promise<T>;
  onDeleted: () => void;
};
type Editor = { revision: number; settings: MixSettings; options: MixMemberOptions; focusModel?: number } | { revision: number; job: MixJob };
const jobLabels = { todo: "To do", doing: "Doing", done: "Done" };
const formatTime = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const messageText = (message: MixMessage) => message.text.slice(0, 120).replace(/\s+/g, " ").replaceAll("**", "");
const failureText = (error: unknown) => error instanceof Error ? error.message : String(error);

function memberStatus(state: MixState, id: string) {
  return state.running === id ? "Working" : state.pending.includes(id) ? "Queued" : state.failures.includes(id) ? "Failed" : "Idle";
}

function StatusDialog({ state, reported, close, edit }: {
  state: MixState; reported: Record<string, MixModelStatus>; close: () => void; edit: (index: number) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog className="mix-dialog" ref={ref} aria-label="Model status" onCancel={close}>
    <div className="mix-status-body">
      <div className="mix-between"><h2>Model status</h2><button className="secondary compact-button" aria-label="Close" onClick={close}>×</button></div>
      {state.members.map((member, index) => {
        const last = reported[member.id];
        return <section key={member.id}>
          <div className="mix-between">
            <strong>@{member.name} · {memberStatus(state, member.id)}</strong>
            {member.backend === "codex" && <button className="secondary compact-button" disabled={!!state.running || !!state.pending.length} onClick={() => edit(index)}>Change model</button>}
          </div>
          <small>{member.backend === "codex" ? "Codex CLI" : "Claude Code"} · {member.network ?? "auto"}</small>
          <dl>
            <dt>Next turn</dt><dd>{member.codexModel || "CLI default"}</dd>
            <dt>Last reported</dt><dd>{last ? last.model + (last.effort ? " · " + last.effort : "") : "Unavailable"}</dd>
          </dl>
        </section>;
      })}
      <small>Last reported uses local CLI records at the time you opened this panel. Changes apply on the next turn.</small>
    </div>
  </dialog>;
}

function ReplyProgress({ startedAt, phase, partial }: Pick<MixState, "startedAt" | "phase"> & { partial: boolean }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const elapsed = Math.max(0, Math.floor((now - (startedAt ?? now)) / 1000));
  const label = phase === "retrying" ? "CLI reconnecting…" : partial ? "Responding…" :
    phase === "starting" ? "Starting CLI…" : phase === "working" ? "Working…" : "Waiting for the CLI reply…";
  return <small>{label}{startedAt && ` · ${elapsed}s`}</small>;
}

const MessageBody = memo(function MessageBody({ message }: { message: MixMessage }) {
  return message.kind === "agent" ? <RichMessage text={message.text} /> : <div className="mix-plain">{message.text}</div>;
});

function EditorDialog({ editor, set, state, submit, busy, connected, error }: {
  editor: Editor; set: (editor?: Editor) => void; state: MixState;
  submit: (action: MixAction) => void; busy: boolean; connected: boolean; error?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [confirm, setConfirm] = useState(false);
  const focusModel = "settings" in editor ? editor.focusModel : undefined;
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    if (focusModel !== undefined) dialog.querySelectorAll(".mix-edit-row")[focusModel]?.querySelector<HTMLInputElement>(".mix-model input")?.focus();
    return () => dialog.close();
  }, [focusModel]);
  const job = "job" in editor ? editor.job : undefined;
  const revision = editor.revision;
  const save = () => {
    if ("settings" in editor) submit({ type: "settings", revision, settings: editor.settings });
    else if (confirm) submit({ type: "removeJob", revision, id: editor.job.id });
    else submit({ type: "job", revision, job: editor.job });
  };
  return <dialog className="mix-dialog" aria-labelledby="mix-editor-title" ref={ref} onCancel={event => { event.preventDefault(); if (!busy) set(); }}>
    <form onSubmit={event => { event.preventDefault(); save(); }}>
      <div className="mix-between"><h2 id="mix-editor-title">{job ? confirm ? "Remove task?" : job.id ? "Edit task" : "Assign a task" : "Manage members"}</h2>
        <button className="secondary compact-button" disabled={busy} type="button" aria-label="Close" onClick={() => set()}>×</button></div>
      {"settings" in editor ? <MixMembers value={editor.settings} options={editor.options} focusModel={editor.focusModel} change={settings => set({ ...editor, settings })} /> : confirm ? <p>{editor.job.title}</p> :
        <div className="mix-job-form">
          <label>Task<textarea autoFocus maxLength={500} required placeholder="What should this member investigate?" value={editor.job.title}
            onChange={e => set({ revision, job: { ...editor.job, title: e.target.value } })} /></label>
          <div><label>Assigned to<select value={editor.job.assignee} onChange={e => set({ revision, job: { ...editor.job, assignee: e.target.value } })}>
            {state.members.map(member => <option key={member.id} value={member.id}>@{member.name}</option>)}</select></label>
            <label>Status<select value={editor.job.status} onChange={e => set({ revision, job: { ...editor.job, status: e.target.value as MixJob["status"] } })}>
              {Object.entries(jobLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label></div>
          <small>Assigning or revising an open task asks its owner to reply in this group. Status changes alone do not send a prompt.</small>
        </div>}
      {error && <div className="error" role="alert">{error}</div>}
      <footer className="mix-buttons">{job?.id && !confirm && <button className="secondary" type="button" disabled={busy} onClick={() => setConfirm(true)}>Remove</button>}
        <button className="secondary" type="button" disabled={busy} onClick={() => confirm ? setConfirm(false) : set()}>Cancel</button>
        <button className={confirm ? "danger" : ""} disabled={busy || !connected} type="submit">{confirm ? "Remove task" : job && !job.id ? "Assign task" : "Save changes"}</button></footer>
    </form>
  </dialog>;
}

export default function MixWorkspace({ id, visible, title, api, token, notes, onDeleted, panelMemory }: Props) {
  const [state, setState] = useState<MixState>();
  const [phase, setPhase] = useState<MixState["phase"]>();
  const [messages, setMessages] = useState<MixMessage[]>([]);
  const [partial, setPartial] = useState("");
  const [connected, setConnected] = useState(false);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [panel, setPanel] = useSessionPanel(panelMemory);
  const showNotes = panel === "Notes";
  function setShowNotes(open: boolean) {
    setPanel(open ? "Notes" : undefined);
  }
  const [showTeam, setShowTeam] = useState(!mobile);
  const [editor, setEditor] = useState<Editor>();
  const [reported, setReported] = useState<Record<string, MixModelStatus>>();
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState("");
  const [reply, setReply] = useState<MixMessage>();
  const [error, setError] = useState<string>();
  const [atEnd, setAtEnd] = useState(true);
  const composer = useRef<HTMLTextAreaElement>(null);
  const timeline = useRef<HTMLDivElement>(null);
  const follow = useRef(true), composing = useRef(false), submitting = useRef(false);
  const scrollHeight = useRef(0);
  const focusDraft = useRef(false);
  const deleted = useRef(onDeleted);
  deleted.current = onDeleted;
  const path = "/api/mix/" + encodeURIComponent(id);

  useEffect(() => {
    if (!visible) { setConnected(false); return; }
    let disposed = false, retry: number | undefined, attempts = 0, socket: WebSocket | undefined;
    const controller = new AbortController();
    function disconnected(unauthorized: boolean) {
      setConnected(false);
      if (unauthorized) { setError("Mix is unavailable. Refresh the session list or check your login."); return; }
      retry = window.setTimeout(connect, Math.min(15000, 800 * 2 ** Math.min(5, attempts++)));
    }
    async function connect() {
      let ws: WebSocket;
      try { ws = await openSocket(token, "/ws/mix/" + encodeURIComponent(id), controller.signal); }
      catch (error) {
        if (!disposed) disconnected(error instanceof LoginError);
        return;
      }
      socket = ws;
      ws.onmessage = event => {
        if (disposed || ws !== socket) return;
        const update = JSON.parse(event.data) as MixUpdate;
        if (update.type === "snapshot") {
          attempts = 0; setConnected(true); setState(update.state); setPhase(update.state.phase); setPartial(update.partial);
          setMessages(update.page.messages); setMore(update.page.more);
        } else if (update.type === "partial") setPartial(update.text);
        else if (update.type === "phase") setPhase(update.phase);
        else if (update.type === "update") {
          setState(update.state);
          setPhase(update.state.phase);
          if (update.messages.length) setMessages(previous => [...previous, ...update.messages]);
          if (!update.state.running || update.messages.some(message => ["agent", "error"].includes(message.kind))) setPartial("");
        } else if (update.type === "deleted") { deleted.current(); ws.close(); }
        else setError(update.message);
      };
      ws.onclose = event => {
        if (disposed || ws !== socket) return;
        disconnected(event.code === 1008);
      };
    }
    connect();
    return () => { disposed = true; controller.abort(); window.clearTimeout(retry); socket?.close(); };
  }, [id, token, visible]);

  useLayoutEffect(() => {
    const el = timeline.current;
    if (!el || showNotes) return;
    if (scrollHeight.current) {
      el.scrollTop += el.scrollHeight - scrollHeight.current;
      scrollHeight.current = 0;
    } else if (follow.current) el.scrollTop = el.scrollHeight;
  }, [messages, partial, showNotes, state?.running]);

  useLayoutEffect(() => {
    const el = composer.current;
    if (!showNotes && focusDraft.current && el) {
      focusDraft.current = false;
      el.focus({ preventScroll: true });
      el.setSelectionRange(el.value.length, el.value.length);
    }
  }, [draft, showNotes]);

  async function earlier() {
    if (loading || !messages[0]) return;
    setLoading(true);
    try {
      const page = await api<MixPage>(path + "?before=" + messages[0].seq);
      scrollHeight.current = timeline.current?.scrollHeight ?? 0;
      setMessages(previous => [...page.messages, ...previous]); setMore(page.more);
    } catch (e) { setError(failureText(e)); }
    finally { setLoading(false); }
  }

  async function action(input: MixAction) {
    if (!connected || submitting.current) return;
    submitting.current = true;
    setBusy(true); setError(undefined);
    try {
      await api(path, { method: "POST", body: JSON.stringify(input) });
      if (input.type === "message") {
        setDraft(text => text === input.text ? "" : text); setReply(undefined);
      }
      setEditor(undefined);
    } catch (e) { setError(failureText(e)); }
    finally { submitting.current = false; setBusy(false); }
  }

  async function manage(focusModel?: number) {
    if (!state || busy) return;
    if (state.running || state.pending.length) { setError("Wait for replies or stop the discussion before changing models."); return; }
    setBusy(true); setError(undefined);
    try {
      const options = await api<MixMemberOptions>("/api/mix/member-options");
      setEditor({ revision: state.revision, options, focusModel, settings: { members: state.members, allowReplies: state.allowReplies, maxReplies: state.maxReplies } });
    } catch (e) { setError(failureText(e)); }
    finally { setBusy(false); }
  }

  async function showStatus() {
    if (busy) return;
    setBusy(true); setError(undefined);
    try { setReported(await api<Record<string, MixModelStatus>>(path + "/status")); }
    catch (e) { setError(failureText(e)); }
    finally { setBusy(false); }
  }

  const assign = useCallback((source?: MixMessage, owner?: MixMember) => {
    if (!state) return;
    setError(undefined);
    setEditor({ revision: state.revision, job: {
      id: "", assignee: (owner ?? state.members[0]!).id, status: "todo", title: source?.text.slice(0, 500) ?? "", source: source?.seq,
    } });
  }, [state]);

  // Typing and partial response frames must not rebuild the entire conversation.
  const conversation = useMemo(() => {
    if (!state) return null;
    const bySeq = new Map(messages.map(message => [message.seq, message]));
    return messages.map(message => {
      const member = state.members.find(m => m.id === message.memberId);
      const parent = message.replyTo ? bySeq.get(message.replyTo) : undefined;
      if (message.kind === "notice") return <p key={message.seq} className="mix-notice">{message.text}</p>;
      return <article key={message.seq} className={`mix-message mix-${message.kind}`}>
        <MixAvatar member={member} author={message.author} />
        <div><header><strong>{message.author}</strong>{message.kind === "task" && <span className="mix-badge">Task</span>}
          <time dateTime={message.time}>{formatTime.format(new Date(message.time))}</time>
          <div className="mix-buttons">
            <button className="secondary compact-button" onClick={() => {
              setReply(message);
              if (member) setDraft(text => text || "@" + member.name + " ");
              composer.current?.focus();
            }}>Reply</button>
            <button className="secondary compact-button" onClick={() => assign(message, member)}>+ Task</button>
          </div>
        </header>
        {parent && <div className="mix-quote">{parent.author} · {messageText(parent)}</div>}
        <MessageBody message={message} /></div>
      </article>;
    });
  }, [messages, state, assign]);

  if (!state) return <p className="empty">{error ?? "Connecting to Mix…"}</p>;
  const { members, running, paused, jobs, pending, revision } = state;
  const speaker = members.find(member => member.id === running);
  const disabled = !connected || busy;
  const working = Boolean(running || pending.length);
  const suggestions = draft.match(/(?:^|\s)@([\p{L}\p{N}_-]*)$/u);
  const targets = members.map(member => member.name).concat("all").filter(name => name.toLowerCase().startsWith(suggestions?.[1]?.toLowerCase() ?? ""));
  function choose(name: string) {
    setDraft(text => (suggestions ? text.slice(0, text.lastIndexOf("@")) : text + (text && !/\s$/.test(text) ? " " : "")) + "@" + name + " ");
    setShowNotes(false);
    focusDraft.current = true;
    composer.current?.focus({ preventScroll: true });
  }
  function send() {
    if (!draft.trim() || disabled || composing.current) return;
    const command = draft.trim().match(/^(?:@([\p{L}\p{N}_-]+)\s+)?\/(model|status)$/iu);
    if (command) {
      const index = command[1] ? members.findIndex(m => m.name.toLowerCase() === command[1]!.toLowerCase()) : members.findIndex(m => m.backend === "codex");
      if (command[1] && index < 0) { setError("Unknown @mention. Choose a member."); return; }
      setDraft(""); setReply(undefined);
      if (command[2]!.toLowerCase() === "status" || members[index]?.backend !== "codex") void showStatus();
      else void manage(index);
      return;
    }
    composer.current?.focus({ preventScroll: true });
    follow.current = true; setAtEnd(true);
    void action({ type: "message", text: draft, replyTo: reply?.seq });
  }

  return <div className="mix-room">
    <header className="mix-header">
      <div className="mix-heading"><div><span className="mix-badge">Mix</span><h2 title={title}>{title}</h2></div>
        <small title={state.cwd}>{state.cwd}</small></div>
      <div className="mix-buttons">
        <button className="secondary compact-button" aria-pressed={showNotes} onClick={() => setShowNotes(!showNotes)}>{showNotes ? "Discussion" : "Notes"}</button>
        <button className="secondary compact-button" aria-pressed={showTeam} onClick={() => setShowTeam(!showTeam)}>Members · {members.length}</button>
      </div>
    </header>
    <div className="mix-content">
      <section className="mix-chat" hidden={showNotes}>
        <div className="mix-between mix-bar">
          <span className={speaker ? "mix-live" : ""}>{!connected ? "Reconnecting…" : speaker ? speaker.name + " is responding…" : paused ? "Paused" : "Discussion only"}
            {pending.length > 0 && ` · ${pending.length} queued`}</span>
          <div className="mix-buttons">
            <button className="secondary compact-button" disabled={disabled || working || !!paused || members.length < 2 || !messages.length} title="Ask each member to respond to the latest point" onClick={() => action({ type: "talk" })}>Let them talk</button>
            <button className="secondary compact-button" disabled={disabled} onClick={() => action({ type: paused ? "continue" : "pause" })}>{paused ? "Continue" : "Pause"}</button>
            <button className="danger compact-button" disabled={disabled || !working && !paused} onClick={() => action({ type: "stop" })}>Stop</button>
          </div>
        </div>
        <div ref={timeline} className="mix-timeline" aria-label="Group messages" onScroll={event => {
          const el = event.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 45;
          setAtEnd(follow.current);
        }}>
          {more && <button className="secondary compact-button mix-earlier" onClick={earlier} disabled={loading}>{loading ? "Loading…" : "Earlier messages"}</button>}
          {!messages.length && <div className="mix-intro">
            <div>{members.map(member => <MixAvatar key={member.id} member={member} />)}</div>
            <h3>Start the discussion</h3><p>Send a topic to everyone or choose who should reply.</p>
            <div className="mix-buttons">{members.map(member => <button key={member.id} className="secondary compact-button" onClick={() => choose(member.name)}>@{member.name}</button>)}</div>
          </div>}
          {conversation}
          {speaker && <article className="mix-message mix-stream"><MixAvatar member={speaker} /><div>
            <header><strong>{speaker.name}</strong>{visible && !showNotes && <ReplyProgress key={state.startedAt} startedAt={state.startedAt} phase={phase} partial={!!partial} />}</header>
            <div className="mix-plain">{partial}</div>
          </div></article>}
        </div>
        {!atEnd && <button className="secondary compact-button mix-bottom" onClick={() => { if (timeline.current) timeline.current.scrollTop = timeline.current.scrollHeight; }}>↓ Latest</button>}
        {paused && <div className="mix-banner">{paused}</div>}
        {error && !editor && <div className="error" role="alert">{error}</div>}
        <div className="mix-composer">
          {reply && <div className="mix-between"><small className="mix-quote">{reply.author} · {messageText(reply)}</small>
            <button aria-label="Cancel reply" className="secondary compact-button" onClick={() => setReply(undefined)}>×</button></div>}
          {suggestions && targets.length > 0 && <div className="mix-suggestions mix-buttons">
            {targets.map(name => <button className="secondary compact-button" key={name} onClick={() => choose(name)}>@{name}</button>)}</div>}
          <textarea ref={composer} aria-label="Message the group" maxLength={16000} value={draft} onChange={event => setDraft(event.target.value)}
            placeholder="Message everyone or @mention a member…" onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
            onKeyDown={event => {
              if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Tab" && suggestions && targets.length) { event.preventDefault(); choose(targets[0]!); }
              if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); if (!event.repeat) send(); }
            }} />
          <footer className="mix-between"><div className="mix-buttons">
            <button className="secondary compact-button" onClick={() => { setDraft(text => text.trimEnd() + (text.trim() ? " @" : "@")); composer.current?.focus(); }}>@ Mention</button>
            <button className="secondary compact-button" onClick={() => assign()}>+ Task</button></div>
            <div className="mix-buttons"><small>Shift + Enter for a new line</small>
              <button className="compact-button" disabled={disabled || !draft.trim()} onClick={send}>{paused ? "Queue" : "Send"} ↑</button>
            </div>
          </footer>
        </div>
      </section>
      {showNotes && <section className="mix-notes">{notes}</section>}
      {showTeam && <aside className="mix-side">
        <section><div className="mix-between"><h3>Members</h3><div className="mix-buttons">
          <button className="secondary compact-button" title="Model status · /status" disabled={disabled} onClick={showStatus}>Status</button>
          <button className="secondary compact-button" disabled={disabled || working}
          title={working ? "Stop or wait for replies before editing members" : "Edit members and automatic replies"}
          onClick={() => manage()}>Manage</button></div></div>
          {members.map(member => {
            const status = memberStatus(state, member.id);
            return <button className="mix-person secondary" key={member.id} title={`Mention @${member.name}`} onClick={() => choose(member.name)}>
              <MixAvatar member={member} /><span><strong>@{member.name}</strong><small>{member.backend === "codex" ? "Codex CLI" : "Claude Code"}
                {member.network === "proxy" ? " · Proxy" : member.network === "direct" ? " · Direct" : ""}</small>
                <small>{member.codexModel || "CLI default"}</small>
                {member.role && <small>{member.role}</small>}</span><small className={`mix-status ${status}`}>{status}</small>
            </button>;
          })}
          <small>{state.allowReplies ? `Up to ${state.maxReplies} automatic replies per topic` : "Automatic replies off"}</small>
        </section>
        <section><div className="mix-between"><h3>Tasks · {jobs.length}</h3><button className="secondary compact-button" disabled={disabled} onClick={() => assign()}>+ Task</button></div>
          {!jobs.length && <p>Assign a question to a member or turn a message into a task.</p>}
          {jobs.map(job => <button className="mix-job secondary" key={job.id} onClick={() => { setError(undefined); setEditor({ revision, job }); }}>
            <strong>{job.title}</strong><span className="mix-between"><small>@{members.find(m => m.id === job.assignee)?.name}</small><small className={`mix-badge ${job.status}`}>{jobLabels[job.status]}</small></span>
          </button>)}
        </section>
      </aside>}
    </div>
    {visible && editor && <EditorDialog editor={editor} set={value => { setEditor(value); setError(undefined); }} error={error} busy={busy} connected={connected} state={state} submit={action} />}
    {visible && reported && <StatusDialog state={state} reported={reported} close={() => setReported(undefined)}
      edit={index => { setReported(undefined); void manage(index); }} />}
  </div>;
}
