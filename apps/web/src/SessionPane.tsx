import React, { useLayoutEffect, useRef, useState } from "react";
import type { NativeCliSession } from "@agent-workbench/protocol";
import { sessionKey } from "./useSessionPanes";
import { SessionActivityIcon } from "./SessionActivity";
import { PaneIcon, PinIcon, SessionActionButton, type SessionMenuHandler } from "./SessionActions";

const dragType = "application/x-aw-session-pane";

function focusInput(pane: HTMLElement) {
  const input = pane.querySelector<HTMLElement>(".native-session-output .xterm-helper-textarea, .mix-composer textarea");
  (input ?? pane.querySelector<HTMLElement>(".pane-title"))?.focus({ preventScroll: true });
}

export function revealOpenPane(session: NativeCliSession) {
  const pane = document.querySelector<HTMLElement>(`.is-split > .session-pane[data-agent="${CSS.escape(session.backendId)}"][data-session-id="${CSS.escape(session.id)}"]`);
  if (!pane) return;
  pane.scrollIntoView({ inline: "nearest", block: "nearest" });
  focusInput(pane);
}

export function usePaneDrag(enabled: boolean, ids: string[], open: (session: NativeCliSession) => void) {
  const source = useRef<NativeCliSession | undefined>(undefined);
  const [over, setOver] = useState<NativeCliSession>();
  const end = () => { source.current = undefined; setOver(undefined); };
  const start = (event: React.DragEvent, session: NativeCliSession) => {
    if (!enabled || (event.target as Element).closest("[data-session-action]")) { event.preventDefault(); return; }
    // The payload is just a marker. Only this tab can resolve the dragged session.
    source.current = session;
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.setData(dragType, "split");
  };
  const accepts = (event: React.DragEvent) => enabled && source.current && event.dataTransfer.types.includes(dragType);
  const target: React.HTMLAttributes<HTMLDivElement> = {
    onDragOver(event) {
      if (!accepts(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      if (over !== source.current) setOver(source.current);
    },
    onDragLeave(event) {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setOver(undefined);
    },
    onDrop(event) {
      const session = source.current;
      if (!session || !accepts(event)) return;
      event.preventDefault();
      end();
      open(session);
    },
  };
  const existing = over && ids.includes(sessionKey(over));
  const preview = enabled && over && <div className="session-drop-preview" aria-hidden="true">
    <div style={{ width: existing ? "100%" : 100 / (ids.length + 1) + "%" }}>
      <strong><PaneIcon />{existing ? "Show open session" : "Open to the right"}</strong>
      <span>{over.displayName}</span>
    </div>
  </div>;
  return { start, end, target, preview };
}

export function SessionPane({ session, active, visible, split, mixed, onFocus, onClose, onMenu, children }: {
  session: NativeCliSession;
  active: boolean;
  visible: boolean;
  split: boolean;
  mixed: boolean;
  onFocus: () => void;
  onClose: () => void;
  onMenu: SessionMenuHandler;
  children: React.ReactNode;
}) {
  const pane = useRef<HTMLDivElement>(null);
  const wasSplit = useRef(false);
  useLayoutEffect(() => {
    const leavingSplit = wasSplit.current && !split;
    wasSplit.current = split;
    if (!active || !visible || !pane.current || (!split && !leavingSplit)) return;
    if (split) pane.current.scrollIntoView({ inline: "nearest", block: "nearest" });
    // Route typing to the surviving pane on close, or away from a previous
    // terminal while the newly selected pane is still connecting.
    if (document.activeElement === document.body || document.activeElement?.closest('.session-pane[data-active="false"]')) {
      focusInput(pane.current);
    }
  }, [active, visible, split]);

  function activate(event: React.SyntheticEvent) {
    if (split && !active && !(event.target as Element).closest(".pane-close, [data-session-action]")) onFocus();
  }

  return <div ref={pane} className="session-pane" data-session-id={session.id} data-agent={session.backendId} data-active={active}
    onPointerDownCapture={activate} onFocusCapture={activate}>
    {split && <header className="session-pane-heading" onContextMenu={event => onMenu(session, event)}>
      <button type="button" className="pane-title" title={session.displayName} onClick={() => pane.current && focusInput(pane.current)}>
        <SessionActivityIcon session={session} /><strong>{session.displayName}</strong>
        {session.customization?.pinned && <span className="session-pinned" aria-label="Pinned"><PinIcon /></span>}
      </button>
      {mixed && <small className="pane-agent">{session.backendName}</small>}
      <button type="button" className="pane-close" title="Close pane · Keep session running"
        aria-label={`Close pane: ${session.displayName}`} onClick={onClose}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="m4 4 8 8m0-8-8 8" /></svg>
      </button>
      <SessionActionButton session={session} onMenu={onMenu} />
    </header>}
    {children}
  </div>;
}
