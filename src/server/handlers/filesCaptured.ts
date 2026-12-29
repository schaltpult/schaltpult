// 8E1: files, captured-body and tool handlers out of attachView. The
// moved bodies are the pre-extraction text; only closure access became
// `ctx.*`. `liveToolItem`, `toolItemIn`, `capturedOwner` and
// `resolveStoredLocation` move with their only callers; the refusal/captured
// notices come from refusalAnswers through the `refusals` port and
// `displayedChildIdFor` from ConnectionAccess. No module-scope mutable state.

import * as os from "node:os";
import path from "node:path";
import type { AuthorizedOf } from "../authority/types.js";
import { cancelToolItem, locateToolLocation } from "../../application/chatCommands.js";
import type { CapturedBodyOwner, CapturedBodyStore } from "../../host/capturedBodyStore.js";
import type { Failure } from "../../messages/failure.js";
import { filesRefusedFailure } from "../../messages/refusalMessages.js";
import { capturedRawRequest, type CapturedRefusalReason } from "../../application/toolBodies.js";
import { listProjectDirectory, readProjectFile } from "../../files/projectFiles.js";
import type { FilesRefusalRequest } from "../../files/refusalCopy.js";
import { liveChat } from "../liveChat.js";
import type { TimelineItem, ToolItem } from "../../timeline/types.js";
import { childNodeOf } from "../../subagents/childNode.js";
import { MAX_FILE_LINE } from "../authority/payloads.js";
import { detectPathFamily, resolveAgentPath } from "../../util/pathFamily.js";
import { toWirePath, type FilesRefusal } from "../../files/contract.js";
import type { ViewChannelDeps, ViewPort } from "../channelDeps.js";
import type { ProjectRuntime } from "../projectTypes.js";

export const FILES_CAPTURED_COMMANDS = [
  "files/read",
  "files/list",
  "captured/body",
  "captured/copy",
  "captured/copy-result",
  "tool/open-location",
  "tool/cancel-item",
] as const;

type FilesCapturedCommand = (typeof FILES_CAPTURED_COMMANDS)[number];
type FilesCapturedAuthorized = AuthorizedOf<FilesCapturedCommand>;

export type CapturedField = "input" | "output";

type ReadFileSuccess = Extract<Awaited<ReturnType<typeof readProjectFile>>, { readonly ok: true }>;
type ListDirectorySuccess = Extract<Awaited<ReturnType<typeof listProjectDirectory>>, { readonly ok: true }>;
type FileCommandOutcome<Ok> = Ok | { readonly ok: false; readonly reason: FilesRefusal };

