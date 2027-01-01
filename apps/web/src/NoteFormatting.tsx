import React, { useEffect, useRef, useState } from "react";
import type { Token } from "marked";

const palette = [
  { name: "Yellow", ink: "#ffda77", paper: "#59471c" },
  { name: "Coral", ink: "#ff9d8b", paper: "#602f29" },
  { name: "Pink", ink: "#ffaad4", paper: "#592b45" },
  { name: "Violet", ink: "#ccb1ff", paper: "#443363" },
  { name: "Blue", ink: "#8ecaff", paper: "#204667" },
  { name: "Mint", ink: "#8ce7bc", paper: "#1b4c3a" },
];
type Paint = "Text color" | "Highlight";
type Tool = Paint | "Bold" | "Italic" | "Underline" | "Strikethrough" | "Inline code";
type Format = { tool: Tool; open: string; close: string; color?: string };
const formats: Format[] = [
  { tool: "Inline code", open: "`", close: "`" },
  { tool: "Bold", open: "**", close: "**" },
  { tool: "Italic", open: "*", close: "*" },
  { tool: "Strikethrough", open: "~~", close: "~~" },
  { tool: "Underline", open: "<u>", close: "</u>" },
];
for (const { ink, paper } of palette) {
  formats.push({ tool: "Text color", color: ink, open: `<span style="color:${ink}">`, close: "</span>" },
    { tool: "Highlight", color: paper, open: `<mark style="background-color:${paper}">`, close: "</mark>" });
}
const tags = new Map(formats.filter(f => f.open.startsWith("<")).map(f => [f.open, f]));

export function noteExcerpt(preview: string) {
  const closing: string[] = [];
  return preview.trim().slice(0, 240).replace(/<[^<>]+>/g, raw => {
    const format = tags.get(raw);
    if (format) closing.push(format.close);
    else if (closing.at(-1) === raw) closing.pop();
    else return raw;
    return "";
  }).replace(/\n\s*\n/g, "\n");
}

// Only match paired, exact toolbar tags from Markdown's inline HTML tokens.
// Source attributes never become DOM attributes, and code stays literal.
export function styleNoteTokens(tokens: Token[], nodes: React.ReactNode[]) {
  const stack: { format: Format; start: number }[] = [];
  const result: React.ReactNode[] = [];
  for (const [i, token] of tokens.entries()) {
    if (token.type === "html") {
      const format = tags.get(token.raw);
      const last = stack.at(-1);
      if (format && stack.length < 16) stack.push({ format, start: result.length });
      else if (last && last.format.close === token.raw) {
        stack.pop();
        const contents = result.splice(last.start + 1);
        const { tool, color } = last.format;
        result[last.start] = tool === "Underline" ? <u key={i}>{contents}</u>
          : tool === "Highlight" ? <mark key={i} style={{ backgroundColor: color }}>{contents}</mark>
          : <span key={i} style={{ color }}>{contents}</span>;
        continue;
      }
    }
    result.push(nodes[i]);
  }
  return result;
}

