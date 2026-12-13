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

  useEffect(() => {
    if (!open) {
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
    },
    [],
  );

  return (
    <div className="terminal-question-navigator" ref={containerRef}>
      <div className="terminal-question-actions">
        {actions}
        {enabled ? (
          <IconButton
            aria-controls={panelId}
            aria-expanded={open}
            aria-label="Question navigator"
            className="terminal-question-toggle size-7 min-h-7 p-0"
            onClick={() => onToggle(!open)}
            size="sm"
            title="Questions"
            variant="secondary"
          >
            ☷
          </IconButton>
        ) : null}
      </div>
      {open ? (
        <section aria-label="Questions" className="terminal-question-panel" id={panelId}>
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
                className={`terminal-question-row h-auto min-h-8 w-full justify-start gap-2 px-1.5 py-1.5 text-left text-xs font-normal ${question.available ? "" : "unavailable"}`}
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
