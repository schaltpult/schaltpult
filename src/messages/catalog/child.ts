// Part of the message catalog: Browser-only host notices for subagent targets.

import type { Catalog } from "../catalogShape.js";

export const CHILD_CATALOG: Pick<Catalog,
  | "child.stale-action"
  | "child.target-refused"
  | "child.cancel-send-failed"
  | "child.partial-invalidated"
> = {
  // --- child notices ---
  "child.stale-action": {
    severity: "warning", lifetime: "transient", dismissible: true,
    text: () => "That action is no longer available for this subagent. Open an ancestor to continue.",
  },
  "child.target-refused": {
    severity: "warning", lifetime: "transient", dismissible: true,
    text: () => "This action is not available for a subagent.",
  },
  "child.cancel-send-failed": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: () => "Could not request cancellation. No outcome was reported; you can try again while work is still active.",
  },
  "child.partial-invalidated": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "This request was answered in another tab. The form here is no longer valid.",
  },
};
