// Human labels for the negotiated protocol. The hosts' diagnostics/reports and
// the browser renderer share this wording; the import below is type-only, so
// the webview boundary gate never sees src/protocol in the browser bundle.

import type { NegotiatedProtocol } from "../domain/agentProtocol.js";

/** Explicit in every case: callers never infer v1 from an empty label. */
export function negotiatedProtocolLabel(info: NegotiatedProtocol): string {
  if (info.version === 2) return "ACP v2";
  return info.fellBackFromV2 ? "ACP v1 (fell back from v2)" : "ACP v1";
}
