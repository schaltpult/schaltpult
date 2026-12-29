// Part of the message catalog: Timeline records and form-section pointers (src/messages/legacyMessages.ts).

import type { Catalog } from "../catalogShape.js";

export const SECTIONS_CATALOG: Pick<Catalog,
  | "timeline.record"
  | "section.delivery"
  | "section.rejected-work"
  | "section.failed-work"
> = {
  // --- timeline records and form-section pointers (src/messages/legacyMessages.ts) ---
  // A toned timeline row carries its own sentence; the bar entry takes the row's tone.
  "timeline.record": {
    severity: "error", lifetime: "record", dismissible: true,
    text: ({ text }) => text,
  },
  // The web app's form sections stay forms; the bar points at each one with "Go to".
  // Pointers only: at info they never keep a newer status sentence off the line.
  "section.delivery": {
    severity: "info", lifetime: "sticky", dismissible: false,
    text: () => "Delivery",
  },
  "section.rejected-work": {
    severity: "info", lifetime: "sticky", dismissible: false,
    text: () => "Not sent",
  },
  "section.failed-work": {
    severity: "info", lifetime: "sticky", dismissible: false,
    text: () => "Failed to send",
  },
};
