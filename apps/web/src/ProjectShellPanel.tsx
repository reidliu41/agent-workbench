import {
  type ShellChange,
  type ShellLayout,
  type ShellPane,
  type ShellResult,
  shellLeaves,
  type Task,
} from "@agent-workbench/protocol";
import { Alert, Badge, Button } from "@madronis/react";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { apiFetch } from "./auth";
import { ShellDivider } from "./ShellDivider";
import { lastShell, rememberShell } from "./shellFocus";
import { arrange, minimum, shellGap, shellMinimum } from "./shellGeometry";
import { TerminalClipboardNotice } from "./TerminalClipboardNotice";
import { useTerminalLinkPreview } from "./TerminalLinkPopover";
import { TerminalZoomControls, useTerminalZoom } from "./TerminalZoomControls";
import { useTerminalSession } from "./useTerminalSession";
import "./shellPanes.css";

const shellZoomKey = "agent-workbench.shell-zoom";
const single: ShellLayout = { version: 0, tabs: [{ id: "main", name: "Shell" }] };
const tabHeight = 38;
const noop = () => {};
type PanelProps = {
  task?: Task;
  token: string;
  enabled?: boolean;
  reveal?: { id: string };
  maxWidth?: number;
  onExpand?: (width: number) => void;
  onClose?: () => void;
};

export function ProjectShellPanel({ task, token, ...panel }: PanelProps) {
  if (!task) return <p className="empty">Select a session to open a shell.</p>;
  return <ShellWorkspace task={task} token={token} {...panel} />;
}

