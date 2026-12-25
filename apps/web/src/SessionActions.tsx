import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { VoiceMenuItem } from "./VoiceApproval";
import { SESSION_BOARD_COLUMNS, SESSION_ICONS } from "@agent-workbench/protocol";
import type { MoveSessionBoardRequest, NativeCliSession, SessionBoardColumn, SessionBoardState, SessionCustomization } from "@agent-workbench/protocol";
import { boardLabels } from "./boardMoves";
import { useLaunchFields, type LoadLaunchOptions } from "./SessionLaunchFields";
import { CardDetailsIcon, type SessionCardSurface } from "./SessionCardDetails";

export type SessionMenuHandler = (session: NativeCliSession, event: React.MouseEvent<HTMLElement>, surface?: SessionCardSurface) => void;
export interface SessionMenuAnchor {
  x: number;
  y: number;
  alignEnd: boolean;
  trigger: HTMLElement;
  surface?: SessionCardSurface;
}

export function PaneIcon(): React.JSX.Element {
  return <svg aria-hidden="true" viewBox="0 0 20 20" width="18" height="18" stroke="currentColor" strokeWidth="1.5" fill="none">
    <rect x="2" y="3" width="16" height="14" rx="2" /><path d="M10 3v14" />
  </svg>;
}

export function PinIcon(): React.JSX.Element {
  return <svg aria-hidden="true" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.6" viewBox="0 0 24 24"><path d="m16 3 5 5-4 1-3 5v4l-3-3-4 1-2-2 5-3 1-4Z" /><path d="m8 16-5 5" /></svg>;
}

export function SessionIcon({ icon, working = false }: { icon?: string; working?: boolean }): React.JSX.Element {
  const choice = SESSION_ICONS.find((item) => item.id === icon);
  return <span aria-hidden={working ? undefined : true} aria-label={working ? "AI working" : undefined} role={working ? "img" : undefined} title={working ? "AI working" : undefined}
    className={`session-icon ${choice?.emoji ? "emoji" : "dot"}${working ? " is-working" : ""}`} data-icon={icon || "default"}
    style={choice?.color ? { color: choice.color } : undefined}>{choice?.emoji || "●"}</span>;
}

export function SessionActionButton({ session, onMenu, surface }: { session: NativeCliSession; onMenu: SessionMenuHandler; surface?: SessionCardSurface }): React.JSX.Element {
  return <button aria-haspopup="menu" aria-label={`Session actions: ${session.displayName}`} className="session-actions-button" data-session-action
    onClick={(event) => onMenu(session, event, surface)} onPointerDown={(event) => event.stopPropagation()} title="Session actions" type="button">
    <svg aria-hidden="true" fill="currentColor" viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="19" cy="12" r="1.7" /></svg>
  </button>;
}

