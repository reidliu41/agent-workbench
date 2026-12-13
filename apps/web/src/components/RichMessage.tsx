import type React from "react";

type RichMessageBlock =
  | { id: string; kind: "code"; language?: string; text: string }
  | { id: string; kind: "heading"; level: number; text: string }
  | { id: string; kind: "list"; items: Array<{ id: string; text: string }> }
  | { id: string; kind: "paragraph"; text: string };

export interface RichMessageProps {
  className?: string;
  text: string;
}

export function RichMessage({ className, text }: RichMessageProps): React.JSX.Element {
  const blocks = parseRichMessage(text);
  return (
    <div className={["rich-message", className].filter(Boolean).join(" ")}>
      {blocks.map((block) => {
        if (block.kind === "code") {
          return (
            <pre className="rich-code" data-language={block.language || undefined} key={block.id}>
              <code>{block.text}</code>
            </pre>
          );
        }
        if (block.kind === "list") {
          return (
            <ul className="rich-list" key={block.id}>
              {block.items.map((item) => (
                <li key={item.id}>{renderInlineText(item.text)}</li>
              ))}
            </ul>
          );
        }
        if (block.kind === "heading") {
          const HeadingTag = block.level <= 2 ? "h3" : "h4";
          return (
            <HeadingTag className="rich-heading" key={block.id}>
              {renderInlineText(block.text)}
            </HeadingTag>
          );
        }
        return <p key={block.id}>{renderInlineText(block.text)}</p>;
      })}
    </div>
  );
}

export function parseRichMessage(text: string): RichMessageBlock[] {
  const normalized = normalizeRichMessageText(text);
  const blocks: RichMessageBlock[] = [];
  const paragraph: string[] = [];
  let listItems: Array<{ id: string; text: string }> = [];
  let code: string[] = [];
  let codeLanguage: string | undefined;
  let blockSeq = 0;
  const nextId = (prefix: string): string => {
    blockSeq += 1;
    return `${prefix}-${blockSeq}`;
  };

  const flushParagraph = (): void => {
    if (paragraph.length > 0) {
      blocks.push({
        id: nextId("paragraph"),
        kind: "paragraph",
        text: paragraph.join(" ").replace(/\s+/g, " ").trim(),
      });
      paragraph.length = 0;
    }
  };
  const flushList = (): void => {
    if (listItems.length > 0) {
      blocks.push({ id: nextId("list"), kind: "list", items: listItems });
      listItems = [];
    }
  };
  const flushCode = (): void => {
    blocks.push({
      id: nextId("code"),
      kind: "code",
      language: codeLanguage,
      text: code.join("\n"),
    });
    code = [];
    codeLanguage = undefined;
  };

  for (const line of normalized.split(/\r?\n/)) {
    const fence = line.match(/^```(\S*)\s*$/);
    if (fence) {
      if (codeLanguage !== undefined) {
        flushCode();
      } else {
        flushParagraph();
        flushList();
        codeLanguage = fence[1] || "";
      }
      continue;
    }

    if (codeLanguage !== undefined) {
      code.push(line);
      continue;
    }

    if (!line.trim()) {
      flushParagraph();
      flushList();
      continue;
    }

    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      flushParagraph();
      flushList();
      blocks.push({
        id: nextId("heading"),
        kind: "heading",
        level: headingMatch[1]?.length ?? 3,
        text: headingMatch[2]?.trim() ?? "",
      });
      continue;
    }

    const listMatch = line.match(/^\s*(?:[-*]|\d+\.)\s+(.+)$/);
    if (listMatch) {
      flushParagraph();
      listItems.push({ id: nextId("item"), text: (listMatch[1] ?? "").trim() });
      continue;
    }

    if (listItems.length > 0 && /^\s{2,}\S/.test(line)) {
      const lastItem = listItems[listItems.length - 1];
      if (lastItem) {
        lastItem.text = `${lastItem.text} ${line.trim()}`;
      }
      continue;
    }

    flushList();
    paragraph.push(line.trim());
  }

  if (codeLanguage !== undefined) {
    flushCode();
  }
  flushParagraph();
  flushList();

  return blocks.length > 0 ? blocks : [{ id: nextId("paragraph"), kind: "paragraph", text }];
}

function normalizeRichMessageText(text: string): string {
  return text
    .trim()
    .replace(/:\s+([-*]\s+)/g, ":\n$1")
    .replace(/([.!?])\s+([-*]\s+)/g, "$1\n$2")
    .replace(/(\S)\s+([-*]\s+`[^`]+`)/g, "$1\n$2")
    .replace(/([.!?])\s+(\d+\.\s+)/g, "$1\n$2");
}

function renderInlineText(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const parts = text.split(/(`[^`]+`)/g);
  for (const [partIndex, part] of parts.entries()) {
    if (!part) {
      continue;
    }
    if (part.startsWith("`") && part.endsWith("`")) {
      nodes.push(<code key={`code-${partIndex}`}>{part.slice(1, -1)}</code>);
      continue;
    }
    const linkParts = part.split(/(\[[^\]]+\]\((?:https?:\/\/|mailto:|#)[^)]+\))/g);
    for (const [linkIndex, linkPart] of linkParts.entries()) {
      if (!linkPart) {
        continue;
      }
      const linkMatch = linkPart.match(/^\[([^\]]+)\]\(((?:https?:\/\/|mailto:|#)[^)]+)\)$/);
      if (linkMatch) {
        const href = linkMatch[2] ?? "#";
        nodes.push(
          <a
            className="rich-link"
            href={href}
            key={`link-${partIndex}-${linkIndex}`}
            rel="noopener noreferrer"
            target={href.startsWith("#") ? undefined : "_blank"}
          >
            {linkMatch[1]}
          </a>,
        );
        continue;
      }
      const boldParts = linkPart.split(/(\*\*[^*]+\*\*)/g);
      for (const [boldIndex, boldPart] of boldParts.entries()) {
        if (!boldPart) {
          continue;
        }
        if (boldPart.startsWith("**") && boldPart.endsWith("**")) {
          nodes.push(
            <strong key={`bold-${partIndex}-${linkIndex}-${boldIndex}`}>
              {boldPart.slice(2, -2)}
            </strong>,
          );
        } else {
          nodes.push(boldPart);
        }
      }
    }
  }
  return nodes;
}
