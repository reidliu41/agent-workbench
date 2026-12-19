import React, { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  SIDE_HISTORY_LIMIT, SIDE_QUESTION_LIMIT, SIDE_QUOTE_LIMIT,
  type SideExchange, type SideQuestion, type SideRequest,
} from "@agent-workbench/protocol";
import type { TerminalTextSelection } from "./terminalSelection";
import { RichMessage } from "./RichMessage";
import { sampleSession } from "./sampleSession";
import "./sideChat.css";

interface Props {
  taskId: string;
  token: string;
  host: HTMLElement;
  visible: boolean;
  closed: boolean;
  minimize: () => void;
  close: () => void;
  quote?: TerminalTextSelection;
  removeQuote: (expected?: TerminalTextSelection) => void;
  unavailable?: string;
}

type Box = { left: number; top: number; width: number; height: number };

function fit(host: HTMLElement, box?: Box): Box {
  const w = Math.max(0, host.clientWidth - 16), h = Math.max(0, host.clientHeight - 16);
  const width = Math.min(w, Math.max(300, box?.width ?? 480));
  const height = Math.min(h, Math.max(212, box?.height ?? Math.min(440, h * .72)));
  return { width, height,
    left: 8 + Math.max(0, Math.min(w - width, box ? box.left - 8 : (w - width) * .6)),
    top: 8 + Math.max(0, Math.min(h - height, box ? box.top - 8 : (h - height) / 2)) };
}

// Only send recent complete exchanges. Sampling never adds them to Codex history.
function recent(turns: SideExchange[]) {
  const history: SideExchange[] = [];
  let length = 2;
  for (const turn of turns.slice(-12).reverse()) {
    length += JSON.stringify(turn).length + 1;
    if (length > SIDE_HISTORY_LIMIT) break;
    history.unshift(turn);
  }
  return history;
}

const Transcript = memo(function Transcript({ turns }: { turns: SideExchange[] }) {
  return <>{turns.map((turn, i) => <article key={i}>
    <Question value={turn}/>
    <RichMessage className="side-answer" text={turn.answer}/>
  </article>)}</>;
});

function Question({ value }: { value: SideQuestion }) {
  return <div className="side-question">
    {value.quote && <blockquote>{value.quote}</blockquote>}
    {value.question}
  </div>;
}

