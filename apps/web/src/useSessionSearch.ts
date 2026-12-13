import { useDeferredValue, useMemo } from "react";
import { matchesSearch, searchTerms } from "@agent-workbench/protocol";
import type { NativeCliSession } from "@agent-workbench/protocol";

/** Search only data already returned by the catalog; never load transcript files. */
export function useSessionSearch(sessions: NativeCliSession[], query: string): NativeCliSession[] {
  const terms = useMemo(() => searchTerms(query), [query]), deferredTerms = useDeferredValue(terms);
  const index = useMemo(() => sessions.map((session) => ({ session,
    text: [session.displayName, session.originalDisplayName ?? "", session.cwd, session.id, session.firstUserMessage, session.summary ?? ""].join("\n").toLowerCase() })), [sessions]);
  return useMemo(() => index.filter((entry) => matchesSearch(entry.text, deferredTerms)).map((entry) => entry.session), [index, deferredTerms]);
}
