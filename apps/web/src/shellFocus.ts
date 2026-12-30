// Layout is shared by the session host. Focus belongs to this browser tab.
const recent = new Map<string, string>();
export function lastShell(taskId: string): string | undefined {
  if (recent.has(taskId)) return recent.get(taskId);
  try {
    return sessionStorage.getItem(`aw.shell.focus.${taskId}`) ?? undefined;
  } catch {
    return undefined;
  }
}

export function rememberShell(taskId: string, id?: string): void {
  if (recent.get(taskId) === id && id) return;
  if (id) recent.set(taskId, id);
  else recent.delete(taskId);
  try {
    if (id) sessionStorage.setItem(`aw.shell.focus.${taskId}`, id);
    else sessionStorage.removeItem(`aw.shell.focus.${taskId}`);
  } catch {
    /* In-memory focus still works when storage is disabled. */
  }
}
