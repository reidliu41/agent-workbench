import type { DirectoryBrowserEntry } from "@agent-workbench/protocol";

const windowsPath = (value: string) => /^[A-Za-z]:|^\\\\/.test(value);

export function directorySearch(
  input: string,
  base: string,
  home: string,
): { parent: string; prefix: string; target: string } {
  let value = input.trim();
  const homeInput = !value || value === "~";
  if (homeInput) value = home;
  else if (/^~[/\\]/.test(value)) value = home + value.slice(1);
  const windows = windowsPath(base) || windowsPath(home) || windowsPath(value);
  const separator = windows ? "\\" : "/";
  if (windows) {
    value = value.replaceAll("/", "\\");
    base = base.replaceAll("/", "\\");
  }
  if (windows && /^[A-Za-z]:$/.test(value)) value += separator;
  const dotPrefix = value.split(separator).at(-1) === ".";
  const directoryInput =
    homeInput || value.endsWith(separator) || /(?:^|[/\\])\.{1,2}$/.test(value);
  if (windows && value.startsWith("\\") && !value.startsWith("\\\\"))
    value = base.slice(0, 2) + value;
  const absolute = windows ? /^(?:[A-Za-z]:\\|\\\\)/.test(value) : value.startsWith("/");
  if (!absolute) value = base + separator + value;
  const root = windows
    ? (value.match(/^(?:[A-Za-z]:\\|\\\\[^\\]+\\[^\\]+(?:\\|$))/)?.[0] ?? "\\")
    : "/";
  const parts: string[] = [];
  for (const part of value.slice(root.length).split(separator)) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  const prefixRoot = root.endsWith(separator) ? root : root + separator;
  const target = parts.length ? prefixRoot + parts.join(separator) : prefixRoot;
  if (dotPrefix) {
    return {
      parent: target,
      prefix: ".",
      target: `${target}${target.endsWith(separator) ? "" : separator}.`,
    };
  }
  if (directoryInput || !parts.length) return { parent: target, prefix: "", target };
  const prefix = parts.pop() ?? "";
  return { parent: parts.length ? prefixRoot + parts.join(separator) : prefixRoot, prefix, target };
}

export function sameDirectoryPath(left: string, right: string): boolean {
  const windows = windowsPath(left) || windowsPath(right);
  const normalize = (value: string) =>
    windows
      ? value.replaceAll("/", "\\").replace(/\\+$/, "").toLowerCase()
      : value.replace(/\/+$/, "");
  return normalize(left) === normalize(right);
}

export function matchingDirectories(
  entries: DirectoryBrowserEntry[],
  prefix: string,
  showHidden: boolean,
): DirectoryBrowserEntry[] {
  const visible = entries.filter((entry) => showHidden || !entry.hidden);
  if (!prefix) return visible;
  const folded = prefix.toLocaleLowerCase();
  const matches = visible.filter((entry) => entry.name.toLocaleLowerCase().startsWith(folded));
  const exact = matches.filter((entry) => entry.name === prefix);
  return exact.length ? exact : matches;
}
