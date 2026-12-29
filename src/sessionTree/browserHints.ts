// Browser-only (and its native counterpart) session-tree presentation facts.
// Keeps every browser-conditional description, hint extra and tooltip sentence
// out of the pure tree model: the model selects one view once.

/** Extra fields attached to a hint row by the selected view. */
export type HintExtras = {
  readonly hintKind?: string;
  readonly description?: string;
};

export type HintKind =
  | "loading"
  | "error"
  | "pageError"
  | "auth"
  | "live-empty"
  | "load-more"
  | "consent"
  | "unavailable"
  | "cold";

const BROWSER_HINT_EXTRAS: Record<HintKind, HintExtras> = {
  loading: { hintKind: "loading" },
  error: { hintKind: "error", description: "Retry to load this agent's sessions." },
  pageError: { hintKind: "pageError", description: "The sessions already shown are unchanged. Retry to continue." },
  auth: { hintKind: "auth", description: "Sign in to list this agent's history." },
  "live-empty": { hintKind: "live-empty" },
  "load-more": { hintKind: "load-more" },
  consent: { hintKind: "consent" },
  unavailable: { hintKind: "unavailable", description: "This agent does not advertise session listing or reopening." },
  cold: { hintKind: "cold", description: "Saved sessions appear here after an agent conversation." },
};

export const PAGE_ERROR_LABEL = "Couldn't load more";
const METHOD_DESCRIPTION_FALLBACK = "Sign in with this method.";
const TERMINAL_METHOD_DESCRIPTION = "Terminal sign-in — run this method outside the browser.";
const CONSENT_NO_ROWS_DESCRIPTION = "No local sessions for this folder yet.";
const UNKNOWN_REOPEN_LIMITATION =
  "\nReopening needs this agent's capabilities, which are not known yet. Start a conversation with it once.";
const NATIVE_AGENT_TOOLTIP_EXTRA = "\nRight-click to change the history folder";

function methodDescription(description: string | undefined): string {
  return description !== undefined && description.length > 0
    ? description
    : METHOD_DESCRIPTION_FALLBACK;
}

export type SessionTreeView = {
  readonly browser: boolean;
  hintExtras(kind: HintKind): HintExtras;
  /** Description of the consent leaf when no saved local rows precede it. */
  readonly consentNoRowsDescription: string | undefined;
  /** Label of the trailing retry leaf after accumulated live rows. */
  readonly pageErrorLabel: string;
  /** Keep accumulated live rows and append a retry leaf on a page error. */
  readonly pageErrorKeepsRows: boolean;
  /** Render one auth row per advertised sign-in method. */
  readonly authMethodRows: boolean;
  readonly terminalMethodDescription: string;
  methodDescription(description: string | undefined): string;
  /** Tooltip sentence for an unknown reopen-capability record ("" = none). */
  readonly unknownReopenLimitation: string;
  /** Extra agent-row tooltip sentence (native folder-picker hint). */
  readonly agentTooltipExtra: string;
  /** Ask for consent up front when capabilities are unknown. */
  readonly askConsentOnUnknown: boolean;
  /** A consent leaf keeps saved local rows visible above it. */
  readonly consentKeepsLocalRows: boolean;
  /** An unavailable leaf keeps saved local rows visible instead. */
  readonly unavailableKeepsLocalRows: boolean;
  agentDescription(executable: string | undefined, shortHistoryCwd: string | undefined): string | undefined;
};

export const NATIVE_SESSION_TREE_VIEW: SessionTreeView = {
  browser: false,
  hintExtras: () => ({}),
  consentNoRowsDescription: undefined,
  pageErrorLabel: PAGE_ERROR_LABEL,
  pageErrorKeepsRows: false,
  authMethodRows: false,
  terminalMethodDescription: TERMINAL_METHOD_DESCRIPTION,
  methodDescription,
  unknownReopenLimitation: "",
  agentTooltipExtra: NATIVE_AGENT_TOOLTIP_EXTRA,
  askConsentOnUnknown: false,
  consentKeepsLocalRows: false,
  unavailableKeepsLocalRows: false,
  agentDescription: (_executable, shortHistoryCwd) => shortHistoryCwd,
};

export const BROWSER_SESSION_TREE_VIEW: SessionTreeView = {
  browser: true,
  hintExtras: (kind) => BROWSER_HINT_EXTRAS[kind],
  consentNoRowsDescription: CONSENT_NO_ROWS_DESCRIPTION,
  pageErrorLabel: PAGE_ERROR_LABEL,
  pageErrorKeepsRows: true,
  authMethodRows: true,
  terminalMethodDescription: TERMINAL_METHOD_DESCRIPTION,
  methodDescription,
  unknownReopenLimitation: UNKNOWN_REOPEN_LIMITATION,
  agentTooltipExtra: "",
  askConsentOnUnknown: true,
  consentKeepsLocalRows: true,
  unavailableKeepsLocalRows: true,
  agentDescription: (executable, shortHistoryCwd) => executable ?? shortHistoryCwd,
};
