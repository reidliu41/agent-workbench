import type { IDisposable, ILink, ILinkHandler, Terminal } from "@xterm/xterm";

function hasAsciiControl(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function terminalWebUrl(value: string): URL | undefined {
  if (value.length > 8192 || hasAsciiControl(value)) return;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url : undefined;
  } catch {
    return;
  }
}

// OSC 8 links use xterm's built-in provider. This additional provider handles
// plain web addresses using public buffer APIs, including soft-wrapped lines.
// Work is bounded and runs on pointer lookup, never for every output chunk.
export function attachTerminalWebLinks(terminal: Terminal, handler: ILinkHandler): IDisposable {
  return terminal.registerLinkProvider({
    provideLinks(lineNumber, callback) {
      const buffer = terminal.buffer.active;
      const row = lineNumber - 1;
      if (!buffer.getLine(row)) {
        callback(undefined);
        return;
      }
      let first = row,
        last = row;
      while (first > 0 && buffer.getLine(first)?.isWrapped && row - first < 32) first--;
      while (buffer.getLine(last + 1)?.isWrapped && last - first < 32) last++;
      if (buffer.getLine(first)?.isWrapped || buffer.getLine(last + 1)?.isWrapped) {
        callback(undefined);
        return;
      }
      const positions: Array<{ x: number; y: number; end: number }> = [];
      let text = "";
      for (let y = first; y <= last; y++) {
        const line = buffer.getLine(y);
        if (!line) break;
        for (let x = 0; x < terminal.cols; x++) {
          const cell = line.getCell(x);
          if (!cell || cell.getWidth() === 0) continue;
          const chars = cell.getChars();
          // A wide character can leave an empty padding cell just before its
          // wrapped continuation. It is not a space inside the URL.
          if (
            !chars &&
            x === terminal.cols - 1 &&
            y < last &&
            buffer
              .getLine(y + 1)
              ?.getCell(0)
              ?.getWidth() === 2
          )
            continue;
          const content = chars || " ";
          if (text.length + content.length > 16384) {
            callback(undefined);
            return;
          }
          for (let index = 0; index < content.length; index++)
            positions.push({ x: x + 1, y: y + 1, end: x + Math.max(1, cell.getWidth()) });
          text += content;
        }
      }
      const links: ILink[] = [];
      for (const match of text.matchAll(/https?:\/\/[^\s<>"'`]+/giu)) {
        const value = trimUrlPunctuation(match[0]);
        if (!terminalWebUrl(value)) continue;
        const matchIndex = match.index;
        if (matchIndex === undefined) continue;
        const start = positions[matchIndex],
          end = positions[matchIndex + value.length - 1];
        if (!start || !end || start.y > lineNumber || end.y < lineNumber) continue;
        const range = { start: { x: start.x, y: start.y }, end: { x: end.end, y: end.y } };
        links.push({
          text: value,
          range,
          activate: (event, uri) => handler.activate(event, uri, range),
          hover: (event, uri) => handler.hover?.(event, uri, range),
        });
      }
      callback(links.length ? links : undefined);
    },
  });
}

function trimUrlPunctuation(value: string): string {
  const pairs: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
  const counts: Record<string, number> = {};
  for (const char of value) if (/[()[\]{}]/.test(char)) counts[char] = (counts[char] ?? 0) + 1;
  let end = value.length;
  while (end > 0) {
    const char = value[end - 1];
    if (char === undefined) break;
    const opener = pairs[char];
    if (/[.,;:!?。，；：！？]/u.test(char)) end--;
    else if (opener && (counts[char] ?? 0) > (counts[opener] ?? 0)) {
      counts[char] = (counts[char] ?? 0) - 1;
      end--;
    } else break;
  }
  return value.slice(0, end);
}
