// For Workbench diagnostics only. Never filter PTY data, patches, or CLI input.
export function redactSensitiveText(value: string, token = process.env.AGENT_WORKBENCH_TOKEN): string {
  if (!value) return value;
  const text = value
    .replace(/\b[a-z][a-z\d+.-]{0,31}:\/\/[^\s/?#]+/gi, authority => {
      const at = authority.lastIndexOf("@");
      return at < 0 ? authority : authority.slice(0, authority.indexOf("://") + 3) + "[redacted]" + authority.slice(at);
    })
    .replace(/(\b(?:Bearer|Basic)[ \t]+)[\w.+/=-]+/gi, "$1[redacted]")
    .replace(/(\b(?:[\w-]{0,48}[_-])?(?:token|password|secret|api[_-]?key)["']?[ \t]*[:=][ \t]*)(?:"(?:\\.|[^"\\\r\n])*"|'[^'\r\n]*'|[^\s"'&,;#}]+)/gi, "$1[redacted]");
  return token ? text.replaceAll(token, "[redacted]") : text;
}
