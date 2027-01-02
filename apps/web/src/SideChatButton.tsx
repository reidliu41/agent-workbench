import React, { lazy, Suspense, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { TerminalTextSelection } from "./terminalSelection";

const SideChatWindow = lazy(() => import("./SideChatWindow"));

interface Props {
  taskId: string;
  token: string;
  host: React.RefObject<HTMLDivElement | null>;
  visible: boolean;
  selection?: TerminalTextSelection;
  dismiss: (value: undefined) => void;
  unavailable?: string;
  selectionOnly?: boolean;
  onReview?: (text: string, original: boolean) => void;
}

function AskSelection({ host, selection, ask, dismiss, review }: {
  host: HTMLElement; selection: TerminalTextSelection; ask?: () => void; review?: (original: boolean) => void; dismiss: () => void;
}) {
  const button = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = button.current!;
    const { left, top, width, height } = host.getBoundingClientRect();
    const y = selection.y - top;
    el.style.left = Math.max(4, Math.min(width - el.offsetWidth - 4, selection.x - left - el.offsetWidth / 2)) + "px";
    el.style.top = Math.max(4, Math.min(height - el.offsetHeight - 4, y > el.offsetHeight + 16 ? y - el.offsetHeight - 15 : y + 15)) + "px";
    const outside = (e: Event) => { if (!el.contains(e.target as Node)) dismiss(); };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", outside, true);
    host.addEventListener("wheel", dismiss, { passive: true });
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", outside, true);
      host.removeEventListener("wheel", dismiss);
      window.removeEventListener("resize", dismiss);
    };
  }, [host, selection, dismiss]);
  return <div ref={button} className="side-ask">
    {ask && <button type="button" onClick={ask}>
    <span className="side-symbol" aria-hidden="true"/>Ask in Side Chat
    </button>}
    {review && <>
      <button type="button" title="Draft a review from this selection" onClick={() => review(false)}>Review</button>
      <button type="button" title="Save the selected text to Review without rewriting" onClick={() => review(true)}>Save as is</button>
    </>}
  </div>;
}

export function SideChatButton({ taskId, token, host, visible, selection, dismiss, unavailable, selectionOnly, onReview }: Props) {
  const [mode, setMode] = useState<"open" | "minimized" | "closed">();
  const [quote, setQuote] = useState<TerminalTextSelection>();
  const open = mode === "open";
  const area = host.current;
  const clear = React.useCallback(() => dismiss(undefined), [dismiss]);
  useLayoutEffect(() => { if (!visible) clear(); }, [visible, clear]);

  return <>
    {!selectionOnly && <button type="button" className="side-toggle" aria-label="Side Chat" aria-expanded={open}
      title={open ? "Minimize Side Chat" : "Ask a question without leaving this session"}
      onClick={() => { clear(); setMode(open ? "minimized" : "open"); }}>
      <span className="side-symbol" aria-hidden="true"/><span>Side Chat</span>
    </button>}
    {area && createPortal(<>
      {selection && visible && (onReview || (!selectionOnly && !unavailable)) && <AskSelection host={area} selection={selection} dismiss={clear}
        review={onReview && ((original) => { clear(); onReview(selection.text, original); })}
        ask={selectionOnly || unavailable ? undefined : () => { setQuote(selection); clear(); setMode("open"); }} />}
      {mode && <Suspense fallback={null}>
        <SideChatWindow taskId={taskId} token={token} host={area} visible={visible && open}
          closed={mode === "closed"} minimize={() => setMode("minimized")} close={() => setMode("closed")}
          quote={quote} removeQuote={expected => setQuote(current => !expected || current === expected ? undefined : current)} unavailable={unavailable}/>
      </Suspense>}
    </>, area)}
  </>;
}
