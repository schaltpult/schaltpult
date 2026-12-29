// Part of the message catalog: Files drawer, captured bodies and attachment/paste refusals (4F).

import type { Catalog } from "../catalogShape.js";
import { refusalSentence } from "../../files/refusalCopy.js";

export const FILES_CATALOG: Pick<Catalog,
  | "files.refused"
  | "captured.copy-failed"
  | "attachment.not-added"
  | "attachment.upload-cap"
  | "attachment.unknown"
> = {
  // --- files drawer, captured bodies and attachment/paste refusals (4F) ---
  "files.refused": {
    severity: "warning", lifetime: "transient", dismissible: true,
    text: ({ reason, request, path }) => refusalSentence(reason, request, path),
  },
  "captured.copy-failed": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    text: () => "Copy failed.",
  },
  "attachment.not-added": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    text: ({ kind, reason }) => `${kind === "file" ? "File" : "Image"} not attached: ${reason}`,
  },
  "attachment.upload-cap": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    // The rejected file/paste notice; the wrapper says which ingress it was.
    text: ({ kind, via, max }) =>
      `${kind === "file" ? "File" : "Image"} not attached: Only ${max} attachments per chat — the ${via === "pasted-image" ? "pasted image" : "file"} was not added.`,
  },
  "attachment.unknown": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    text: ({ count }) => count === 1
      ? "One attachment could not be found and was not sent."
      : `${count} attachments could not be found and were not sent.`,
  },
};
