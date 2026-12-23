// The filter of every pick list: each word of the query must occur somewhere.

export function filterTokens(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(token => token.length > 0);
}

/** Every token must occur in the joined fields, case-insensitively. */
export function matchesTokens(fields: readonly string[], tokens: readonly string[]): boolean {
  const hay = fields.join("\u0000").toLowerCase();
  return tokens.every(token => hay.includes(token));
}
