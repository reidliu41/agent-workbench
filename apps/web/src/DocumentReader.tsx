import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import { marked, type Token, type Tokens } from "marked";
import { docTasks, type WorkbenchDoc } from "@agent-workbench/protocol";
import { render } from "./NotesPanel";

interface Section {
  heading?: Tokens.Heading; tokens: Token[]; start: number; depth: number;
}

function parse(text: string) {
  const sections: Section[] = [{ tokens: [], start: 0, depth: 0 }];
  let count = 0;
  const source = marked.lexer(text);
  for (const token of source) {
    if (token.type === "heading") sections.push({ heading: token as Tokens.Heading, tokens: [], start: count, depth: token.depth });
    else {
      sections.at(-1)!.tokens.push(token);
      marked.walkTokens([token], child => { if (child.type === "checkbox") count++; });
    }
  }
  const tasks = docTasks(text);
  // Nonstandard/nested Markdown can produce a different number of controls.
  // Leave those read-only instead of guessing which character to replace.
  return { sections, tasks: count === tasks.length ? tasks : [] };
}

export function DocumentReader({ doc, zoom, scrollKey, busy, onCheck, onDiscuss }: {
  doc: WorkbenchDoc; zoom: number; scrollKey: string; busy: boolean;
  onCheck?: (text: string) => void; onDiscuss?: (quote: string) => void;
}) {
  const article = useRef<HTMLElement>(null);
  const [folds, setFolds] = useState(new Set<number>());
  const [contents, setContents] = useState(false);
  const [selection, setSelection] = useState("");
  const data = useMemo(() => { try { return parse(doc.text); } catch { return; } }, [doc.text]);
  useLayoutEffect(() => {
    const el = article.current;
    if (!el) return;
    try { el.scrollTop = Number(sessionStorage.getItem(scrollKey)) || 0; } catch { /* Optional tab state. */ }
    let timer: number;
    const save = () => {
      try { sessionStorage.setItem(scrollKey, String(el.scrollTop)); } catch { /* Optional tab state. */ }
    };
    const later = () => { clearTimeout(timer); timer = window.setTimeout(save, 180); };
    el.addEventListener("scroll", later, { passive: true });
    window.addEventListener("pagehide", save);
    return () => {
      clearTimeout(timer);
      save();
      el.removeEventListener("scroll", later);
      window.removeEventListener("pagehide", save);
    };
  }, [scrollKey]);
  function select() {
    const range = window.getSelection();
    setSelection(range?.anchorNode && article.current?.contains(range.anchorNode) ? range.toString().trim() : "");
  }
  const content = useMemo(() => {
    if (!data) return;
    let hidden = 7;
    return data.sections.map(({ heading, tokens, depth, start }, index) => {
      if (depth <= hidden) hidden = 7;
      else return null;
      const collapsed = folds.has(index);
      if (collapsed) hidden = depth;
      const Heading = ("h" + depth) as "h1";
      let pos = start;
      return <React.Fragment key={index}>
        {heading && <Heading data-doc-heading={index}>
          <button type="button" aria-label={(collapsed ? "Expand " : "Collapse ") + heading.text}
            aria-expanded={!collapsed} onClick={() => {
              const next = new Set(folds);
              if (collapsed) next.delete(index); else next.add(index);
              setFolds(next);
            }}>{collapsed ? "▸" : "▾"}</button>
          {render(heading.tokens, true)}
        </Heading>}
        {!collapsed && render(tokens, true, onCheck && doc.kind === "Plan" ? checked => {
          const task = data.tasks[pos++];
          if (!task || task.done !== checked) return;
          return <input type="checkbox" checked={checked} aria-label={task.label} disabled={busy}
            onChange={() => onCheck(doc.text.slice(0, task.at) + (checked ? " " : "x") + doc.text.slice(task.at + 1))} />;
        } : undefined)}
      </React.Fragment>;
    });
  }, [data, folds, doc, busy, onCheck]);
  if (!data) return <p role="alert">Preview unavailable. Choose Raw to read the original Markdown.</p>;
  return <>
    {(data.sections.length > 1 || onDiscuss) && <div className="doc-bar doc-nav">
      {data.sections.length > 1 && <button type="button" className="secondary compact-button" aria-expanded={contents}
        onClick={() => setContents(!contents)}>Contents {contents ? "▴" : "▾"}</button>}
      {onDiscuss && <button type="button" className="secondary compact-button" onPointerDown={event => event.preventDefault()}
        onClick={() => onDiscuss(selection)}>{selection ? "Discuss selection" : "Discuss"}</button>}
    </div>}
    {contents && <nav className="doc-index" aria-label="Document contents">
      {data.sections.map(({ heading, depth }, i) => heading && <button key={i} type="button" className="secondary"
        style={{ paddingLeft: 10 + (depth - 1) * 12 }} onClick={() => {
          setContents(false);
          setFolds(new Set());
          requestAnimationFrame(() => {
            const el = article.current, target = el?.querySelector('[data-doc-heading="' + i + '"]');
            if (el && target) el.scrollTop += target.getBoundingClientRect().top - el.getBoundingClientRect().top - 8;
          });
        }}>{heading.text}</button>)}
    </nav>}
    <article tabIndex={0} ref={article} className="notes-preview doc-reading" style={{ fontSize: zoom * .16 }}
      onPointerUp={select} onKeyUp={select} onTouchEnd={select}>{content}</article>
  </>;
}