export function SessionActionsMenu({ loadLaunchOptions, session, anchor, newTabUrl, onSplit, loadBoard, onMove, onSave, onDelete, onClose, onAddToStack, onLinkPull, onEditTags, detailsExpanded, onToggleDetails }: {
  loadLaunchOptions: LoadLaunchOptions;
  session: NativeCliSession;
  anchor: SessionMenuAnchor;
  newTabUrl: string;
  onSplit?: () => void;
  loadBoard: (backendId: string, signal: AbortSignal) => Promise<SessionBoardState>;
  onMove: (move: MoveSessionBoardRequest) => Promise<void>;
  onSave: (session: NativeCliSession, patch: SessionCustomization & { saveDefault?: boolean }) => Promise<void>;
  onDelete: (session: NativeCliSession) => Promise<void>;
  onClose: () => void;
  onAddToStack?: (session: NativeCliSession) => void;
  onLinkPull?: (session: NativeCliSession) => void;
  onEditTags?: (session: NativeCliSession) => void;
  detailsExpanded?: boolean;
  onToggleDetails?: () => void;
}): React.JSX.Element {
  const [mode, setMode] = useState<"menu" | "rename" | "icon" | "delete" | "launch">("menu");
  const [name, setName] = useState(session.displayName);
  const [icon, setIcon] = useState(session.customization?.icon ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [showBoard, setShowBoard] = useState(false);
  const [column, setColumn] = useState<SessionBoardColumn>();
  const launchLabel = session.backendId === "claude" ? "Connection" : "Connection & model";
  const launch = useLaunchFields(loadLaunchOptions, mode === "launch" ? session.backendId : undefined, busy, session.id);
  const menuRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(false);
  const [position, setPosition] = useState({ left: anchor.x, top: anchor.y });
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  function close(restoreFocus = true): void {
    if (busyRef.current) return;
    closeRef.current();
    if (restoreFocus && anchor.trigger.isConnected) {
      (anchor.trigger.matches("button") ? anchor.trigger : anchor.trigger.querySelector<HTMLElement>("button"))?.focus();
    }
  }

  useLayoutEffect(() => {
    if (mode !== "menu" || !menuRef.current) return;
    const { width, height } = menuRef.current.getBoundingClientRect();
    setPosition({
      left: Math.max(8, Math.min(anchor.x - (anchor.alignEnd ? width : 0), window.innerWidth - width - 8)),
      top: Math.max(8, Math.min(anchor.y, window.innerHeight - height - 8)),
    });
  }, [mode, anchor, showBoard, error]);

  useLayoutEffect(() => {
    if (mode === "menu") menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [mode, anchor]);

  useEffect(() => {
    if (!showBoard || mode !== "menu") return;
    const controller = new AbortController();
    void loadBoard(session.backendId, controller.signal).then(board => {
      if (!controller.signal.aborted) setColumn(SESSION_BOARD_COLUMNS.find(id => board[id].includes(session.id)) ?? "todo");
    }).catch(() => {
      if (!controller.signal.aborted) setError("Could not load Board. Collapse and reopen to retry.");
    });
    return () => controller.abort();
  }, [showBoard, mode, session.backendId, session.id, loadBoard]);

  useLayoutEffect(() => {
    if (mode !== "menu" || (!showBoard && !error)) return;
    const selector = error ? '[role="alert"]' : '.session-board-choices';
    menuRef.current?.querySelector(selector)?.scrollIntoView({ block: "nearest" });
  }, [showBoard, error, mode]);

  useEffect(() => {
    if (mode !== "menu") return;
    const outside = (event: Event) => { if (!menuRef.current?.contains(event.target as Node)) close(false); };
    const resize = () => close(false);
    document.addEventListener("pointerdown", outside);
    window.addEventListener("scroll", outside, true);
    window.addEventListener("resize", resize);
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", resize);
    };
  }, [mode, anchor]);

  async function apply(action: () => Promise<void>): Promise<void> {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await action();
      busyRef.current = false;
      close();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally { busyRef.current = false; setBusy(false); }
  }

  function save(patch: SessionCustomization & { saveDefault?: boolean }) {
    return apply(() => onSave(session, patch));
  }

  async function deleteSession(): Promise<void> {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await onDelete(session);
      busyRef.current = false;
      close(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally { busyRef.current = false; setBusy(false); }
  }

  function dialogKeys(event: React.KeyboardEvent): void {
    if (event.key === "Escape") { event.preventDefault(); close(); }
    if (event.key !== "Tab") return;
    const controls = [...dialogRef.current!.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex="0"]')];
    const first = controls[0], last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }

  return createPortal(mode === "menu" ? (
    <div aria-label="Session actions" className="session-actions-menu" data-surface={anchor.surface} onContextMenu={(event) => event.preventDefault()} ref={menuRef} role="menu" style={position}
      onKeyDown={(event) => {
        const across = (event.key === "ArrowLeft" || event.key === "ArrowRight") && document.activeElement?.getAttribute("role") === "menuitemradio";
        const items = [...menuRef.current!.querySelectorAll<HTMLElement>(across ? '[role="menuitemradio"]' : '[role^="menuitem"]:not(:disabled)')];
        const index = items.indexOf(document.activeElement as HTMLElement);
        if (across || ["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
          event.preventDefault();
          const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (index + (event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1) + items.length) % items.length;
          items[next]?.focus();
        } else if (event.key === "Escape") { event.preventDefault(); close(); }
        else if (event.key === "Tab") close(false);
      }}>
      <a href={newTabUrl} onClick={() => close()} rel="noopener" role="menuitem" target="_blank"><svg aria-hidden="true" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.6" viewBox="0 0 24 24"><path d="M14 3h7v7m0-7L10 14M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5" /></svg>Open in new tab</a>
      {onSplit && <button disabled={busy} role="menuitem" type="button" onClick={() => { close(false); onSplit(); }}>
        <PaneIcon />Open to the right
      </button>}
      <button disabled={busy} onClick={() => void save({ pinned: !session.customization?.pinned })} role="menuitem"
        title={session.customization?.pinned ? "Unpin this session" : "Pin to the top of Sessions and its Board column"} type="button"><PinIcon />{session.customization?.pinned ? "Unpin" : "Pin"}</button>
      {anchor.surface === "sidebar" && <>
        <button type="button" role="menuitem" disabled={busy} aria-expanded={showBoard} onClick={() => {
          setError(undefined); setColumn(undefined); setShowBoard(!showBoard);
        }}>
          <svg aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16M15 4v16M3 9h18" /></svg>
          Move on Board
          <svg className="session-board-caret" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" viewBox="0 0 16 16"><path d="m4 6 4 4 4-4" /></svg>
        </button>
        {showBoard && <div className="network-buttons session-board-choices" role="group" aria-label="Board column" aria-busy={busy || (!column && !error)}>
          {SESSION_BOARD_COLUMNS.map(id => <button key={id} type="button" className="secondary" role="menuitemradio"
            aria-checked={column === id} disabled={busy || !column} onClick={() => {
              if (column !== id) void apply(() => onMove({ backendId: session.backendId, sessionId: session.id, column: id }));
            }}>{boardLabels[id]}</button>)}
        </div>}
        {showBoard && error && <p className="session-action-error" role="alert">{error}</p>}
      </>}
      <VoiceMenuItem session={session} close={close} />
      <button disabled={busy} onClick={() => setMode("rename")} role="menuitem" type="button"><svg aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" viewBox="0 0 24 24"><path d="m15 4 5 5M4 20l1-6L16 3l5 5-11 11Z" /></svg>Rename</button>
      <button disabled={busy} onClick={() => setMode("icon")} role="menuitem" type="button"><svg aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M8 14s1 3 4 3 4-3 4-3M8 8v3m8-3v3" /></svg>Edit Icon</button>
      {["codex", "claude", "opencode"].includes(session.backendId) && <button disabled={busy} onClick={() => setMode("launch")} role="menuitem" type="button">
        <svg aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" viewBox="0 0 24 24"><path d="M3 7h4m5 0h9M3 17h9m5 0h4"/><circle cx="9.5" cy="7" r="2.5"/><circle cx="14.5" cy="17" r="2.5"/></svg>{launchLabel}
      </button>}
      {onLinkPull && session.backendId !== "brainstorm-mix" && <button disabled={busy} onClick={() => onLinkPull(session)} role="menuitem" type="button">
        <svg aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" viewBox="0 0 24 24"><circle cx="6" cy="5" r="2.5"/><circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M6 8v8m12 0V9q0-4-4-4h-3m3-3-3 3 3 3"/></svg>Link PR…</button>}
      {onAddToStack ? <button disabled={busy} onClick={() => onAddToStack(session)} role="menuitem" type="button"><svg aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" viewBox="0 0 24 24"><path d="m12 3 9 5-9 5-9-5Z" /><path d="m3 12 9 5 9-5M3 16l9 5 9-5" /></svg>Add to Stack…</button> : null}
      {onEditTags ? <button disabled={busy} onClick={() => onEditTags(session)} role="menuitem" type="button"><svg aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" viewBox="0 0 24 24"><path d="M3 3h8l10 10-8 8L3 11Z" /><circle cx="7" cy="7" r="1" /></svg>Edit tags…</button> : null}
      {onToggleDetails ? <button disabled={busy} onClick={() => { onToggleDetails(); close(); }} role="menuitem" type="button"><CardDetailsIcon expanded={Boolean(detailsExpanded)} />{detailsExpanded ? "Collapse card" : "Expand card"}</button> : null}
      {["codex", "claude", "opencode", "brainstorm-mix"].includes(session.backendId) ? <button className="session-delete-action" disabled={busy} onClick={() => { setError(undefined); setMode("delete"); }} role="menuitem" type="button"><svg aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" viewBox="0 0 24 24"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7" /></svg>Delete</button> : null}
      {!showBoard && error ? <p className="session-action-error" role="alert">{error}</p> : null}
    </div>
  ) : (
    <div className="modal-backdrop session-action-backdrop" onMouseDown={() => close()}>
      <div aria-labelledby="session-action-title" aria-modal="true" className="modal session-action-dialog" onKeyDown={dialogKeys} onMouseDown={(event) => event.stopPropagation()} ref={dialogRef} role="dialog">
        <header><h2 id="session-action-title">{mode === "launch" ? launchLabel : mode === "delete" ? session.backendId === "brainstorm-mix" ? "Delete Mix?" : `Delete ${session.backendId === "opencode" ? "OpenCode" : session.backendId === "claude" ? "Claude" : "Codex"} session?` : mode === "rename" ? "Rename session" : "Edit session icon"}</h2><button aria-label="Close" className="secondary compact-button" disabled={busy} onClick={() => close()} type="button">×</button></header>
        <form onSubmit={(event) => {
          event.preventDefault();
          if (mode === "launch") {
            if (!launch.blocked && launch.patch) void save(launch.patch);
          } else if (mode === "delete") void deleteSession();
          else void save(mode === "rename" ? { name } : { icon });
        }}>
          <div className="modal-body">
            {mode === "launch" ? <>
              <strong className="session-original-name">{session.displayName}</strong>
              {launch.fields}
            </> : mode === "delete" ? <div className="session-delete-details">
              <strong>{session.displayName}</strong><code>{session.id}</code>
              {session.originalDisplayName && session.originalDisplayName !== session.displayName ? <small>Original: {session.originalDisplayName}</small> : null}
              {session.backendId === "codex" && <p>Deleting stops this session’s Agent CLI and Shell across Workbench tabs. A private CLI may stop even if deletion fails.</p>}
              {session.backendId === "brainstorm-mix" ? <p>Delete this group, its messages and tasks from Workbench? Running replies will stop. Native CLI histories and earlier transcript files are kept.</p> : <p>This permanently deletes the original {session.backendId === "opencode" ? "OpenCode" : session.backendId === "claude" ? "Claude" : "Codex"} conversation and its recorded subagent history. This cannot be undone.</p>}
            </div> : mode === "rename" ? <>
              <label className="field"><span>Name in Workbench</span><input autoFocus disabled={busy} maxLength={200} onChange={(event) => setName(event.target.value)} onFocus={(event) => event.target.select()} value={name} /></label>
              <p className="session-original-name">Original: {session.originalDisplayName ?? session.displayName}</p>
              <small>Leave blank to use the original name.</small>
            </> : <div aria-label="Session icon" className="session-icon-choices" role="group">
              {[{ id: "", label: "Default", color: "", emoji: "" }, ...SESSION_ICONS].map((choice) => <button aria-label={choice.label} aria-pressed={icon === choice.id} autoFocus={choice.id === icon} className="secondary" disabled={busy}
                key={choice.id} onClick={() => setIcon(choice.id)} title={choice.label} type="button"><SessionIcon icon={choice.id} /></button>)}
            </div>}
            {error ? <p className="session-action-error" role="alert">{error}</p> : null}
          </div>
          <footer>
            {mode !== "delete" && mode !== "launch" ? <button className="secondary session-reset-button" disabled={busy} onClick={() => void save(mode === "rename" ? { name: "" } : { icon: "" })} type="button">{mode === "rename" ? "Use original name" : "Default icon"}</button> : null}
            <button autoFocus={mode === "delete" || mode === "launch"} className="secondary" disabled={busy} onClick={() => close()} type="button">Cancel</button>
            <button className={mode === "delete" ? "danger" : undefined} disabled={busy || launch.blocked} type="submit">{mode === "delete" ? busy ? "Deleting…" : "Delete permanently" : busy ? "Saving…" : "Save"}</button>
          </footer>
        </form>
      </div>
    </div>
  ), document.body);
}
