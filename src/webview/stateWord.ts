// Shared chat state-word predicates for the webview and browser bundles.
// Callers lower-case first; trimming differs per surface, so these predicates
// normalise nothing. The groups overlap (a word can start with "sign" and end
// with "failed"); each surface keeps its own check order and output vocabulary.

/** Bad group: exact `crashed`/`error`, any `crash*`, any `*failed`. */
export function isBadStateWord(w: string): boolean {
  return w === "crashed" || w === "error" || w.startsWith("crash") || w.endsWith("failed");
}

/** Warn group: `needs input`, `waiting`, `auth required`, `authenticating`, any `sign*`. */
export function isWarnStateWord(w: string): boolean {
  return w === "needs input" || w === "waiting" || w === "auth required" ||
    w === "authenticating" || w.startsWith("sign");
}