// Find the wrappers immediately around the selection so changing one color
// preserves other styles. Keep Markdown emphasis inside the HTML wrappers.
function editLine(value: string, start: number, end: number, tool: Tool, color?: string) {
  const selected = value.slice(start, end);
  if (selected.trim()) {
    start += selected.length - selected.trimStart().length;
    end -= selected.length - selected.trimEnd().length;
    // Leave heading and list prefixes in place when selecting a whole line.
    if (start === 0 || value[start - 1] === "\n") {
      start += value.slice(start, end).match(/^(?:#{1,6}|>|[-+*](?: \[[ xX]\])?|\d+[.)])[ \t]+/)?.[0].length ?? 0;
    }
  }
  const active = new Map<Tool, Format>();
  let text = value.slice(start, end);
  // Selecting the markers as well as their content should also toggle them.
  while (text) {
    const pair = formats.find(f => text.startsWith(f.open) && text.endsWith(f.close)
      && text.indexOf(f.close, f.open.length) === text.length - f.close.length);
    if (!pair || active.has(pair.tool)) break;
    active.set(pair.tool, pair);
    text = text.slice(pair.open.length, -pair.close.length);
  }
  while (true) {
    const pair = formats.find(f => value.endsWith(f.open, start) && value.startsWith(f.close, end));
    if (!pair || active.has(pair.tool)) break;
    active.set(pair.tool, pair);
    start -= pair.open.length;
    end += pair.close.length;
  }
  const next = formats.find(f => f.tool === tool && f.color === color);
  if (!next && !active.has(tool)) return { start, end, replacement: value.slice(start, end), from: start, to: end };
  if (next && (color || !active.has(tool))) active.set(tool, next);
  else active.delete(tool);
  const wrappers = formats.filter(f => active.get(f.tool) === f);
  const left = wrappers.map(f => f.open).reverse().join("");
  const right = wrappers.map(f => f.close).join("");
  return { start, end, replacement: left + text + right, from: start + left.length, to: start + left.length + text.length };
}

function editRange(value: string, start: number, end: number, tool: Tool, color?: string) {
  const range = value.slice(start, end);
  if (!range.includes("\n")) return editLine(value, start, end, tool, color);
  // Markdown emphasis and inline tags cannot cross paragraph boundaries.
  const replacement = range.replace(/[^\n]+/g, line => {
    if (!line.trim()) return line;
    const edit = editLine(line, 0, line.length, tool, color);
    return line.slice(0, edit.start) + edit.replacement + line.slice(edit.end);
  });
  return { start, end, replacement, from: start, to: start + replacement.length };
}

export function formatNote(editor: HTMLTextAreaElement, change: (value: string) => void, tool: Tool, color?: string) {
  const { value, selectionStart, selectionEnd, selectionDirection, scrollTop, scrollLeft } = editor;
  const edit = editRange(value, selectionStart, selectionEnd, tool, color);
  editor.focus({ preventScroll: true });
  if (document.activeElement !== editor || value.slice(edit.start, edit.end) === edit.replacement) return;
  editor.setSelectionRange(edit.start, edit.end);
  // Native insertText keeps the edit in the textarea's undo history.
  if (!document.execCommand?.("insertText", false, edit.replacement)) {
    editor.setRangeText(edit.replacement, edit.start, edit.end);
    change(editor.value);
  }
  editor.setSelectionRange(edit.from, edit.to, selectionDirection);
  editor.scrollLeft = scrollLeft;
  editor.scrollTop = scrollTop;
}

const buttons = [
  ["Bold", <b>B</b>], ["Italic", <i>I</i>], ["Underline", <u>U</u>], ["Strikethrough", <s>S</s>],
  ["Inline code", <svg viewBox="0 0 20 20"><path d="m6 5-5 5 5 5m8-10 5 5-5 5M12 3 8 17" /></svg>],
  ["Text color", <svg viewBox="0 0 20 20"><path d="m4 14 6-12 6 12M6 10h8"/><path stroke="#8ce7bc" strokeWidth="3" d="M3 18h14"/></svg>],
  ["Highlight", <svg viewBox="0 0 20 20"><path d="m5 9 8-8 5 5-8 8-5-5Zm1 1-3 4h5l1-1"/><path stroke="#ffda77" strokeWidth="3" d="M3 18h14"/></svg>],
] as const;

export const NoteFormatting = React.memo(function NoteFormatting({ editor, change }: {
  editor: React.RefObject<HTMLTextAreaElement | null>; change: (value: string) => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<Paint>();
  useEffect(() => {
    if (!menu) return;
    const outside = (event: Event) => { if (!bar.current?.contains(event.target as Node)) setMenu(undefined); };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      setMenu(undefined);
      editor.current?.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [menu, editor]);
  function apply(tool: Tool, color?: string) {
    setMenu(undefined);
    if (editor.current) formatNote(editor.current, change, tool, color);
  }
  return <div ref={bar} className="note-format" role="toolbar" aria-label="Format Markdown"
    onMouseDown={event => event.preventDefault()}>
    {buttons.map(([tool, icon]) => {
      const paint = tool === "Text color" || tool === "Highlight";
      return <button type="button" key={tool} aria-label={tool} title={tool} aria-expanded={paint ? menu === tool : undefined}
        onClick={() => paint ? setMenu(menu === tool ? undefined : tool) : apply(tool)}>
        {icon}{paint && <span aria-hidden="true">▾</span>}
      </button>;
    })}
    {menu && <div className="note-swatches">
      {palette.map(({ name, ink, paper }) => <button type="button" key={name} title={name} aria-label={name}
        onClick={() => apply(menu, menu === "Highlight" ? paper : ink)}><span style={{ background: ink }}/></button>)}
      <button type="button" onClick={() => apply(menu)}>Reset</button>
    </div>}
  </div>;
});
