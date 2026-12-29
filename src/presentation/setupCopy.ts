// Copy of the setup views (launcher hint and consent argv summary). Pure
// string data shared by the webview's setup views.

export const LAUNCHER_HINT = "Runs locally in the selected folder; first use asks for approval.";

/** Locked consent argv copy — `{n}` is the argument count. */
export const CONSENT_ARGV_SUMMARY = "Show launch arguments ({n})";
export const CONSENT_ARGV_CAPTION = "Consent covers this exact command and these arguments.";
export const CONSENT_ARGV_EMPTY = "No arguments";
/** An absent/malformed `args` field is not the zero-argument case —
 * the summary drops the count and the body states the gap neutrally. */
export const CONSENT_ARGV_SUMMARY_UNCOUNTED = "Show launch arguments";
export const CONSENT_ARGV_UNAVAILABLE = "Arguments unavailable";