/** The refusal/captured notice helpers posted through refusalAnswers. */
type FilesCapturedRefusals = {
  projectPathField(raw: unknown): { path?: string };
  capturedRefusal(
    projectId: string,
    chatId: string,
    toolCallId: string,
    field: CapturedField,
    reason: CapturedRefusalReason,
  ): void;
  /** A new request for one field retires that field's failure message. */
  capturedRetry(projectId: string, chatId: string, toolCallId: string, field: CapturedField): void;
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
  readonly deps: Pick<ViewChannelDeps, "projects" | "filesIo">;
  readonly capturedStore: CapturedBodyStore;
  readonly refusals: FilesCapturedRefusals;
} & Pick<ViewPort, "tabId" | "send" | "post" | "log" | "runSafely" | "displayedChildIdFor">;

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
      const node = childNodeOf(entry.chat, displayed);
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

  function capturedOwner(chatId: string, toolCallId: string, field: CapturedField): CapturedBodyOwner {
    const childId = ctx.displayedChildIdFor(chatId);
    return { tabId, chatId, toolCallId, field, ...(childId !== undefined ? { childId } : {}) };
  }

  /** One refused file command: the drawer frame plus the typed failure the dispatcher raises. */
  function refuseFile(
    projectId: string,
    request: FilesRefusalRequest,
    path: string | undefined,
    reason: FilesRefusal,
  ): Failure {
    ctx.send({
      t: "files/refused",
      projectId,
      request,
      ...(path === undefined ? {} : { path }),
      reason,
    });
    return filesRefusedFailure(tabId, projectId, request, path, reason);
  }

  /** The shared `files/read`/`files/list` body: resolve the runtime, run the file
   * operation, then answer with the success frame or the shared refusal. */
  function answerFileCommand<Ok extends { readonly ok: true }>(input: {
    readonly command: "files/read" | "files/list";
    readonly request: FilesRefusalRequest;
    readonly projectId: string;
    readonly relPath: unknown;
    readonly run: (runtime: ProjectRuntime) => Promise<FileCommandOutcome<Ok>>;
    readonly onOk: (runtime: ProjectRuntime, outcome: Ok) => void;
  }): Promise<Failure | undefined> | undefined {
    const runtime = ctx.deps.projects.get(input.projectId);
    if (runtime === undefined) {
      ctx.log.warn(`channel: ${input.command} for an unknown runtime`);
      return undefined;
    }
    return (async (): Promise<Failure | undefined> => {
      const outcome = await input.run(runtime);
      if (outcome.ok) {
        input.onOk(runtime, outcome);
        return undefined;
      }
      const path = ctx.refusals.projectPathField(input.relPath).path;
      return refuseFile(runtime.projectId, input.request, path, outcome.reason);
    })();
  }

  function handle(authorized: FilesCapturedAuthorized): unknown {
    switch (authorized.command) {
      case "files/read": {
        // 53: canonicalDir is the containment root — never a client
        // value. Read through the descriptor-verified module; log the label
        // only, never the path or bytes, and answer this connection only.
        const relPath = authorized.payload.path;
        return answerFileCommand<ReadFileSuccess>({
          command: "files/read",
          request: "read",
          projectId: authorized.target.projectId,
          relPath,
          run: runtime => readProjectFile(runtime.canonicalDir, relPath, ctx.deps.filesIo),
          onOk: (runtime, outcome) => {
            ctx.send({
              t: "files/content",
              projectId: runtime.projectId,
              path: relPath,
              text: outcome.text,
              lineCount: outcome.lineCount,
            });
          },
        });
      }
      case "files/list": {
        // 53: one directory per request; the canonical root comes from
        // the runtime, never the envelope. A refused listing is a typed frame.
        const relPath = authorized.payload.path;
        return answerFileCommand<ListDirectorySuccess>({
          command: "files/list",
          request: "list",
          projectId: authorized.target.projectId,
          relPath,
          run: runtime => listProjectDirectory(runtime.canonicalDir, relPath, ctx.deps.filesIo),
          onOk: (runtime, outcome) => {
            ctx.send({
              t: "files/listing",
              projectId: runtime.projectId,
              path: relPath,
              entries: outcome.entries,
            });
          },
        });
      }
      case "captured/body": {
        // Bounded ids only. Re-read the live root item;
        // a gate or client snapshot is never sufficient authority.
        const projectId = authorized.target.projectId;
        const chatId = authorized.target.chatId;
        const { toolCallId, field } = authorized.payload;
        ctx.refusals.capturedRetry(projectId, chatId, toolCallId, field);
        const { item, childScoped } = liveToolItem(projectId, chatId, toolCallId);
        if (childScoped) {
          ctx.refusals.capturedRefusal(projectId, chatId, toolCallId, field, "child-scope-unavailable");
          return;
        }
        if (item === undefined) {
          ctx.refusals.capturedRefusal(projectId, chatId, toolCallId, field, "missing");
          return;
        }
        const outcome = capturedRawRequest(item, field);
        if (!outcome.ok) {
          ctx.refusals.capturedRefusal(projectId, chatId, toolCallId, field, outcome.reason);
          return;
        }
        // Mint only after every refusal rule has passed.
        const token = ctx.capturedStore.mint(capturedOwner(chatId, toolCallId, field), outcome.text);
        const answerChildId = ctx.displayedChildIdFor(chatId);
        ctx.post({
          t: "captured/answer",
          projectId,
          chatId,
          ...(answerChildId !== undefined ? { childId: answerChildId } : {}),
          toolCallId,
          token,
          field,
        });
        return;
      }
      case "captured/copy": {
        // Possession of a handle is insufficient. Recheck
        // live chat membership, the live item and the exact owner tuple.
        const projectId = authorized.target.projectId;
        const chatId = authorized.target.chatId;
        const { token, toolCallId, field } = authorized.payload;
        const { item, childScoped } = liveToolItem(projectId, chatId, toolCallId);
        const resolved = item === undefined ? undefined
          : ctx.capturedStore.resolve(token, capturedOwner(chatId, toolCallId, field));
        if (childScoped || item === undefined || resolved === undefined || !resolved.ok) {
          ctx.refusals.capturedRefusal(projectId, chatId, toolCallId, field,
            childScoped ? "child-scope-unavailable" : item === undefined ? "missing" : "stale");
          return;
        }
        const bodyChildId = ctx.displayedChildIdFor(chatId);
        // The clipboard lives in the page. Release the retained
        // body to the owning socket and let the page report its verdict; the
        // server never claims a copy and holds no clipboard port.
        ctx.post({ t: "captured/copy-text", token, chatId, ...(bodyChildId !== undefined ? { childId: bodyChildId } : {}), toolCallId, field, text: resolved.text });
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
          return refuseFile(runtime.projectId, "read", undefined, "unusable-location");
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
          return refuseFile(runtime.projectId, "read", undefined, resolved.reason);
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
