// 8E1: files, captured-body and tool handlers out of attachView. The
// moved bodies are the pre-extraction text; only closure access became
// `ctx.*`. `liveToolItem`, `toolItemIn`, `capturedOwner` and
// `resolveStoredLocation` move with their only callers; the refusal/captured
// notices come from refusalAnswers through the `refusals` port and
// `displayedChildIdFor` from ConnectionAccess. No module-scope mutable state.

import * as os from "node:os";
import path from "node:path";
import type { AuthorizedCommand } from "../authority/types.js";
import { cancelToolItem, locateToolLocation } from "../../application/chatCommands.js";
import type { CapturedBodyOwner, CapturedBodyStore, CapturedBodyText } from "../../host/capturedBodyStore.js";
import type { Failure } from "../../messages/failure.js";
import { filesRefusedFailure } from "../../messages/refusalMessages.js";
import { capturedDiffRequest, capturedRawRequest, type CapturedRefusalReason } from "../../application/toolBodies.js";
import type { ProjectFilesIo } from "../../files/projectFiles.js";
import { listProjectDirectory, readProjectFile } from "../../files/projectFiles.js";
import type { ProjectRuntimes } from "../projects.js";
import { liveChat } from "../liveChat.js";
import type { TimelineItem, ToolItem } from "../../timeline/types.js";
import type { HostMessage } from "../../wire/protocol.js";
import { MAX_FILE_LINE } from "../authority/payloads.js";
import { detectPathFamily, resolveAgentPath } from "../../util/pathFamily.js";
import { toWirePath } from "../../files/contract.js";
import type { ConnectionAccess } from "../connectionAccess.js";

import type { Log } from "../../util/log.js";
export const FILES_CAPTURED_COMMANDS = [
  "files/read",
  "files/list",
  "captured/body",
  "captured/resolve",
  "captured/copy",
  "captured/copy-result",
  "tool/open-location",
  "tool/cancel-item",
] as const;

export type FilesCapturedCommand = (typeof FILES_CAPTURED_COMMANDS)[number];
type FilesCapturedAuthorized = Extract<AuthorizedCommand, { command: FilesCapturedCommand }>;

export type CapturedSide =
  | { kind: "diff"; diffIndex: number }
  | { kind: "raw"; field: "input" | "output" };

/** The refusal/captured notice helpers posted through refusalAnswers. */
export type FilesCapturedRefusals = {
  projectPathField(raw: unknown): { path?: string };
  capturedRefusal(
    projectId: string,
    chatId: string,
    toolCallId: string,
    side: CapturedSide,
    reason: CapturedRefusalReason,
  ): void;
  /** A new request for one side retires that side's refusal and copy-failure messages. */
  capturedRetry(projectId: string, chatId: string, toolCallId: string, side: CapturedSide): void;
  /** The copy verdict's bar entry (4F): a non-copied outcome is one chat message. */
  capturedCopyOutcome(
    projectId: string,
    chatId: string,
    toolCallId: string,
    field: "input" | "output",
    outcome: "copied" | "missing" | "no-adapter" | "failed",
  ): void;
};

/** The connection facts this family reads. Reassigned closure variables are
 * functions, so the call site reads the live value. */
export type FilesCapturedHandlersCtx = {
  readonly deps: {
    readonly projects: ProjectRuntimes;
    readonly filesIo?: ProjectFilesIo;
  };
  readonly capturedStore: CapturedBodyStore;
  readonly tabId: string;
  readonly send: (message: unknown) => void;
  readonly post: (message: HostMessage) => void;
  readonly log: Log;
  readonly refusals: FilesCapturedRefusals;
} & Pick<ConnectionAccess, "runSafely" | "displayedChildIdFor">;

export type FilesCapturedHandlers = {
  /** A refused files command returns its typed failure so the dispatcher boundary raises it. */
  handle(authorized: FilesCapturedAuthorized): unknown;
};

/** 53: host-side resolution of one stored transcript
 * location. The client never carries a path; the agent-reported path is
 * resolved against the receipt-time cwd, then contained by family identity and
 * a portable `path.relative`. Zero filesystem calls — the ordinary `files/read`
 * the client issues next performs the descriptor-verified read. */
