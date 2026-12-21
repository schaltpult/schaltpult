// Host tool-action adapters. Bounded ids and
// authoritative stored items go in; read-only location/diff/clipboard ports
// produce explicit results. The adapter has no permission or RPC authority —
// the location service behind the injected opener keeps its token-rollback
// ownership (see locationContentProvider.ts).

import type { ToolItem } from "../timeline/types.js";
import { parseGitPatch } from "../timeline/gitPatch.js";
import { reverseApplyFile } from "../timeline/reverseApply.js";
import type { Log } from "../util/log.js";
import { capturedRawRequest } from "../application/toolBodies.js";
import { basename } from "../util/format.js";

export type ToolActionPorts = {
  /** Pure path-family resolver (host-independent Windows/POSIX). */
  resolvePath(path: string, cwd: string): string | undefined;
  /** Existence probe (host fs). Absent = skip the check and let the opener
   * surface its own error. */
  pathExists?(resolvedPath: string): boolean;
  /** Editor reveal adapter (undefined = not configured). */
  openLocation?(path: string, line?: number, agentReportedPath?: string): Promise<void>;
  /** Read-only captured-text diff adapter. */
  openDiff?(title: string, oldText: string | null, newText: string): Promise<void>;
  /** Read the file a v2 patch applies to. Absent = node fs. */
  readTextFile?(path: string): Promise<string>;
  /** Host clipboard for capped raw content. */
  copyText?(text: string): Promise<void>;
  log: Log;
};

export type OpenLocationOutcome =
  | { status: "opened"; path: string }
  /** Every failure becomes an inline open-location-result notice upstream. */
  | { status: "failed"; path: string; reason: string };

type ReviewDiffOutcome =
  | { status: "opened" }
  | { status: "ignored" }
  | { status: "no-adapter" }
  | { status: "failed"; reason: string };

type CopyRawOutcome =
  | { status: "copied" }
  | { status: "missing" }
  | { status: "ignored" }
  | { status: "no-adapter" }
  | { status: "failed"; reason: string };

const REVIEW_FILE_CAP = 10 * 1024 * 1024;

/** Short native diff tab title: file basename plus what the diff shows. Both
 * review paths present the agent's edit (the v2 path reconstructs the
 * pre-edit side by reverse-applying the patch to the on-disk file). */
function diffTitle(path: string): string {
  return `${basename(path)} (agent edit)`;
}

async function readUtf8(path: string): Promise<string> {
  const { readFile, stat } = await import("node:fs/promises");
  // The path is agent-supplied: never read a device, pipe or huge file.
  const info = await stat(path);
  if (!info.isFile() || info.size > REVIEW_FILE_CAP) throw new Error("not a reviewable file");
  return readFile(path, "utf8");
}

