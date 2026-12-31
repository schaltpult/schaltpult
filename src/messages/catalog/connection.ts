// Part of the message catalog: Connection (src/webapp/main.ts).

import type { Catalog } from "../catalogShape.js";

export const CONNECTION_CATALOG: Pick<Catalog,
  | "connection.connecting"
  | "connection.not-authorized"
  | "connection.disconnected"
  | "connection.reconnecting"
  | "connection.unreachable"
  | "connection.page-other-build"
  | "connection.client-other-build"
> = {
  // --- connection (src/webapp/main.ts) ---
  "connection.connecting": {
    severity: "info", lifetime: "sticky", dismissible: false,
    text: () => "Connecting to the server…",
  },
  "connection.not-authorized": {
    severity: "error", lifetime: "sticky", dismissible: false, needsAction: true,
    text: () => "Not authorized",
  },
  "connection.disconnected": {
    severity: "warning", lifetime: "sticky", dismissible: false,
    text: () => "Disconnected",
  },
  "connection.reconnecting": {
    severity: "info", lifetime: "sticky", dismissible: false,
    text: () => "Reconnecting…",
  },
  "connection.unreachable": {
    severity: "warning", lifetime: "sticky", dismissible: false,
    text: () => "Server unreachable — retrying…",
  },
  "connection.page-other-build": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    text: () => "This page and the server come from different builds. Reload the page. If this message comes back, build or install Schaltpult again and restart the server.",
  },
  "connection.client-other-build": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    text: () => "This terminal client and the server come from different builds. Something may not work until both are the same: stop the server and start again, or update the older one.",
  },
};
