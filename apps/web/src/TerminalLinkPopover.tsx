import { IconButton, Link } from "@madronis/react";
import type { ILinkHandler } from "@xterm/xterm";
import type React from "react";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { terminalWebUrl } from "./terminalLinks";

interface LinkPreview {
  url: URL;
  x: number;
  y: number;
  returnFocus?: HTMLElement;
}

export function useTerminalLinkPreview(sessionId: string): {
  linkHandler: ILinkHandler;
  linkPreview: React.ReactNode;
} {
  const [preview, setPreview] = useState<LinkPreview>();
  const previewRef = useRef<LinkPreview | undefined>(undefined);
  const lastSessionRef = useRef(sessionId);
  useEffect(() => {
    if (lastSessionRef.current === sessionId) return;
    lastSessionRef.current = sessionId;
    previewRef.current = undefined;
    setPreview(undefined);
  }, [sessionId]);
  const close = useCallback((restoreFocus = false) => {
    const current = previewRef.current;
    previewRef.current = undefined;
    setPreview(undefined);
    if (restoreFocus && current?.returnFocus?.isConnected) {
      current.returnFocus.focus({ preventScroll: true });
    }
  }, []);
  const linkHandler = useMemo<ILinkHandler>(
    () => ({
      allowNonHttpProtocols: false,
      activate(event, uri) {
        event.preventDefault();
        const url = terminalWebUrl(uri);
        if (!url) return;
        const target =
          event.target instanceof Element
            ? event.target.closest(".xterm")?.querySelector<HTMLTextAreaElement>("textarea")
            : undefined;
        const next = { url, x: event.clientX, y: event.clientY, returnFocus: target ?? undefined };
        previewRef.current = next;
        setPreview(next);
      },
    }),
    [],
  );
  return {
    linkHandler,
    linkPreview: preview ? (
      <TerminalLinkPopover
        key={`${preview.url.href}${preview.x}:${preview.y}`}
        onClose={close}
        preview={preview}
      />
    ) : null,
  };
}

function TerminalLinkPopover({
  preview,
  onClose,
}: {
  preview: LinkPreview;
  onClose: (restoreFocus?: boolean) => void;
}): React.JSX.Element {
  const panelRef = useRef<HTMLDivElement>(null);
  const linkRef = useRef<HTMLAnchorElement>(null);
  const closeTimer = useRef<number | undefined>(undefined);
  const titleId = useId();
  const [position, setPosition] = useState({ left: 12, top: 12, ready: false });

  useLayoutEffect(() => {
    function positionPanel(): void {
      const panel = panelRef.current;
      if (!panel) return;
      const bounds = panel.getBoundingClientRect();
      const below = preview.y + 12;
      const top =
        below + bounds.height <= window.innerHeight - 12 ? below : preview.y - bounds.height - 12;
      setPosition({
        left: Math.max(12, Math.min(preview.x - 20, window.innerWidth - bounds.width - 12)),
        top: Math.max(12, Math.min(top, window.innerHeight - bounds.height - 12)),
        ready: true,
      });
    }
    positionPanel();
    window.addEventListener("resize", positionPanel);
    return () => window.removeEventListener("resize", positionPanel);
  }, [preview]);

  useLayoutEffect(() => {
    if (position.ready) linkRef.current?.focus({ preventScroll: true });
  }, [position.ready]);

  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!panelRef.current?.contains(event.target as Node)) onClose();
    };
    const keys = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
    };
    const focus = (event: FocusEvent) => {
      if (!panelRef.current?.contains(event.target as Node)) onClose();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", keys, true);
    document.addEventListener("focusin", focus);
    return () => {
      if (closeTimer.current !== undefined) window.clearTimeout(closeTimer.current);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", keys, true);
      document.removeEventListener("focusin", focus);
    };
  }, [onClose]);

  return createPortal(
    <div
      aria-labelledby={titleId}
      className="terminal-link-popover"
      ref={panelRef}
      role="dialog"
      style={{
        left: position.left,
        top: position.top,
        visibility: position.ready ? "visible" : "hidden",
      }}
    >
      <header>
        <span aria-hidden="true" className="terminal-link-mark">
          <svg aria-hidden="true" fill="none" viewBox="0 0 20 20">
            <path
              d="m8 12 4-4M7.5 6l1-1a4 4 0 0 1 5.5 5.5l-1 1M12.5 14l-1 1A4 4 0 0 1 6 9.5l1-1"
              stroke="currentColor"
              strokeLinecap="round"
              strokeWidth="1.6"
            />
          </svg>
        </span>
        <strong id={titleId}>Open link</strong>
        <IconButton
          aria-label="Close link preview"
          className="secondary compact-button ml-auto size-[26px] min-h-[26px] p-0 text-xs"
          onClick={() => onClose(true)}
          size="sm"
          variant="secondary"
        >
          ×
        </IconButton>
      </header>
      <Link
        aria-label="Open link in a new tab"
        className="terminal-link-open grid items-stretch gap-2 rounded-[var(--radius-md)] text-[color:var(--aw-text)] no-underline hover:text-[color:var(--aw-text)]"
        external
        href={preview.url.href}
        onClick={() => {
          // Keep the anchor mounted until the browser has followed its native
          // target=_blank action, including keyboard activation.
          closeTimer.current = window.setTimeout(() => onClose(), 0);
        }}
        ref={linkRef}
        showExternalIndicator={false}
      >
        <span className="terminal-link-host">
          {preview.url.host}
          <svg aria-hidden="true" fill="none" viewBox="0 0 20 20">
            <path
              d="M11 4h5v5M16 4l-8 8M8 4H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-3"
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="1.5"
            />
          </svg>
        </span>
        <span className="terminal-link-address">{preview.url.href}</span>
        <span className="terminal-link-action">
          Open in new tab <span aria-hidden="true">↗</span>
        </span>
      </Link>
    </div>,
    document.body,
  );
}
