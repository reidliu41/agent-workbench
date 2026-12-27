import { randomBytes } from "node:crypto";

// Each gateway owns its own short-lived tickets. A reconnect always obtains
// a fresh ticket, including across a managed gateway reload.
export function socketTickets(clock = () => performance.now()) {
  const pending = new Map<string, { target: string; expires: number }>();
  return {
    issue(target: unknown): string | undefined {
      if (typeof target !== "string" || target.length > 1024 ||
          !/^\/ws(?:\?(?:activity=1|mobile=1(?:&shellOnly=1)?|shellOnly=1)|\/voice|\/(?:mix|side-chat)\/[^/?#\s]+)?$/.test(target)) return;
      const now = clock();
      // Entries expire in insertion order. No timer on an idle gateway.
      for (const [id, item] of pending) {
        if (item.expires > now && pending.size < 256) break;
        pending.delete(id);
      }
      const ticket = randomBytes(24).toString("base64url");
      pending.set(ticket, { target, expires: now + 15_000 });
      return ticket;
    },
    consume(target: string, protocols: string): boolean {
      // ws selects the first offered protocol and only echoes "aw.v1".
      const ticket = /^aw\.v1,\s*aw\.ticket\.([A-Za-z0-9_-]{32})$/.exec(protocols)?.[1];
      if (!ticket) return false;
      const entry = pending.get(ticket);
      pending.delete(ticket);
      return !!entry && entry.expires > clock() && entry.target === target;
    },
  };
}