export default function SideChatWindow({ taskId, token, host, visible, closed, minimize, close, quote, removeQuote, unavailable }: Props) {
  const [box, setBox] = useState(() => fit(host));
  const [maximized, maximize] = useState(false);
  const [turns, setTurns] = useState<SideExchange[]>([]);
  const [draft, edit] = useState("");
  const [pending, setPending] = useState<SideQuestion>();
  const [partial, show] = useState("");
  const [issue, warn] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const scrollTop = useRef(0);
  const cancel = useRef<(() => void) | undefined>(undefined);
  const drag = useRef<{ x: number; y: number; box: Box; resize: boolean } | undefined>(undefined);

  useLayoutEffect(() => {
    if (!visible) return;
    const observer = new ResizeObserver(() => setBox(old => fit(host, old)));
    observer.observe(host);
    return () => observer.disconnect();
  }, [visible, host]);
  useLayoutEffect(() => {
    if (!visible) return;
    if (log.current && !follow.current) log.current.scrollTop = scrollTop.current;
    if (!unavailable) input.current?.focus({ preventScroll: true });
  }, [visible]);
  useLayoutEffect(() => {
    if (quote && visible) input.current?.focus({ preventScroll: true });
  }, [quote]);
  useLayoutEffect(() => {
    if (visible && follow.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [visible, partial, pending, turns]);
  useEffect(() => () => cancel.current?.(), []);
  useEffect(() => { if (closed || unavailable) cancel.current?.(); }, [closed, unavailable]);

  function startDrag(event: React.PointerEvent<HTMLElement>, resize: boolean) {
    if (maximized || event.button !== 0 || (event.target as Element).closest("button")) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, box, resize };
  }
  function move(event: React.PointerEvent) {
    const d = drag.current;
    if (!d) return;
    const x = event.clientX - d.x, y = event.clientY - d.y;
    setBox(fit(host, d.resize ? { ...d.box,
      width: Math.min(host.clientWidth - d.box.left - 8, d.box.width + x),
      height: Math.min(host.clientHeight - d.box.top - 8, d.box.height + y) }
      : { ...d.box, left: d.box.left + x, top: d.box.top + y }));
  }

  const tooLong = (quote?.text.length ?? 0) > SIDE_QUOTE_LIMIT;
  function send() {
    if (unavailable || cancel.current || !draft.trim() || tooLong) return;
    const request: SideRequest = { question: draft.trim(), quote: quote?.text, history: recent(turns) };
    const controller = new AbortController();
    const passage = quote;
    const previous = draft;
    let frame = 0, buffer = "";
    function finish(error?: string) {
      if (cancel.current !== stop) return;
      cancel.current = undefined;
      cancelAnimationFrame(frame);
      controller.abort();
      setPending(undefined);
      show("");
      if (error !== undefined) {
        edit(previous);
        warn(error);
      } else if (passage) removeQuote(passage);
    }
    function stop() { finish(""); }
    cancel.current = stop;
    follow.current = true;
    input.current?.focus({ preventScroll: true });
    setPending({ question: request.question, quote: request.quote });
    warn(""); edit("");
    void sampleSession(taskId, token, request, controller.signal, text => {
      buffer += text;
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; show(buffer); });
    }).then(answer => {
      if (cancel.current !== stop) return;
      const exchange = { question: request.question, quote: request.quote, answer };
      setTurns(old => [...old.slice(-29), exchange]);
      finish();
    }, error => finish(error.message));
  }

  if (!visible) return null;
  return <section className="side-window" role="dialog" aria-label="Side Chat" style={maximized ? { inset: 6 } : box}
    onPointerMove={move} onLostPointerCapture={() => { drag.current = undefined; }}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.key === "Escape" && !event.nativeEvent.isComposing) minimize();
    }}>
    <header onPointerDown={e => startDrag(e, false)}>
      <span className="side-symbol" aria-hidden="true"/><strong>Side Chat</strong>
      <button type="button" className="side-new" disabled={!!pending} onClick={() => {
        setTurns([]); edit(""); warn(""); removeQuote(); input.current?.focus();
      }}>+ New</button>
      <button type="button" aria-label="Minimize Side Chat" title="Minimize" onClick={minimize}>−</button>
      <button type="button" aria-label={maximized ? "Restore Side Chat" : "Maximize Side Chat"}
        title={maximized ? "Restore" : "Maximize"} onClick={() => maximize(!maximized)}>
        <svg viewBox="0 0 16 16" width="15" height="15" stroke="currentColor" fill="none" strokeWidth="1.5">
          <rect x="2.5" y={maximized ? 5 : 2.5} width={maximized ? 8.5 : 11} height={maximized ? 8.5 : 11} rx="1.5"/>
          {maximized && <path d="M5 5V2.5h8.5V11H11"/>}
        </svg>
      </button>
      <button type="button" aria-label="Close Side Chat" title="Close and stop any pending answer" onClick={close}>×</button>
    </header>
    <div ref={log} className="side-log" role="log" onScroll={event => {
      const el = event.currentTarget;
      scrollTop.current = el.scrollTop;
      follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
    }}>
      {!turns.length && !pending && <div className="side-intro">
        <span className="side-symbol" aria-hidden="true"/>
        <strong>Ask without losing your place</strong>
        <p>Use this session’s context or select a passage. Replies stay out of the main conversation.</p>
      </div>}
      <Transcript turns={turns}/>
      {pending && <article><Question value={pending}/><div className="side-stream">{partial || "Thinking…"}</div></article>}
    </div>
    <form onSubmit={event => { event.preventDefault(); send(); }}>
      {quote && (!pending || pending.quote !== quote.text) && <div className="side-quote"><blockquote>{quote.text}</blockquote>
        <button type="button" aria-label="Remove quote" onClick={() => removeQuote()}>×</button></div>}
      {(unavailable || tooLong || issue) && <small role="alert">{unavailable || (tooLong ? "Select a shorter passage (up to 12,000 characters)." : issue)}</small>}
      <div className="side-compose">
        <textarea rows={2} ref={input} aria-label="Side question" placeholder={pending ? "Waiting for Codex…" : "Ask a follow-up…"}
          value={draft} readOnly={!!pending} maxLength={SIDE_QUESTION_LIMIT} onChange={event => edit(event.target.value)}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              event.preventDefault(); send();
            }
          }}/>
        {pending ? <button key="stop" type="button" className="secondary" onClick={() => {
          cancel.current?.(); input.current?.focus({ preventScroll: true });
        }}>Stop</button>
          : <button key="send" type="submit" disabled={!!unavailable || !draft.trim() || tooLong}>Send</button>}
      </div>
    </form>
    {!maximized && <div className="side-grip" onPointerDown={e => startDrag(e, true)}/>}
  </section>;
}
