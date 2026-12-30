import type {
  MoveSessionBoardRequest,
  NativeCliSession,
  SessionBoardColumn,
  SessionBoardState,
  SessionCustomization,
} from "@agent-workbench/protocol";
import { SESSION_BOARD_COLUMNS, SESSION_ICONS } from "@agent-workbench/protocol";
import { ChevronDown, Ellipsis, ExternalLink, Pencil, Tag, Trash2, X } from "@madronis/icons";
import { Alert, Button, IconButton, Input } from "@madronis/react";
import { Columns2, GitPullRequestArrow, Layers, Pin, Smile } from "lucide-react";
import type React from "react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { boardLabels } from "./boardMoves";
import { CardDetailsIcon, type SessionCardSurface } from "./SessionCardDetails";

export type SessionMenuHandler = (
  session: NativeCliSession,
  event: React.MouseEvent<HTMLElement>,
  surface?: SessionCardSurface,
) => void;
export interface SessionMenuAnchor {
  x: number;
  y: number;
  alignEnd: boolean;
  trigger: HTMLElement;
  surface?: SessionCardSurface;
}

export function PaneIcon(): React.JSX.Element {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      width="18"
      height="18"
      stroke="currentColor"
      strokeWidth="1.5"
      fill="none"
    >
      <rect x="2" y="3" width="16" height="14" rx="2" />
      <path d="M10 3v14" />
    </svg>
  );
}

export function PinIcon(): React.JSX.Element {
  return <Pin aria-hidden="true" size={14} />;
}

export function SessionIcon({
  icon,
  working = false,
}: {
  icon?: string;
  working?: boolean;
}): React.JSX.Element {
  const choice = SESSION_ICONS.find((item) => item.id === icon);
  const className = `session-icon ${choice?.emoji ? "emoji" : "dot"}${working ? " is-working" : ""}`;
  const style = choice?.color ? { color: choice.color } : undefined;
  const glyph = choice?.emoji || "●";
  if (working) {
    return (
      <span
        aria-label="AI working"
        className={className}
        data-icon={icon || "default"}
        role="img"
        style={style}
        title="AI working"
      >
        {glyph}
      </span>
    );
  }
  return (
    <span aria-hidden={true} className={className} data-icon={icon || "default"} style={style}>
      {glyph}
    </span>
  );
}

export function SessionActionButton({
  session,
  onMenu,
  surface,
}: {
  session: NativeCliSession;
  onMenu: SessionMenuHandler;
  surface?: SessionCardSurface;
}): React.JSX.Element {
  return (
    <IconButton
      aria-haspopup="menu"
      aria-label={`Session actions: ${session.displayName}`}
      className="session-actions-button absolute top-1.5 right-[5px] size-7 min-h-7 border-transparent bg-transparent p-0 text-[var(--aw-secondary)]"
      data-session-action
      onClick={(event) => onMenu(session, event, surface)}
      onPointerDown={(event) => event.stopPropagation()}
      size="sm"
      title="Session actions"
      variant="ghost"
    >
      <Ellipsis aria-hidden="true" size={17} />
    </IconButton>
  );
}

