// Public entry for the message bar: the bar core lives in messageBar.ts and
// the layered handle in messageBarHandle.ts. Re-exported here so existing
// importers and tests keep one stable module path.

export { RECENT_CAP, TINT_MS, createMessageBar } from "./messageBar.js";
export type { MessageBar, MessageBarOptions } from "./messageBar.js";
export { createMessageBarHandle } from "./messageBarHandle.js";
export type { MessageBarHandle } from "./messageBarHandle.js";