function ShellWorkspace({
  task,
  token,
  enabled = false,
  reveal,
  maxWidth = 640,
  onExpand = noop,
  onClose = noop,
}: PanelProps & { task: Task }) {
  const root = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [layout, setLayout] = useState<ShellLayout>();
  const [active, setActive] = useState(() => lastShell(task.id));
  const tabFocus = useRef(new Map<string, string>());
  const [maximized, setMaximized] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [closing, setClosing] = useState<{ pane: ShellPane; confirm: ShellResult["confirm"] }>();
  const lastReveal = useRef(reveal);
  const alive = useRef(true);
  const endpoint = `/api/sessions/${encodeURIComponent(task.id)}/shell/layout`;
  const current = enabled ? layout : single;

  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = element;
      if (width && height)
        setSize((old) => (old.width === width && old.height === height ? old : { width, height }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const apply = useCallback(
    (next: ShellLayout) => {
      for (const id of tabFocus.current.keys()) {
        if (!next.tabs.some((tab) => tab.id === id)) tabFocus.current.delete(id);
      }
      if (!next.tabs.length) {
        rememberShell(task.id);
        onClose();
        return;
      }
      setLayout((old) => (old && old.version >= next.version ? old : next));
    },
    [onClose, task.id],
  );
  useEffect(() => {
    alive.current = true;
    const controller = new AbortController();
    if (enabled) {
      void apiFetch(endpoint, { signal: controller.signal, cache: "no-store" }, token)
        .then(async (response) => {
          if (!response.ok)
            throw new Error("Could not open the Shell layout. Reopen Shell to retry.");
          const next: ShellLayout = await response.json();
          if (!controller.signal.aborted) apply(next);
        })
        .catch((e) => {
          if (!controller.signal.aborted) setError(String(e.message));
        });
    }
    return () => {
      alive.current = false;
      controller.abort();
    };
  }, [enabled, endpoint, token, apply]);

  const activate = useCallback(
    (id: string) => {
      setActive(id);
      rememberShell(task.id, id);
    },
    [task.id],
  );
  useEffect(() => {
    if (reveal && reveal !== lastReveal.current) {
      lastReveal.current = reveal;
      setMaximized(undefined);
      activate(reveal.id);
    }
  }, [reveal, activate]);

  const panes = current?.tabs.flatMap(shellLeaves) ?? [];
  const selected = panes.find((pane) => pane.id === active) ?? panes[0];
  const selectedId = selected?.id;
  const tab = current?.tabs.find((node) =>
    shellLeaves(node).some((pane) => pane.id === selectedId),
  );
  const min = tab && minimum(tab);
  const grouped = !!current && current.tabs.length > 1;
  const compact =
    !!min && (size.width < min.width || size.height < min.height + (grouped ? tabHeight : 0));
  const tabs = (compact ? panes : current?.tabs) ?? [];
  const strip = tabs.length > 1;
  const solo = maximized === selectedId && !!tab && "axis" in tab;
  const shown = compact || solo ? selected : tab;
  const focusedSplitId = tab && "axis" in tab ? tab.id : undefined;

  useEffect(() => {
    if (selectedId && enabled) {
      rememberShell(task.id, selectedId);
      if (focusedSplitId) tabFocus.current.set(focusedSplitId, selectedId);
    }
  }, [selectedId, focusedSplitId, enabled, task.id]);
  useEffect(() => {
    if (!selectedId || !strip) return;
    root.current
      ?.querySelector('.shell-tabs [aria-pressed="true"]')
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [selectedId, strip]);

  async function change(operation: ShellChange) {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const response = await apiFetch(
        endpoint,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(operation),
        },
        token,
      );
      const result: ShellResult & { message?: string } = await response.json();
      if (!alive.current) return;
      if (!response.ok) throw new Error(result.message || "Could not update Shell.");
      if (result.confirm) {
        const pane = result.layout.tabs.flatMap(shellLeaves).find((p) => p.id === operation.id);
        if (pane) setClosing({ pane, confirm: result.confirm });
        return;
      }
      setClosing(undefined);
      apply(result.layout);
      if (result.created) {
        setMaximized(undefined);
        activate(result.created);
      }
    } catch (e) {
      if (alive.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  const { panels, dividers } = shown
    ? arrange(shown, { width: size.width, height: size.height - (strip ? tabHeight : 0) })
    : { panels: [], dividers: [] };
  return (
    <div ref={root} className="shell-workspace" data-multiple={panels.length > 1}>
      {strip && (
        <nav className="shell-tabs" aria-label="Shell tabs">
          {tabs.map((node) => {
            const group = shellLeaves(node);
            const focused = group.find((p) => p.id === selected?.id);
            const target =
              focused ?? group.find((p) => p.id === tabFocus.current.get(node.id)) ?? group[0];
            if (!target) return null;
            return (
              <button
                type="button"
                className="secondary"
                key={node.id}
                title={group.map((p) => p.name).join(" · ")}
                aria-pressed={!!focused}
                onClick={() => {
                  setMaximized(undefined);
                  activate(target.id);
                }}
              >
                <span>{target.name}</span>
                {group.length > 1 && <small>+{group.length - 1}</small>}
              </button>
            );
          })}
        </nav>
      )}
      {error && !closing && (
        <div role="alert" className="shell-layout-error">
          {error}
          <button type="button" className="secondary" onClick={() => setError(undefined)}>
            ×
          </button>
        </div>
      )}
      <div className="shell-canvas">
        {panels.map(({ pane, box }) => {
          const minimumPair = shellMinimum.width * 2 + shellGap;
          const grow =
            box.width < minimumPair
              ? Math.max(0, Math.min(maxWidth - size.width - 2, 690 - box.width))
              : 0;
          return (
            <div
              className="shell-pane"
              key={pane.id}
              style={box}
              data-pane={pane.id}
              data-active={selected?.id === pane.id}
              onPointerDownCapture={() => activate(pane.id)}
              onFocusCapture={() => activate(pane.id)}
            >
              <ProjectShellSession
                task={task}
                token={token}
                pane={pane}
                enabled={enabled}
                onLayout={apply}
                busy={busy}
                change={change}
                maximized={solo}
                maximize={
                  !compact && tab && "axis" in tab
                    ? () => {
                        activate(pane.id);
                        setMaximized(solo ? undefined : pane.id);
                      }
                    : undefined
                }
                down={
                  !solo &&
                  !compact &&
                  box.height >= shellMinimum.height * 2 + shellGap &&
                  box.width >= shellMinimum.width
                }
                right={
                  !solo &&
                  !(compact && tab && "axis" in tab) &&
                  box.height >= shellMinimum.height &&
                  box.width + grow >= minimumPair
                    ? () => {
                        if (grow) onExpand(size.width + grow + 2);
                        void change({ action: "right", id: pane.id });
                      }
                    : undefined
                }
              />
            </div>
          );
        })}
        {dividers.map((item) => (
          <ShellDivider
            key={item.split.id}
            item={item}
            resize={(ratio) => void change({ action: "resize", id: item.split.id, ratio })}
          />
        ))}
      </div>
      {closing && (
        <CloseShell
          name={closing.pane.name}
          busy={busy}
          error={error}
          cancel={() => {
            setClosing(undefined);
            setError(undefined);
          }}
          accept={() =>
            void change({ action: "close", id: closing.pane.id, confirm: closing.confirm })
          }
        />
      )}
    </div>
  );
}

function CloseShell({
  name,
  busy,
  cancel,
  accept,
  error,
}: {
  name: string;
  busy: boolean;
  cancel: () => void;
  accept: () => void;
  error?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    ref.current?.showModal();
  }, []);
  return createPortal(
    <dialog
      ref={ref}
      className="modal library-delete-dialog"
      role="alertdialog"
      aria-label="Close Shell"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) cancel();
      }}
    >
      <header>
        <h2>Close Shell?</h2>
        <p>{name}</p>
      </header>
      <div className="modal-body">
        This terminal may have a running command or unfinished input. Closing ends this Shell for
        all viewers. Collapse the Shell panel to keep it running.
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <footer>
        <Button
          className="secondary compact-button"
          disabled={busy}
          onClick={cancel}
          size="sm"
          variant="secondary"
        >
          Cancel
        </Button>
        <Button
          className="danger compact-button"
          disabled={busy}
          onClick={accept}
          size="sm"
          variant="danger"
        >
          Close terminal
        </Button>
      </footer>
    </dialog>,
    document.body,
  );
}

