// Inspect the whole request, including wrappers, pipelines and later shell
// commands. Prefer a manual prompt to missing a restricted operation. This
// is a text filter, not a shell, and never expands variables or runs code.
export function allowsAutoYes(command: string): boolean {
  const text = command
    .replace(/\\\r?\n/g, "")
    .replace(/['"\\]/g, "")
    .replace(/\$(?:IFS\b|\{IFS\})/g, " ");

  // Include absolute paths, sudo/env, xargs, find -exec and shell snippets.
  if (/\b(?:rm|rmdir|unlink|git-commit|git-push)(?:\.exe)?\b/i.test(text) || /(?:^|\s)-delete\b/.test(text)) return false;
  if (/\bgit\b/i.test(text)) {
    if (/\b(?:commit|push)\b/i.test(text) || /\bgit(?:\.exe)?\s+[$`]/i.test(text)) return false;
    if (/\b(?:branch|tag)\b/.test(text) && /\s(?:-[dD]|--delete)\b/.test(text)) return false;
  }

  if (/\bcurl\b/i.test(text)) {
    // POST can be implicit. Check combined short flags as well as long
    // options, and defer config files or a computed request method.
    if (/\bPOST\b/i.test(text) || /(?:^|\s)--(?:data|form|json|config|upload-file)/.test(text)) return false;
    if (/(?:^|\s)-[a-zA-WYZ0-9]*[dFKT]/.test(text)) return false;
    if (/(?:^|\s)(?:-[a-zA-Z0-9]*X|--request)(?![=\s]*(?:GET|HEAD|OPTIONS)\b)/.test(text)) return false;
  }
  return true;
}
