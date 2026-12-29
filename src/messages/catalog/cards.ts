// Part of the message catalog: Card headlines the host raises beside the cards (4D).

import type { Catalog } from "../catalogShape.js";

export const CARDS_CATALOG: Pick<Catalog,
  | "restart.confirm"
  | "auth.card"
  | "auth.signed-out"
  | "auth.sign-out-failed"
  | "child.recovery"
> = {
  // --- card headlines the host raises beside the cards (4D) ---
  // The armed Restart confirmation (the card and its bar entry say the same).
  "restart.confirm": {
    severity: "warning", lifetime: "sticky", dismissible: false,
    text: ({ agent, cwd }) => `Restart ${agent} in ${cwd}? The running turn stops immediately.`,
  },
  // The sign-in card's headline per flow state (src/webview/authCard.ts); `none` shows no card.
  "auth.card": {
    severity: "warning", lifetime: "sticky", dismissible: false, needsAction: true,
    text: ({ state, failure }) => {
      switch (state) {
        case "none": return "";
        case "terminal-waiting": return "Waiting for sign-in in the terminal…";
        case "dismissed": return "Sign-in required.";
        case "waiting-pick": return "Sign-in required. Choose a method:";
        case "agent-running": return "Authenticating…";
        case "manual-waiting": return "Manual sign-in required.";
        case "setup-failed": return "Could not start sign-in. Retry sign-in or cancel.";
        case "auth-failed": return failure === "establishment-failed" ? "Establishment did not complete." : "Sign-in did not complete.";
      }
    },
  },
  "auth.signed-out": {
    severity: "success", lifetime: "transient", dismissible: true,
    text: () => "Signed out of the agent.",
  },
  "auth.sign-out-failed": {
    severity: "error", lifetime: "record", dismissible: true,
    text: ({ reason }) => `Could not sign out: ${reason}.`,
  },
  // The host composes the whole sentence of a subagent's recovery banner (src/host/childRecoveryCopy.ts).
  "child.recovery": {
    severity: "info", lifetime: "sticky", dismissible: false,
    text: ({ text }) => text,
  },
};
