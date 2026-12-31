// Part of the message catalog: "Continue with another agent" (new chat with
// another agent, the conversation in its message box).

import type { Catalog } from "../catalogShape.js";
import { formatContinueLimit } from "../../domain/continueWith.js";

export const CONTINUE_WITH_CATALOG: Pick<Catalog,
  | "continue.no-messages"
  | "continue.same-agent"
  | "continue.failed"
  | "continue.draft-exists"
  | "continue.cut"
> = {
  "continue.no-messages": {
    severity: "warning", lifetime: "transient", dismissible: true,
    text: () => "This chat has no messages yet.",
  },
  "continue.same-agent": {
    severity: "warning", lifetime: "transient", dismissible: true,
    text: () => "Choose another agent.",
  },
  "continue.failed": {
    severity: "warning", lifetime: "transient", dismissible: true,
    text: ({ reason }) => `Could not start the new chat: ${reason}.`,
  },
  "continue.draft-exists": {
    severity: "warning", lifetime: "record", dismissible: true,
    text: ({ limit }) => `The conversation and your draft together are longer than the ${formatContinueLimit(limit)} character limit, so the conversation was not put into the message box.`,
  },
  "continue.cut": {
    severity: "warning", lifetime: "record", dismissible: true,
    text: ({ limit }) => `The conversation was longer than ${formatContinueLimit(limit)} characters, so its beginning was left out of the message.`,
  },
};
