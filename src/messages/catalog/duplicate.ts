// Part of the message catalog: Clone and duplicate.

import type { Catalog } from "../catalogShape.js";

export const DUPLICATE_CATALOG: Pick<Catalog,
  | "clone.used"
  | "clone.expired"
  | "duplicate.opening"
  | "duplicate.blocked"
  | "duplicate.opened"
  | "duplicate.retry"
  | "duplicate.expired"
  | "duplicate.failed"
> = {
  // --- clone and duplicate ---
  "clone.used": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: () => "This duplicate request was already used. Nothing was copied.",
  },
  "clone.expired": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: () => "The duplicate request expired. Duplicate the tab again from the original tab.",
  },
  "duplicate.opening": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "Opening a duplicate tab…",
  },
  "duplicate.blocked": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: () => "Could not open a new tab. Allow pop-ups for this site, then try again.",
  },
  "duplicate.opened": {
    severity: "success", lifetime: "transient", dismissible: true,
    text: () => "Opened a duplicate tab.",
  },
  "duplicate.retry": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: () => "Could not duplicate this tab. Try again.",
  },
  "duplicate.expired": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: () => "The duplicate request expired. Try again.",
  },
  "duplicate.failed": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: ({ reason }) => `Could not duplicate this tab: ${reason}.`,
  },
};