export function resolveStoredLocation(
  location: { path: string; line?: number } | undefined,
  cwd: string,
  home: string,
  canonicalDir: string,
): { ok: true; path: string; line?: number } | { ok: false; reason: "unusable-location" | "outside-project" } {
  if (location === undefined) return { ok: false, reason: "unusable-location" };
  const resolved = resolveAgentPath(location.path, cwd, home);
  if (resolved === undefined) return { ok: false, reason: "unusable-location" };
  if (detectPathFamily(resolved) !== detectPathFamily(canonicalDir)) {
    return { ok: false, reason: "outside-project" };
  }
  const relative = path.relative(canonicalDir, resolved);
  if (relative === "" || path.isAbsolute(relative) || relative === ".." || relative.startsWith(`..${path.sep}`)) {
    return { ok: false, reason: "outside-project" };
  }
  // A stored line outside the wire bound would make files/read fail
  // the authority gate and leave the pane loading forever; drop it here.
  const line = location.line;
  const validLine = typeof line === "number" && Number.isInteger(line) && line >= 1 && line <= MAX_FILE_LINE
    ? line
    : undefined;
  return { ok: true, path: toWirePath(relative), ...(validLine !== undefined ? { line: validLine } : {}) };
}

export function createFilesCapturedHandlers(ctx: FilesCapturedHandlersCtx): FilesCapturedHandlers {
  const tabId = ctx.tabId;

  function toolItemIn(items: readonly TimelineItem[], toolCallId: string): ToolItem | undefined {
    return items.find((i): i is ToolItem => i.type === "tool" && i.toolCallId === toolCallId);
  }

  /** The live ToolItem of the DISPLAYED scope and its
   * owning chat. The gate cache is never authority; the item is re-read from
   * the displayed child's own snapshot in a child view and from the root
   * snapshot in the root view. `childScoped` reports that the same call id
   * exists only in some other scope, so the cross-scope answer is
   * child-scope-unavailable instead of a plain miss. */
  function liveToolItem(projectId: string, chatId: string, toolCallId: string): {
    item: ToolItem | undefined;
    childScoped: boolean;
  } {
    const runtime = ctx.deps.projects.get(projectId);
    const entry = runtime?.application()?.registry.get(chatId);
    if (entry === undefined) return { item: undefined, childScoped: false };
    const children = entry.chat.childNodes();
    const displayed = ctx.displayedChildIdFor(chatId);
    if (displayed !== undefined) {
      const node = children.find(child => child.childId === displayed);
      const item = node === undefined ? undefined : toolItemIn(node.snapshot().items, toolCallId);
      if (item !== undefined) return { item, childScoped: false };
      const rootHas = toolItemIn(entry.chat.snapshot().items, toolCallId) !== undefined;
      const otherChildHas = children.some(child =>
        child.childId !== displayed && toolItemIn(child.snapshot().items, toolCallId) !== undefined,
      );
      return { item: undefined, childScoped: rootHas || otherChildHas };
    }
    const item = toolItemIn(entry.chat.snapshot().items, toolCallId);
    if (item !== undefined) return { item, childScoped: false };
    // Read-only child snapshots: this inspects identity only and never mounts
    // a child view or copies any child body into the root-scoped path.
    const childScoped = children.some(child => toolItemIn(child.snapshot().items, toolCallId) !== undefined);
    return { item: undefined, childScoped };
  }

  function capturedOwner(chatId: string, toolCallId: string, side: CapturedSide): CapturedBodyOwner {
    const childId = ctx.displayedChildIdFor(chatId);
    return { tabId, chatId, toolCallId, side, ...(childId !== undefined ? { childId } : {}) };
  }

  function handle(authorized: FilesCapturedAuthorized): unknown {
    switch (authorized.command) {
      case "files/read": {
        // 53: canonicalDir is the containment root — never a client
        // value. Read through the descriptor-verified module; log the label
        // only, never the path or bytes, and answer this connection only.
        const runtime = ctx.deps.projects.get(authorized.target.projectId);
        if (runtime === undefined) {
          ctx.log.warn("channel: files/read for an unknown runtime");
          return;
        }
        const relPath = authorized.payload.path;
        return (async (): Promise<Failure | undefined> => {
          const outcome = await readProjectFile(runtime.canonicalDir, relPath, ctx.deps.filesIo);
          if (outcome.ok) {
            ctx.send({
              t: "files/content",
              projectId: runtime.projectId,
              path: relPath,
              text: outcome.text,
              lineCount: outcome.lineCount,
            });
            return undefined;
          }
          const path = ctx.refusals.projectPathField(relPath).path;
          ctx.send({
            t: "files/refused",
            projectId: runtime.projectId,
            request: "read",
            ...(path === undefined ? {} : { path }),
            reason: outcome.reason,
          });
          return filesRefusedFailure(tabId, runtime.projectId, "read", path, outcome.reason);
        })();
      }
      case "files/list": {
        // 53: one directory per request; the canonical root comes from
        // the runtime, never the envelope. A refused listing is a typed frame.
        const runtime = ctx.deps.projects.get(authorized.target.projectId);
        if (runtime === undefined) {
          ctx.log.warn("channel: files/list for an unknown runtime");
          return;
        }
        const relPath = authorized.payload.path;
        return (async (): Promise<Failure | undefined> => {
          const outcome = await listProjectDirectory(runtime.canonicalDir, relPath, ctx.deps.filesIo);
          if (outcome.ok) {
            ctx.send({
              t: "files/listing",
              projectId: runtime.projectId,
              path: relPath,
              entries: outcome.entries,
            });
            return undefined;
          }
          const path = ctx.refusals.projectPathField(relPath).path;
          ctx.send({
            t: "files/refused",
            projectId: runtime.projectId,
            request: "list",
            ...(path === undefined ? {} : { path }),
            reason: outcome.reason,
          });
          return filesRefusedFailure(tabId, runtime.projectId, "list", path, outcome.reason);
        })();
      }
      case "captured/body": {
        // Bounded ids only. Re-read the live root item;
        // a gate or client snapshot is never sufficient authority.
        const projectId = authorized.target.projectId;
        const chatId = authorized.target.chatId;
        const toolCallId = authorized.payload.toolCallId;
        const side: CapturedSide = "diffIndex" in authorized.payload
          ? { kind: "diff", diffIndex: authorized.payload.diffIndex }
          : { kind: "raw", field: authorized.payload.field };
        ctx.refusals.capturedRetry(projectId, chatId, toolCallId, side);
        const { item, childScoped } = liveToolItem(projectId, chatId, toolCallId);
        if (childScoped) {
          ctx.refusals.capturedRefusal(projectId, chatId, toolCallId, side, "child-scope-unavailable");
          return;
        }
        if (item === undefined) {
          ctx.refusals.capturedRefusal(projectId, chatId, toolCallId, side, "missing");
          return;
        }
        const outcome = side.kind === "diff"
          ? capturedDiffRequest(item, side.diffIndex)
          : capturedRawRequest(item, side.field);
        if (!outcome.ok) {
          ctx.refusals.capturedRefusal(projectId, chatId, toolCallId, side, outcome.reason);
          return;
        }
        // Mint only after every refusal rule has passed. Each side is its own
        // field: `oldText: null` is a new file, `""` is a present empty side.
        const body: CapturedBodyText = outcome.kind === "diff"
          ? {
              kind: "diff",
              oldText: outcome.oldText,
              newText: outcome.newText,
              ...(outcome.patchText !== undefined ? { patchText: outcome.patchText } : {}),
            }
          : { kind: "raw", text: outcome.text };
        const token = ctx.capturedStore.mint(capturedOwner(chatId, toolCallId, side), body);
        const answerChildId = ctx.displayedChildIdFor(chatId);
        ctx.post({
          t: "captured/answer",
          projectId,
          chatId,
          ...(answerChildId !== undefined ? { childId: answerChildId } : {}),
          toolCallId,
          token,
          ...(side.kind === "diff"
            ? {
                kind: "diff" as const,
                diffIndex: side.diffIndex,
                available: true,
                truncated: false,
                displayPath: outcome.kind === "diff" ? outcome.path : "",
              }
            : {
                kind: "raw" as const,
                field: side.field,
                available: true,
                truncated: false,
              }),
        });
        return;
      }
      case "captured/resolve":
      case "captured/copy": {
        // Possession of a handle is insufficient. Recheck
        // live chat membership, the live item and the exact owner tuple.
        const projectId = authorized.target.projectId;
        const chatId = authorized.target.chatId;
        const { token, toolCallId } = authorized.payload;
        const side: CapturedSide = "diffIndex" in authorized.payload
          ? { kind: "diff", diffIndex: authorized.payload.diffIndex }
          : { kind: "raw", field: authorized.payload.field };
        const { item, childScoped } = liveToolItem(projectId, chatId, toolCallId);
        const resolved = item === undefined ? undefined
          : ctx.capturedStore.resolve(token, capturedOwner(chatId, toolCallId, side));
        if (childScoped || item === undefined || resolved === undefined || !resolved.ok) {
          ctx.refusals.capturedRefusal(projectId, chatId, toolCallId, side,
            childScoped ? "child-scope-unavailable" : item === undefined ? "missing" : "stale");
          return;
        }
        const bodyChildId = ctx.displayedChildIdFor(chatId);
        if (authorized.command === "captured/resolve") {
          ctx.post({ t: "captured/body", token, ...(bodyChildId !== undefined ? { childId: bodyChildId } : {}), ...resolved.body });
          return;
        }
        if (side.kind !== "raw" || resolved.body.kind !== "raw") {
          ctx.refusals.capturedRefusal(projectId, chatId, toolCallId, side, "unavailable");
          return;
        }
        // The clipboard lives in the page. Release the retained
        // body to the owning socket and let the page report its verdict; the
        // server never claims a copy and holds no clipboard port.
        ctx.post({ t: "captured/copy-text", token, chatId, ...(bodyChildId !== undefined ? { childId: bodyChildId } : {}), toolCallId, field: side.field, text: resolved.body.text });
        return;
      }
      case "captured/copy-result": {
        // The page's verdict becomes the row's status. The
        // row is re-read live so a vanished, replaced or child-scoped item ends
        // at `failed` instead of leaving the armed control pending forever.
        const projectId = authorized.target.projectId;
        const chatId = authorized.target.chatId;
        const { toolCallId, field, outcome } = authorized.payload;
        const { item, childScoped } = liveToolItem(projectId, chatId, toolCallId);
        const outcomeChildId = ctx.displayedChildIdFor(chatId);
        const settled = item === undefined || childScoped ? "failed" : outcome;
        ctx.post({
          t: "captured/copy-outcome",
          chatId,
          ...(outcomeChildId !== undefined ? { childId: outcomeChildId } : {}),
          toolCallId,
          field,
          outcome: settled,
        });
        ctx.refusals.capturedCopyOutcome(projectId, chatId, toolCallId, field, settled);
        return;
      }
      case "tool/open-location": {
        // 53: the shared transcript intent. Bounded ids were
        // validated against the root snapshot/pending cards; re-read the live
        // item here, resolve the agent path against the receipt-time cwd and
        // contain it. No filesystem access and no `open-location-result`.
        const runtime = ctx.deps.projects.get(authorized.target.projectId);
        if (runtime === undefined) {
          ctx.log.warn("channel: tool/open-location for an unknown runtime");
          return;
        }
        const chatId = authorized.target.chatId;
        const entry = runtime.application()?.registry.get(chatId);
        if (entry === undefined) {
          ctx.send({ t: "files/refused", projectId: runtime.projectId, request: "read", reason: "unusable-location" });
          return filesRefusedFailure(tabId, runtime.projectId, "read", undefined, "unusable-location");
        }
        const intent = authorized.intent;
        // Scope and cwd are host facts. A child view reads the
        // displayed child's own snapshot and the call's receipt-time directory
        // (falling back to the child's effective cwd, then the root cwd); a
        // later directory change can never retarget an earlier action.
        const displayed = ctx.displayedChildIdFor(chatId);
        const { location, cwd } = locateToolLocation(entry, intent, { displayedChildId: displayed });
        const resolved = resolveStoredLocation(location, cwd, os.homedir(), runtime.canonicalDir);
        if (resolved.ok) {
          ctx.send({
            t: "files/open",
            projectId: runtime.projectId,
            path: resolved.path,
            ...(resolved.line !== undefined ? { line: resolved.line } : {}),
          });
        } else {
          ctx.send({ t: "files/refused", projectId: runtime.projectId, request: "read", reason: resolved.reason });
          return filesRefusedFailure(tabId, runtime.projectId, "read", undefined, resolved.reason);
        }
        return;
      }
      case "tool/cancel-item": {
        // v2: the aggregate re-reads the live row and its advertised
        // marker (the click is never authority) and appends its own refusal
        // notice; a withdrawn marker sends nothing.
        const chatId = authorized.target.chatId;
        ctx.runSafely("tool/cancel-item", (async () => {
          const chat = liveChat(ctx.deps.projects, authorized.target.projectId, chatId);
          if (!chat) { ctx.log.warn("channel: tool/cancel-item for an unknown chat"); return; }
          await cancelToolItem(chat, authorized.intent.toolRowId);
        })());
        return;
      }
    }
  }
  return { handle };
}
