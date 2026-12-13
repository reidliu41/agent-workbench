export const SEARCH_QUERY_LIMIT = 256;

/** Literal, case-insensitive keywords; every keyword must match somewhere. */
export function searchTerms(query: string): string[] {
  return [...new Set(query.trim().toLowerCase().split(/\s+/u).filter(Boolean))];
}

export function matchesSearch(text: string, terms: readonly string[]): boolean {
  return terms.every((term) => text.includes(term));
}