const icons = {
  tab: "M12 5v14M5 12h14",
  down: "M3 4h18v16H3z M3 12h18 M10 16h4",
  right: "M3 4h18v16H3z M12 4v16 M16.5 10v4",
  maximize: "M4 10V4h6 M14 4h6v6 M20 14v6h-6 M10 20H4v-6",
  restore: "M10 4v6H4 M20 10h-6V4 M14 20v-6h6 M4 14h6v6",
  close: "M6 6l12 12M18 6 6 18",
};
function Tool({
  label,
  icon,
  run,
  disabled,
  hint,
}: {
  label: string;
  icon: keyof typeof icons;
  run?: () => void;
  disabled: boolean;
  hint?: string;
}) {
  return (
    <button
      className="secondary shell-action"
      aria-label={label}
      title={run ? label : hint}
      type="button"
      disabled={disabled || !run}
      onClick={run}
    >
      <svg
        aria-hidden="true"
        width="16"
        height="16"
        viewBox="0 0 24 24"
        stroke="currentColor"
        fill="none"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d={icons[icon]} />
      </svg>
    </button>
  );
}

function terminalStatusTone(status: string): "ok" | "warning" | "danger" | "neutral" {
  if (status === "running" || status === "connected") return "ok";
  if (status === "connecting" || status === "reconnecting") return "warning";
  if (status === "error" || status === "exited" || status === "detached") return "danger";
  return "neutral";
}

