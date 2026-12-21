// The files-drawer refusal copy (moved out of src/webapp/filesView.ts in 4F so
// the project message in the bar and the drawer's own state card share one
// definition). Pure: no DOM, no node, no vscode.

import { basename } from "../util/format.js";
import type { FilesRefusal } from "./contract.js";

export type FilesRefusalCopy = {
  heading?: string;
  body: string;
  action?: "refresh" | "show-hidden" | "projects";
};

export type FilesRefusalRequest = "list" | "read";

/** §7.3 exact copy. `name` is a basename only — never an outside path. */
export function refusalCopy(reason: FilesRefusal, request: FilesRefusalRequest, path: string | undefined): FilesRefusalCopy {
  const listed = request === "list";
  const name = path !== undefined && isWirePath(path) ? basename(path) : "The file";
  switch (reason) {
    case "missing":
      return listed
        ? { heading: "Folder not found", body: "This folder is no longer in the project.", action: "refresh" }
        : { heading: "File not found", body: `${name} is no longer in this project.`, action: "refresh" };
    case "unreadable":
    case "not-a-file":
      return listed
        ? { heading: "Folder not found", body: "This folder is no longer in the project.", action: "refresh" }
        : { heading: "Cannot read this file", body: "The file could not be read. It may have been removed or its permissions changed.", action: "refresh" };
    case "not-a-directory":
      return { heading: "Folder not found", body: "This folder is no longer in the project.", action: "refresh" };
    case "binary":
      return { heading: "Binary file", body: "This file is not shown because it contains binary data." };
    case "unsupported-encoding":
      return { heading: "Unsupported encoding", body: "This file is not valid UTF-8 text, so it is not shown." };
    case "too-large":
      return { heading: "File too large", body: "This file is larger than 1 MiB and is not shown." };
    case "too-many-lines":
      return { heading: "File too long", body: "This file has more than 20,000 lines and is not shown." };
    case "outside-project":
      return { heading: "Outside project", body: "This location is outside the selected project and cannot be opened." };
    case "unusable-location":
      return { heading: "Location unavailable", body: "That stored location is no longer available." };
    default:
      return { heading: "Files unavailable", body: "The server did not answer the file request. Try Refresh files.", action: "refresh" };
  }
}

/** The drawer's tree-note form: heading and body as one sentence. */
export function refusalSentence(reason: FilesRefusal, request: FilesRefusalRequest, path: string | undefined): string {
  const copy = refusalCopy(reason, request, path);
  return copy.heading === undefined ? copy.body : `${copy.heading}. ${copy.body}`;
}

/** The wire shape only (mirrors `isProjectRelativePath`): no absolute, drive, backslash or dot segment. */
function isWirePath(path: string): boolean {
  if (path === "" || path.length > 1024) return false;
  if (path.includes("\u0000") || path.includes("\\")) return false;
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path) || path.endsWith("/")) return false;
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}
