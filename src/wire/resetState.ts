// Reset-all webview-state handshake (VS Code chat webview). The host posts
// RESET_CLEAR_STATE_FRAME; the webview bootstrap calls setState(undefined) and
// answers with RESET_STATE_CLEARED_COMMAND carrying the same nonce. Neutral:
// no DOM, no vscode, no node imports.

export const RESET_CLEAR_STATE_FRAME = "reset/clear-state";
export const RESET_STATE_CLEARED_COMMAND = "reset/state-cleared";

export type ResetClearStateFrame = { t: typeof RESET_CLEAR_STATE_FRAME; nonce: string };

export type WebviewStateClearResult = "cleared" | "unavailable" | "timeout";

export function isResetClearStateFrame(value: unknown): value is ResetClearStateFrame {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return v.t === RESET_CLEAR_STATE_FRAME && typeof v.nonce === "string";
}
