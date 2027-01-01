export const SESSION_UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const OPENCODE_SESSION_ID = /^ses_[a-zA-Z0-9]{1,128}$/;

// Internal task IDs and older adapters can use non-UUID identifiers. They must
// still be one filename component and cannot look like CLI options.
const localId = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,511}$/;

export function assertSessionId(id: unknown, backend?: string): asserts id is string {
  const format = backend === "codex" || backend === "claude" ? SESSION_UUID
    : backend === "opencode" ? OPENCODE_SESSION_ID : localId;
  if (typeof id !== "string" || !format.test(id)) throw new Error("Invalid session ID.");
}
