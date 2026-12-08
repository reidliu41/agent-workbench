import type { Terminal } from "@xterm/headless";

// SerializeAddon restores mouse tracking but omits the coordinate encoding.
// Retain it separately so native fullscreen controls still work on reattach.
export function trackMouseEncoding(terminal: Terminal): () => string {
  let encoding: number | undefined;
  for (const final of ["h", "l"]) {
    terminal.parser.registerCsiHandler({ prefix: "?", final }, (params) => {
      for (const mode of params) {
        if (typeof mode !== "number" || ![1005, 1006, 1015, 1016].includes(mode)) continue;
        if (final === "h") encoding = mode;
        else if (encoding === mode) encoding = undefined;
      }
      return false;
    });
  }
  terminal.parser.registerEscHandler({ final: "c" }, () => { encoding = undefined; return false; });
  return () => encoding === undefined ? "" : `\x1b[?${encoding}h`;
}
