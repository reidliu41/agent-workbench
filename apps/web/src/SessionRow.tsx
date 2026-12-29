import type { NativeCliSession, SessionCustomization } from "@agent-workbench/protocol";
import type React from "react";
import { useCallback, useState } from "react";
import { PinIcon, SessionActionButton, type SessionMenuHandler } from "./SessionActions";
import { SessionActivityIcon } from "./SessionActivity";
import type { usePaneDrag } from "./SessionPane";
import { SessionTimestamp } from "./SessionTimestamp";

// A second press (including a drag) cancels the pending open before it can start a CLI.
function waitForSingleClick(row: HTMLElement, open: () => void) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => {
    controller.abort();
    if (row.isConnected && !row.closest("[hidden]")) open();
  }, 240);
  const cancel = () => {
    clearTimeout(timer);
    controller.abort();
  };
  const options = { capture: true, signal: controller.signal };
  window.addEventListener("pointerdown", cancel, options);
  window.addEventListener("keydown", cancel, options);
  window.addEventListener("popstate", cancel, options);
}

export function SessionRow({
  session,
  selected,
  expanded,
  opening,
  drag,
  onOpen,
  onMenu,
  onSave,
  children,
}: {
  session: NativeCliSession;
  selected: boolean;
  expanded: boolean;
  opening: boolean;
  drag?: ReturnType<typeof usePaneDrag>;
  onOpen: (session: NativeCliSession) => void;
  onMenu: SessionMenuHandler;
  onSave: (session: NativeCliSession, patch: SessionCustomization) => Promise<void>;
  children: React.ReactNode;
}) {
  const [editor, setEditor] = useState<{ saving?: boolean; error?: string }>();
  const Content = editor ? "div" : "button";
  // Focus the rename field programmatically when it mounts instead of using
  // the autofocus attribute, which moves focus without assistive context.
  const focusRename = useCallback((input: HTMLInputElement | null) => {
    input?.focus();
  }, []);
  function click(event: React.MouseEvent<HTMLElement>) {
    if (editor) return;
    const pointer = (event.nativeEvent as PointerEvent).pointerType;
    if (
      !event.detail ||
      (pointer && pointer !== "mouse") ||
      !(event.target as Element).closest(".session-row-title")
    ) {
      onOpen(session);
    } else if (event.detail === 1) {
      waitForSingleClick(event.currentTarget, () => onOpen(session));
    } else if (event.detail === 2) {
      setEditor({});
    }
  }
  async function finish(input: HTMLInputElement) {
    if (editor?.saving) return;
    const name = input.value.trim();
    if (!name || input.value === input.defaultValue || name === session.displayName) {
      setEditor(undefined);
      return;
    }
    setEditor({ saving: true });
    try {
      await onSave(session, { name });
      setEditor(undefined);
    } catch (error) {
      setEditor({ error: error instanceof Error ? error.message : String(error) });
    }
  }

  return (
    <article
      aria-current={selected ? "page" : undefined}
      className={`task-button native-session-row ${selected ? "selected" : ""} ${expanded ? "" : "is-collapsed"}`}
      data-session-id={session.id}
      draggable={!!drag && !editor}
      onDragStart={editor ? undefined : (event) => drag?.start(event, session)}
      onDragEnd={drag?.end}
      onClick={click}
      onKeyDown={(event) => {
        // Keyboard equivalent of the double-click rename gesture.
        if (!editor && event.key === "F2") {
          event.preventDefault();
          setEditor({});
        }
      }}
      onContextMenu={(event) => {
        if (!editor) onMenu(session, event, "sidebar");
      }}
    >
      <Content
        aria-current={selected ? "page" : undefined}
        className="native-session-row-open"
        type={editor ? undefined : "button"}
        title={
          editor
            ? undefined
            : `${session.displayName}\n${session.cwd}\n${session.id}\nDouble-click the title to rename${drag && !selected ? "\nDrag to the workspace to open side by side" : ""}`
        }
      >
        <span className="session-row-title">
          <SessionActivityIcon session={session} />
          {editor ? (
            <input
              aria-label="Rename session"
              autoComplete="off"
              maxLength={200}
              defaultValue={session.displayName}
              readOnly={editor.saving}
              ref={focusRename}
              onFocus={(event) => event.currentTarget.select()}
              onBlur={(event) => void finish(event.currentTarget)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229 || editor.saving) return;
                if (event.key === "Escape")
                  event.currentTarget.value = event.currentTarget.defaultValue;
                if (event.key === "Escape" || event.key === "Enter") {
                  event.preventDefault();
                  event.currentTarget.blur();
                }
              }}
            />
          ) : (
            <strong>{opening ? "Opening…" : session.displayName}</strong>
          )}
          {session.customization?.pinned && (
            <span aria-label="Pinned" className="session-pinned" role="img">
              <PinIcon />
            </span>
          )}
        </span>
        <small>{session.cwd}</small>
        {children}
        <span className="session-row-meta">
          <SessionTimestamp value={session.lastUpdated} />
          <code>{session.id.slice(0, 8)}</code>
        </span>
      </Content>
      {editor?.error && (
        <div className="session-action-error" role="alert">
          {editor.error}
        </div>
      )}
      <SessionActionButton onMenu={onMenu} session={session} surface="sidebar" />
    </article>
  );
}
