import { Badge, Button, IconButton } from "@madronis/react";
import type React from "react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { questionPreview, type TerminalQuestionEntry } from "./terminalQuestions";

export function TerminalQuestionNavigator({
  questions,
  open,
  loading,
  error,
  onToggle,
  onJump,
  actions,
  enabled = true,
}: {
  questions: TerminalQuestionEntry[];
  open: boolean;
  loading: boolean;
  error?: string;
  onToggle: (open: boolean) => void;
  onJump: (id: string) => boolean | Promise<boolean>;
  actions?: React.ReactNode;
  enabled?: boolean;
}): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<number | undefined>(undefined);
  const closeTimer = useRef<number | undefined>(undefined);
  const openedOnHover = useRef(false);
  const tooltipId = useId();
  const panelId = useId();
  const [selected, setSelected] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [jumping, setJumping] = useState<string>();
  const jumpVersion = useRef(0);
  const [tooltip, setTooltip] = useState<{
    question: TerminalQuestionEntry;
    top: number;
    right: number;
    width: number;
  }>();

  function keepOpen(): void {
    if (closeTimer.current !== undefined) window.clearTimeout(closeTimer.current);
    closeTimer.current = undefined;
  }

  function leaveNavigator(event: React.PointerEvent): void {
    if (!open || event.pointerType !== "mouse") return;
    const next = event.relatedTarget;
    if (
      next instanceof Node &&
      (containerRef.current?.contains(next) || tooltipRef.current?.contains(next))
    ) {
      return;
    }
    keepOpen();
    closeTimer.current = window.setTimeout(() => onToggle(false), 160);
  }

  function keepTooltip(): void {
    if (hideTimer.current !== undefined) window.clearTimeout(hideTimer.current);
  }
  function hideTooltip(): void {
    keepTooltip();
    hideTimer.current = window.setTimeout(() => setTooltip(undefined), 120);
  }
  function showTooltip(question: TerminalQuestionEntry, element: HTMLElement): void {
    keepTooltip();
    const rect = element.getBoundingClientRect();
    const width = Math.min(460, Math.max(200, rect.left - 28));
    const right = Math.min(window.innerWidth - width - 12, window.innerWidth - rect.left + 12);
    setTooltip({
      question,
      width,
      right,
      top: Math.max(12, Math.min(rect.top, window.innerHeight - 372)),
    });
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: Timer helpers only access refs and must remain stable across renders.
  useEffect(() => {
    if (!open) {
      keepOpen();
      openedOnHover.current = false;
      setTooltip(undefined);
      return;
    }
    const container = containerRef.current;
    const outside = (event: PointerEvent) => {
      if (
        !containerRef.current?.contains(event.target as Node) &&
        !tooltipRef.current?.contains(event.target as Node)
      ) {
        onToggle(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onToggle(false);
        container?.querySelector<HTMLElement>(".terminal-question-toggle")?.focus();
      }
    };
    document.addEventListener("pointerdown", outside);
    container?.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", outside);
      container?.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onToggle]);
  useEffect(
    () => () => {
      if (hideTimer.current !== undefined) window.clearTimeout(hideTimer.current);
      if (closeTimer.current !== undefined) window.clearTimeout(closeTimer.current);
    },
    [],
  );

  return (
    <div className="terminal-question-navigator" onPointerLeave={leaveNavigator} ref={containerRef}>
      <div className="terminal-question-actions">
        {actions}
        {enabled ? (
          <IconButton
            aria-controls={panelId}
            aria-expanded={open}
            aria-label="Question navigator"
            className="terminal-question-toggle size-7 min-h-7 p-0 aria-expanded:border-[color:var(--aw-accent)] aria-expanded:text-[color:var(--aw-accent)]"
            onClick={(event) => {
              keepOpen();
              const openingClick = openedOnHover.current && event.detail > 0;
              openedOnHover.current = false;
              onToggle(openingClick || !open);
            }}
            onPointerEnter={(event) => {
              if (event.pointerType !== "mouse") return;
              keepOpen();
              if (!open) {
                openedOnHover.current = true;
                onToggle(true);
              }
            }}
            size="sm"
            title="Questions"
            variant="secondary"
          >
            ☷
          </IconButton>
        ) : null}
      </div>
      {open ? (
        <section
          aria-label="Questions"
          className="terminal-question-panel"
          id={panelId}
          onPointerEnter={keepOpen}
        >
          <header>
            <strong>Questions</strong>
            <Badge className="mr-auto px-1.5 py-0 text-[10px]" tone="neutral">
              {questions.length}
            </Badge>
            <IconButton
              aria-label="Close question navigator"
              className="size-7 min-h-7 p-0"
              onClick={() => {
                onToggle(false);
                containerRef.current
                  ?.querySelector<HTMLElement>(".terminal-question-toggle")
                  ?.focus();
              }}
              size="sm"
              variant="ghost"
            >
              ×
            </IconButton>
          </header>
          {notice ? (
            <p className="terminal-question-notice" role="status">
              {notice}
            </p>
          ) : null}
          {jumping ? (
            <p className="terminal-question-notice" role="status">
              Locating question…
            </p>
          ) : null}
          {error ? (
            <p className="terminal-question-notice" role="alert">
              {error}
            </p>
          ) : null}
          <div className="terminal-question-list" onScroll={() => setTooltip(undefined)}>
            {questions.map((question, index) => (
              <Button
                aria-current={selected === question.id ? "location" : undefined}
                aria-describedby={tooltip?.question.id === question.id ? tooltipId : undefined}
                className={`terminal-question-row h-auto min-h-8 w-full justify-start gap-2 px-1.5 py-1.5 text-left text-[15px] font-normal aria-[current=location]:border-[color:var(--aw-accent)] aria-[current=location]:bg-[var(--aw-list-hover)] ${question.available ? "" : "unavailable"}`}
                disabled={jumping === question.id}
                key={question.id}
                onBlur={hideTooltip}
                onClick={async () => {
                  const version = ++jumpVersion.current;
                  setJumping(question.id);
                  setNotice(undefined);
                  setTooltip(undefined);
                  try {
                    const found = await onJump(question.id);
                    if (version !== jumpVersion.current) return;
                    if (found) setSelected(question.id);
                    else {
                      setNotice(
                        "This question is not in the loaded terminal history. Open the native transcript viewer or try again.",
                      );
                    }
                  } finally {
                    if (version === jumpVersion.current) setJumping(undefined);
                  }
                }}
                onFocus={(event) => showTooltip(question, event.currentTarget)}
                onMouseEnter={(event) => showTooltip(question, event.currentTarget)}
                onMouseLeave={hideTooltip}
                size="sm"
                variant="ghost"
              >
                <small>{String(index + 1).padStart(2, "0")}</small>
                <span>{questionPreview(question.text)}</span>
              </Button>
            ))}
            {!questions.length ? (
              <p className="terminal-question-empty">
                {loading ? "Loading questions…" : "No sent questions yet."}
              </p>
            ) : null}
          </div>
        </section>
      ) : null}
      {open && tooltip
        ? createPortal(
            <div
              className="terminal-question-tooltip"
              id={tooltipId}
              onMouseEnter={keepTooltip}
              onMouseLeave={hideTooltip}
              onPointerEnter={keepOpen}
              onPointerLeave={leaveNavigator}
              ref={tooltipRef}
              role="tooltip"
              style={{ top: tooltip.top, right: tooltip.right, width: tooltip.width }}
            >
              <strong>Full question</strong>
              <div>{tooltip.question.text}</div>
              {!tooltip.question.available ? (
                <small>Not currently located in the terminal history.</small>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