export function SessionActionsMenu({
  session,
  anchor,
  newTabUrl,
  loadBoard,
  onMove,
  onSave,
  onDelete,
  onClose,
  onAddToStack,
  onLinkPull,
  onEditTags,
  detailsExpanded,
  onToggleDetails,
}: {
  session: NativeCliSession;
  anchor: SessionMenuAnchor;
  newTabUrl: string;
  loadBoard: (backendId: string, signal: AbortSignal) => Promise<SessionBoardState>;
  onMove: (move: MoveSessionBoardRequest) => Promise<void>;
  onSave: (session: NativeCliSession, patch: SessionCustomization) => Promise<void>;
  onDelete: (session: NativeCliSession) => Promise<void>;
  onClose: () => void;
  onAddToStack?: (session: NativeCliSession) => void;
  onLinkPull?: (session: NativeCliSession) => void;
  onEditTags?: (session: NativeCliSession) => void;
  detailsExpanded?: boolean;
  onToggleDetails?: () => void;
}): React.JSX.Element {
  const renameInputId = useId();
  const [mode, setMode] = useState<"menu" | "rename" | "icon" | "delete">("menu");
  const [name, setName] = useState(session.displayName);
  const [icon, setIcon] = useState(session.customization?.icon ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [showBoard, setShowBoard] = useState(false);
  const [column, setColumn] = useState<SessionBoardColumn>();
  const menuRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const busyRef = useRef(false);
  const [position, setPosition] = useState({ left: anchor.x, top: anchor.y });
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  const close = useCallback(
    (restoreFocus = true): void => {
      if (busyRef.current) return;
      closeRef.current();
      if (restoreFocus && anchor.trigger.isConnected) {
        (anchor.trigger.matches("button")
          ? anchor.trigger
          : anchor.trigger.querySelector<HTMLElement>("button")
        )?.focus();
      }
    },
    [anchor.trigger],
  );

  useLayoutEffect(() => {
    void showBoard;
    void error;
    if (mode !== "menu" || !menuRef.current) return;
    const { width, height } = menuRef.current.getBoundingClientRect();
    setPosition({
      left: Math.max(
        8,
        Math.min(anchor.x - (anchor.alignEnd ? width : 0), window.innerWidth - width - 8),
      ),
      top: Math.max(8, Math.min(anchor.y, window.innerHeight - height - 8)),
    });
  }, [mode, anchor, showBoard, error]);

  useLayoutEffect(() => {
    void anchor;
    if (mode === "menu") {
      menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    }
  }, [mode, anchor]);

  useEffect(() => {
    if (!showBoard || mode !== "menu") return;
    const controller = new AbortController();
    void loadBoard(session.backendId, controller.signal)
      .then((board) => {
        if (!controller.signal.aborted) {
          setColumn(SESSION_BOARD_COLUMNS.find((id) => board[id].includes(session.id)) ?? "todo");
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setError("Could not load Board. Collapse and reopen to retry.");
        }
      });
    return () => controller.abort();
  }, [showBoard, mode, session.backendId, session.id, loadBoard]);

  useLayoutEffect(() => {
    if (mode !== "menu" || (!showBoard && !error)) return;
    const selector = error ? '[role="alert"]' : ".session-board-choices";
    menuRef.current?.querySelector(selector)?.scrollIntoView({ block: "nearest" });
  }, [showBoard, error, mode]);

  useEffect(() => {
    if (mode === "rename") {
      renameInputRef.current?.focus();
    } else if (mode === "icon") {
      dialogRef.current
        ?.querySelector<HTMLButtonElement>('.session-icon-choices button[aria-pressed="true"]')
        ?.focus();
    } else if (mode === "delete") {
      cancelButtonRef.current?.focus();
    }
  }, [mode]);

  useEffect(() => {
    if (mode !== "menu") return;
    const outside = (event: Event) => {
      if (!menuRef.current?.contains(event.target as Node)) close(false);
    };
    const resize = () => close(false);
    document.addEventListener("pointerdown", outside);
    window.addEventListener("scroll", outside, true);
    window.addEventListener("resize", resize);
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", resize);
    };
  }, [mode, close]);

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
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function save(patch: SessionCustomization): Promise<void> {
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
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function dialogKeys(event: React.KeyboardEvent): void {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
    if (event.key !== "Tab") return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const controls = [
      ...dialog.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), [tabindex="0"]',
      ),
    ];
    const first = controls[0];
    const last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }

  const menuItemClass =
    "h-auto min-h-9 w-full justify-start gap-2.5 rounded-[var(--radius-sm)] border-0 bg-transparent px-2.5 py-2 text-left text-[13px] font-medium hover:bg-[var(--aw-list-hover)]";

  return createPortal(
    mode === "menu" ? (
      <div
        aria-label="Session actions"
        className="session-actions-menu"
        data-surface={anchor.surface}
        onContextMenu={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          const menu = menuRef.current;
          if (!menu) return;
          const across =
            (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
            document.activeElement?.getAttribute("role") === "menuitemradio";
          const items = [
            ...menu.querySelectorAll<HTMLElement>(
              across ? '[role="menuitemradio"]' : '[role^="menuitem"]:not(:disabled)',
            ),
          ];
          const index = items.indexOf(document.activeElement as HTMLElement);
          if (across || ["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
            event.preventDefault();
            const next =
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? items.length - 1
                  : (index +
                      (event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1) +
                      items.length) %
                    items.length;
            items[next]?.focus();
          } else if (event.key === "Escape") {
            event.preventDefault();
            close();
          } else if (event.key === "Tab") {
            close(false);
          }
        }}
        ref={menuRef}
        role="menu"
        style={position}
      >
        <a
          href={newTabUrl}
          onClick={() => close()}
          rel="noopener noreferrer"
          role="menuitem"
          target="_blank"
        >
          <ExternalLink aria-hidden="true" size={16} />
          Open in new tab
        </a>
        <Button
          className={menuItemClass}
          disabled={busy}
          onClick={() => void save({ pinned: !session.customization?.pinned })}
          role="menuitem"
          size="sm"
          title={
            session.customization?.pinned
              ? "Unpin this session"
              : "Pin to the top of Sessions and its Board column"
          }
          variant="ghost"
        >
          <PinIcon />
          {session.customization?.pinned ? "Unpin" : "Pin"}
        </Button>
        {anchor.surface === "sidebar" ? (
          <>
            <Button
              aria-expanded={showBoard}
              className={menuItemClass}
              disabled={busy}
              onClick={() => {
                setError(undefined);
                setColumn(undefined);
                setShowBoard(!showBoard);
              }}
              role="menuitem"
              size="sm"
              type="button"
              variant="ghost"
            >
              <Columns2 aria-hidden="true" size={16} />
              Move on Board
              <ChevronDown aria-hidden="true" className="session-board-caret" size={14} />
            </Button>
            {showBoard ? (
              <fieldset
                aria-busy={busy || (!column && !error)}
                aria-label="Board column"
                className="session-board-choices"
              >
                {SESSION_BOARD_COLUMNS.map((id) => (
                  <Button
                    aria-checked={column === id}
                    className="secondary"
                    disabled={busy || !column}
                    key={id}
                    onClick={() => {
                      if (column !== id) {
                        void apply(() =>
                          onMove({
                            backendId: session.backendId,
                            sessionId: session.id,
                            column: id,
                          }),
                        );
                      }
                    }}
                    role="menuitemradio"
                    size="sm"
                    type="button"
                    variant="secondary"
                  >
                    {boardLabels[id]}
                  </Button>
                ))}
              </fieldset>
            ) : null}
            {showBoard && error ? (
              <p className="session-action-error" role="alert">
                {error}
              </p>
            ) : null}
          </>
        ) : null}
        <Button
          className={menuItemClass}
          disabled={busy}
          onClick={() => setMode("rename")}
          role="menuitem"
          size="sm"
          variant="ghost"
        >
          <Pencil aria-hidden="true" size={16} />
          Rename
        </Button>
        <Button
          className={menuItemClass}
          disabled={busy}
          onClick={() => setMode("icon")}
          role="menuitem"
          size="sm"
          variant="ghost"
        >
          <Smile aria-hidden="true" size={16} />
          Edit Icon
        </Button>
        {onLinkPull && session.backendId !== "brainstorm-mix" ? (
          <Button
            className={menuItemClass}
            disabled={busy}
            onClick={() => onLinkPull(session)}
            role="menuitem"
            size="sm"
            variant="ghost"
          >
            <GitPullRequestArrow aria-hidden="true" size={16} />
            Link PR…
          </Button>
        ) : null}
        {onAddToStack ? (
          <Button
            className={menuItemClass}
            disabled={busy}
            onClick={() => onAddToStack(session)}
            role="menuitem"
            size="sm"
            variant="ghost"
          >
            <Layers aria-hidden="true" size={16} />
            Add to Stack…
          </Button>
        ) : null}
        {onEditTags ? (
          <Button
            className={menuItemClass}
            disabled={busy}
            onClick={() => onEditTags(session)}
            role="menuitem"
            size="sm"
            variant="ghost"
          >
            <Tag aria-hidden="true" size={16} />
            Edit tags…
          </Button>
        ) : null}
        {onToggleDetails ? (
          <Button
            className={menuItemClass}
            disabled={busy}
            onClick={() => {
              onToggleDetails();
              close();
            }}
            role="menuitem"
            size="sm"
            variant="ghost"
          >
            <CardDetailsIcon expanded={Boolean(detailsExpanded)} />
            {detailsExpanded ? "Collapse card" : "Expand card"}
          </Button>
        ) : null}
        {["codex", "claude", "opencode", "hermes"].includes(session.backendId) ? (
          <Button
            className={`session-delete-action ${menuItemClass} mt-1 rounded-t-none border-t border-[var(--aw-divider)] text-[var(--aw-danger)]`}
            disabled={busy}
            onClick={() => {
              setError(undefined);
              setMode("delete");
            }}
            role="menuitem"
            size="sm"
            variant="ghost"
          >
            <Trash2 aria-hidden="true" size={16} />
            Delete
          </Button>
        ) : null}
        {!showBoard && error ? (
          <Alert
            className="session-action-error px-3 py-2 text-xs"
            description={error}
            tone="danger"
          />
        ) : null}
      </div>
    ) : (
      // biome-ignore lint/a11y/noStaticElementInteractions: Modal backdrop dismisses on outside mouse click; keyboard users dismiss via Escape or the Close button.
      <div className="modal-backdrop session-action-backdrop" onMouseDown={() => close()}>
        <div
          aria-labelledby="session-action-title"
          aria-modal="true"
          className="modal session-action-dialog"
          onKeyDown={dialogKeys}
          onMouseDown={(event) => event.stopPropagation()}
          ref={dialogRef}
          role="dialog"
        >
          <header>
            <h2 id="session-action-title">
              {mode === "delete"
                ? `Delete ${session.backendId === "hermes" ? "Mad Hermes" : session.backendId === "opencode" ? "OpenCode" : session.backendId === "claude" ? "Claude" : "Codex"} session?`
                : mode === "rename"
                  ? "Rename session"
                  : "Edit session icon"}
            </h2>
            <IconButton
              aria-label="Close"
              className="secondary compact-button size-[30px] min-h-[30px] p-0"
              disabled={busy}
              onClick={() => close()}
              size="sm"
              variant="secondary"
            >
              <X aria-hidden="true" size={14} />
            </IconButton>
          </header>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (mode === "delete") void deleteSession();
              else void save(mode === "rename" ? { name } : { icon });
            }}
          >
            <div className="modal-body">
              {mode === "delete" ? (
                <div className="session-delete-details">
                  <strong>{session.displayName}</strong>
                  <code>{session.id}</code>
                  {session.profile ? <small>Profile: {session.profile}</small> : null}
                  {session.originalDisplayName &&
                  session.originalDisplayName !== session.displayName ? (
                    <small>Original: {session.originalDisplayName}</small>
                  ) : null}
                  <p>
                    This permanently deletes the original{" "}
                    {session.backendId === "hermes"
                      ? "Mad Hermes"
                      : session.backendId === "opencode"
                        ? "OpenCode"
                        : session.backendId === "claude"
                          ? "Claude"
                          : "Codex"}{" "}
                    conversation and its recorded subagent history. This cannot be undone.
                  </p>
                </div>
              ) : mode === "rename" ? (
                <>
                  <label className="field" htmlFor={renameInputId}>
                    <span>Name in Workbench</span>
                    <Input
                      className="min-h-0 border-0 p-0"
                      disabled={busy}
                      id={renameInputId}
                      maxLength={200}
                      onChange={(event) => setName(event.target.value)}
                      onFocus={(event) => event.target.select()}
                      ref={renameInputRef}
                      size="sm"
                      value={name}
                    />
                  </label>
                  <p className="session-original-name">
                    Original: {session.originalDisplayName ?? session.displayName}
                  </p>
                  <small>Leave blank to use the original name.</small>
                </>
              ) : (
                <fieldset
                  aria-label="Session icon"
                  className="session-icon-choices m-0 border-0 p-0"
                >
                  {[{ id: "", label: "Default", color: "", emoji: "" }, ...SESSION_ICONS].map(
                    (choice) => (
                      <Button
                        aria-label={choice.label}
                        aria-pressed={icon === choice.id}
                        className="secondary h-[42px] p-0"
                        disabled={busy}
                        key={choice.id}
                        onClick={() => setIcon(choice.id)}
                        size="sm"
                        title={choice.label}
                        variant="secondary"
                      >
                        <SessionIcon icon={choice.id} />
                      </Button>
                    ),
                  )}
                </fieldset>
              )}
              {error ? (
                <Alert
                  className="session-action-error px-3 py-2 text-xs"
                  description={error}
                  tone="danger"
                />
              ) : null}
            </div>
            <footer>
              {mode !== "delete" ? (
                <Button
                  className="secondary session-reset-button"
                  disabled={busy}
                  onClick={() => void save(mode === "rename" ? { name: "" } : { icon: "" })}
                  size="sm"
                  variant="secondary"
                >
                  {mode === "rename" ? "Use original name" : "Default icon"}
                </Button>
              ) : null}
              <Button
                className="secondary"
                disabled={busy}
                onClick={() => close()}
                ref={cancelButtonRef}
                size="sm"
                variant="secondary"
              >
                Cancel
              </Button>
              <Button
                className={mode === "delete" ? "danger" : undefined}
                disabled={busy}
                size="sm"
                type="submit"
                variant={mode === "delete" ? "danger" : "primary"}
              >
                {mode === "delete"
                  ? busy
                    ? "Deleting…"
                    : "Delete permanently"
                  : busy
                    ? "Saving…"
                    : "Save"}
              </Button>
            </footer>
          </form>
        </div>
      </div>
    ),
    document.body,
  );
}
