// Part of the message catalog: Other tabs (cross-tab notices and tab handover frames).

import type { Catalog } from "../catalogShape.js";

export const TABS_CATALOG: Pick<Catalog,
  | "tab.created"
  | "tab.renamed"
  | "tab.answered"
  | "tab.stopped"
  | "tab.superseded"
  | "tab.evicted"
  | "tab.stale"
  | "tab.ended-while-away"
  | "tab.ended-with-title"
> = {
  // --- other tabs (cross-tab notices and tab handover frames) ---
  "tab.created": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ title }) => `Created in another tab: ${title}.`,
  },
  "tab.renamed": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ title }) => `Renamed in another tab: ${title}.`,
  },
  "tab.answered": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ title }) => `Answered in another tab: ${title}.`,
  },
  "tab.stopped": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ title }) => `Stopped in another tab: ${title}.`,
  },
  "tab.superseded": {
    severity: "warning", lifetime: "sticky", dismissible: false,
    text: () => "Read-only: a newer connection took over this tab.",
  },
  "tab.evicted": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "This tab's saved context was released. The view starts fresh.",
  },
  "tab.stale": {
    severity: "error", lifetime: "sticky", dismissible: false, needsAction: true,
    text: () => "This conversation could not be refreshed. Reload the page to continue.",
  },
  "tab.ended-while-away": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "The selected conversation ended while this tab was away.",
  },
  "tab.ended-with-title": {
    severity: "info", lifetime: "sticky", dismissible: true,
    text: ({ title }) => `The conversation ended while this tab was away: ${title}.`,
  },
};