function ProjectShellSession({
  task,
  token,
  pane,
  enabled,
  onLayout,
  busy,
  change,
  down,
  right,
  maximize,
  maximized,
}: {
  task: Task;
  token: string;
  pane: ShellPane;
  enabled: boolean;
  onLayout: (layout: ShellLayout) => void;
  busy: boolean;
  change: (operation: ShellChange) => void;
  down: boolean;
  right?: () => void;
  maximize?: () => void;
  maximized: boolean;
}): React.JSX.Element {
  const [editing, setEditing] = useState(false);
  const renameInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (editing) renameInputRef.current?.focus();
  }, [editing]);
  const [zoom, setZoom] = useTerminalZoom(shellZoomKey, 100);
  const zoomControls = <TerminalZoomControls zoom={zoom} setZoom={setZoom} target="Shell" />;
  const { linkHandler, linkPreview } = useTerminalLinkPreview(task.id);
  const { containerRef, connectionRef, status, cwd, error, isAtBottom, clipboardState } =
    useTerminalSession({
      task,
      token,
      channel: "shell",
      paneId: enabled ? pane.id : undefined,
      onLayout,
      fontSize: (13 * zoom) / 100,
      linkHandler,
    });
  return (
    <div className="native-project-shell">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: double-click shortcut duplicates explicit maximize button */}
      <div
        className="native-project-shell-heading"
        onDoubleClick={(e) => {
          if (!(e.target as HTMLElement).closest("input, button")) maximize?.();
        }}
      >
        <div className="shell-titlebar">
          <h3>
            {editing ? (
              <input
                ref={renameInputRef}
                aria-label="Shell name"
                maxLength={48}
                defaultValue={pane.name}
                onFocus={(e) => e.currentTarget.select()}
                onBlur={(e) => {
                  setEditing(false);
                  const name = e.currentTarget.value.trim();
                  if (name && name !== pane.name) change({ action: "rename", id: pane.id, name });
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Escape") {
                    e.currentTarget.value = pane.name;
                    setEditing(false);
                  }
                  if (e.key === "Enter") e.currentTarget.blur();
                }}
              />
            ) : (
              <button
                type="button"
                className="shell-name"
                title={enabled ? "Double-click to rename" : undefined}
                onClick={() => {
                  connectionRef.current?.focus();
                }}
                onDoubleClick={() => enabled && setEditing(true)}
                onKeyDown={(e) => {
                  if (enabled && (e.key === "Enter" || e.key === "F2")) setEditing(true);
                }}
              >
                {pane.name}
              </button>
            )}
          </h3>
          {enabled && !editing && (
            <>
              <Tool
                label="New Shell tab"
                icon="tab"
                disabled={busy}
                run={() => change({ action: "tab", id: pane.id })}
              />
              {!maximized && (
                <>
                  <Tool
                    label="Split down"
                    icon="down"
                    disabled={busy}
                    run={down ? () => change({ action: "down", id: pane.id }) : undefined}
                    hint="Make this Shell taller to split down"
                  />
                  <Tool
                    label="Split right"
                    icon="right"
                    disabled={busy}
                    run={right}
                    hint="Make this Shell wider to split right"
                  />
                </>
              )}
              {maximize && (
                <Tool
                  label={maximized ? "Restore Shell" : "Maximize Shell"}
                  icon={maximized ? "restore" : "maximize"}
                  disabled={busy}
                  run={maximize}
                />
              )}
              <Tool
                label="Close terminal"
                icon="close"
                disabled={busy}
                run={() => change({ action: "close", id: pane.id })}
              />
            </>
          )}
        </div>
        <small title={cwd}>{cwd}</small>
        {zoomControls}
        <div className="native-shell-controls">
          <Badge
            className={`terminal-status ${status} px-2 py-[3px] text-[11px] font-semibold`}
            tone={terminalStatusTone(status)}
          >
            {status}
          </Badge>
          <Button
            className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
            onClick={() => connectionRef.current?.reconnect()}
            size="sm"
            variant="secondary"
          >
            {status === "exited" ? "Start" : "Reconnect"}
          </Button>
          <Button
            className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
            onClick={() => connectionRef.current?.clear()}
            size="sm"
            variant="secondary"
          >
            Clear
          </Button>
          <Button
            className="danger compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
            disabled={status !== "running"}
            onClick={() => connectionRef.current?.stop()}
            size="sm"
            variant="danger"
          >
            Stop
          </Button>
        </div>
      </div>
      {error ? (
        <Alert className="mx-3 my-2 py-2.5 text-[13px]" description={error} tone="danger" />
      ) : null}
      <section
        aria-label={
          pane.id === "main"
            ? "Project shell terminal"
            : `Project shell terminal: ${pane.name} (${pane.id})`
        }
        className="native-project-shell-terminal"
      >
        <div className="native-terminal-surface" ref={containerRef} />
        {linkPreview}
        <TerminalClipboardNotice
          state={clipboardState}
          onCopy={() => connectionRef.current?.copyClipboard()}
          onDismiss={() => connectionRef.current?.dismissClipboard()}
        />
        {!isAtBottom ? (
          <Button
            aria-label="Back to bottom"
            className="native-terminal-scroll-bottom h-auto px-2.5 py-[5px] text-xs"
            onClick={() => connectionRef.current?.scrollToBottom()}
            size="sm"
            variant="secondary"
          >
            ↓ Back to bottom <kbd>Esc</kbd>
          </Button>
        ) : null}
      </section>
    </div>
  );
}

export default ProjectShellPanel;