export function createToolActions(ports: ToolActionPorts) {
  /** Offer a native diff only when one modify patch reverse-applies
   *  to the file on disk exactly. Anything else is silently not offered. */
  async function reviewPatchDiff(diff: NonNullable<ToolItem["diffs"]>[number]): Promise<ReviewDiffOutcome> {
    if (diff.patchTruncated === true || diff.patchInvalid === true || typeof diff.patchText !== "string") {
      ports.log.warn("panel: review diff ignored — the v2 patch is missing, malformed or truncated");
      return { status: "ignored" };
    }
    const parsed = parseGitPatch(diff.patchText);
    if (!parsed.ok) {
      ports.log.warn(`panel: review diff ignored — ${parsed.reason}`);
      return { status: "ignored" };
    }
    if (parsed.files.length !== 1 || parsed.files[0]!.operation !== "modify") {
      ports.log.warn("panel: review diff ignored — only a single v2 modify diff can be rebuilt");
      return { status: "ignored" };
    }
    const changes = diff.changes ?? [];
    if (changes.length !== 1 || changes[0]?.operation !== "modify") {
      ports.log.warn("panel: review diff ignored — the change list is not a single modify");
      return { status: "ignored" };
    }
    if (ports.openDiff === undefined) return { status: "no-adapter" };
    const file = parsed.files[0]!;
    let newText: string;
    try {
      newText = await (ports.readTextFile ?? readUtf8)(file.path);
    } catch (error) {
      const reason = String((error as Error)?.message ?? error);
      ports.log.error(`panel: review diff failed to read the file: ${reason}`);
      return { status: "failed", reason };
    }
    const reversed = reverseApplyFile(file, newText);
    if (!reversed.ok) {
      ports.log.warn(`panel: review diff not offered — reverse apply refused: ${reversed.reason}`);
      return { status: "ignored" };
    }
    try {
      await ports.openDiff(diffTitle(file.path), reversed.oldText, newText);
    } catch (error) {
      const reason = String((error as Error)?.message ?? error);
      ports.log.error(`panel: review diff failed: ${reason}`);
      return { status: "failed", reason };
    }
    return { status: "opened" };
  }

  return {
    /** Host-resolved read-only open. The path comes ONLY from
     * host-captured state; the intent's bounded ids never carry paths. */
    async openLocation(input: {
      chatId: string;
      /** Tool-call or interaction id the location was captured under. */
      key: string;
      locationIndex: number;
      location: { path: string; line?: number } | undefined;
      cwd: string | undefined;
    }): Promise<OpenLocationOutcome> {
      const { key, locationIndex, location, cwd } = input;
      const fail = (path: string, reason: string, level: "warn" | "error" = "warn"): OpenLocationOutcome => {
        const line = `panel: open-location rejected — ${reason} (${path})`;
        if (level === "error") ports.log.error(line);
        else ports.log.warn(line);
        return { status: "failed", path, reason };
      };
      if (location === undefined) {
        ports.log.warn(
          `panel: open-location ignored — location ${locationIndex} of ${key} is not stored`,
        );
        return fail("(unknown)", "location is not stored");
      }
      if (typeof cwd !== "string" || cwd === "") {
        return fail(location.path, "session cwd unavailable");
      }
      const resolved = ports.resolvePath(location.path, cwd);
      if (resolved === undefined) {
        ports.log.warn(`panel: open-location ignored — path of ${key} is empty or unusable`);
        return fail(location.path, "path is empty or unusable");
      }
      if (ports.openLocation === undefined) {
        ports.log.warn("panel: open-location ignored — no openLocation adapter configured");
        return fail(resolved, "no openLocation adapter configured");
      }
      // A nonexistent resolved path must fail HERE with both strings on
      // record — handing VS Code a phantom URI surfaces only its generic
      // "nonexistent file" dialog and destroys the evidence trail.
      if (ports.pathExists !== undefined && !ports.pathExists(resolved)) {
        return fail(
          resolved,
          `location path does not exist — agent-reported: ${location.path}; resolved: ${resolved}`,
        );
      }
      // The intent log fires only for a real attempted open — after
      // all early-return checks.
      ports.log.debug(
        `panel: tool/open-location chat=${input.chatId} ${key} path=${resolved} line=${location.line ?? ""}`,
      );
      try {
        await ports.openLocation(resolved, location.line, location.path);
      } catch (error) {
        return fail(resolved, String((error as Error)?.message ?? error), "error");
      }
      return { status: "opened", path: resolved };
    },

    /** The captured text never crossed the webview boundary; the
     * diff opens from host memory. Truncated bodies are refused. v2 patches
     * need the file on disk and an exact reverse application. */
    async reviewDiff(
      item: ToolItem | undefined,
      diffIndex: number,
    ): Promise<ReviewDiffOutcome> {
      const diff = item?.diffs?.[diffIndex];
      if (diff?.changes !== undefined) {
        return reviewPatchDiff(diff);
      }
      if (!diff || diff.oldTruncated || diff.newTruncated) {
        ports.log.warn(
          `panel: review diff ignored — diff ${diffIndex} of ${item?.toolCallId ?? "unknown"} is missing or truncated`,
        );
        return { status: "ignored" };
      }
      if (ports.openDiff === undefined) return { status: "no-adapter" };
      try {
        await ports.openDiff(diffTitle(diff.path), diff.oldText, diff.newText);
      } catch (error) {
        const reason = String((error as Error)?.message ?? error);
        ports.log.error(`panel: review diff failed: ${reason}`);
        return { status: "failed", reason };
      }
      return { status: "opened" };
    },

    /** Raw content is already capped at capture (100 KB); copy serves the
     * stored value only. */
    async copyRaw(
      item: ToolItem | undefined,
      field: "input" | "output",
    ): Promise<CopyRawOutcome> {
      const request = capturedRawRequest(item, field);
      if (!request.ok) {
        if (request.reason === "truncated") {
          ports.log.warn(`panel: copy raw ignored — the ${field} of ${item?.toolCallId ?? "unknown"} is truncated`);
          return { status: "ignored" };
        }
        return { status: "missing" };
      }
      if (ports.copyText === undefined) return { status: "no-adapter" };
      try {
        await ports.copyText(request.text);
      } catch (error) {
        const reason = String((error as Error)?.message ?? error);
        ports.log.error(`panel: copy raw failed: ${reason}`);
        return { status: "failed", reason };
      }
      return { status: "copied" };
    },
  };
}
