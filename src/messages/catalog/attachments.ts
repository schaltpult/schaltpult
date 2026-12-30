// Part of the message catalog: Attachments (src/webapp/uploadCopy.ts, src/webview/attachmentChips.ts).

import type { Catalog } from "../catalogShape.js";
import { COMMAND_COPY } from "../../presentation/commandCopy.js";

const RESTART_UNAVAILABLE = "Attachment bytes are unavailable after the server restarted. Re-add the file to send it.";

export const ATTACHMENTS_CATALOG: Pick<Catalog,
  | "send.whole-refusal"
  | "attachment.uri-only"
  | "attachment.restart-unavailable"
  | "send.restart-unavailable"
  | "attachment.snapshot-unavailable"
  | "attachment.bytes-unavailable"
  | "attachment.stop-bytes-unavailable"
> = {
  // --- attachments (src/webapp/uploadCopy.ts, src/webview/attachmentChips.ts) ---
  "send.whole-refusal": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: () =>
      "This message could not be sent: an attachment can't be represented for this agent. Your text, attachments and files are still here. Remove or replace the attachment, then send again.",
  },
  "attachment.uri-only": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    text: () =>
      `Image not attached: file paths copied from a file manager can't be attached here. Choose the file again with ${COMMAND_COPY["transcript.attachFiles"].label}.`,
  },
  "attachment.restart-unavailable": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    text: () => RESTART_UNAVAILABLE,
  },
  // The same sentence when it refused a whole send: an error, as before 4C.
  "send.restart-unavailable": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: () => RESTART_UNAVAILABLE,
  },
  "attachment.snapshot-unavailable": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    text: () => "Bytes are unavailable on this connection. Remove the attachment or re-add the file.",
  },
  "attachment.bytes-unavailable": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    text: () =>
      "This attachment's bytes are unavailable. The message is still in Failed to send; re-add the file before sending.",
  },
  "attachment.stop-bytes-unavailable": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    text: () =>
      "This stopped draft has attachments that cannot be recovered here. Discard the stopped work to remove them, or re-add the files after recovering.",
  },
};
