// 8F1: the Files region out of main.ts. The moved bodies are the
// pre-split text; only module-scope reads became `ctx.*`. No module-scope
// mutable state.

import type { ClientCommand } from "../../wire/clientCommands.js";
import type { ShellController } from "../shell.js";
import { framesOf, type ShellFrames } from "../../client/frameHandler.js";
import { createFilesView, type FilesFrame, type FilesView } from "../filesView.js";
import type { ViewSessionState } from "../../client/viewSessionState.js";
import { changedPathsFromItems, resolveProjectPath, toolCwdOf, type ToolPathLocation } from "../../files/toolPaths.js";
import { createToolCallRecords } from "../toolCallRecords.js";
import { isPlainObject } from "../../util/guards.js";
/** Reassigned shell state is read through functions so the call site sees the
 * live value; `openDrawer`/`closeDrawer` are main's shell drawer pair. */
export type FilesFeatureCtx = {
  readonly shell: ShellController;
  readonly session: Pick<ViewSessionState, "selection" | "currentChatId" | "currentChildId">;
  postToHost(message: ClientCommand): void;
  openDrawer(key: "files" | "projects"): void;
  closeDrawer(): void;
};

export type FilesFeature = {
  mount(): void;
  dispose(): void;
  handleMessage(message: FilesFrame): void;
  readonly frames: ShellFrames;
  onVisibilityChange(): void;
  refresh(): void;
  /** Bind the view to the tab's current project (selection change). */
  syncProject(): void;
  open(): void;
  close(): void;
  openInDrawer(): void;
  closeFromDrawer(reason: "close" | "widen"): void;
  isOpen(): boolean;
  /** The right column shows its other tab. */
  leaveTab(): void;
  /** Observe one forwarded host frame for tool items and card locations. */
  noteFrame(frame: Record<string, unknown>): void;
  /** Drop all page-side records keyed by an ended chat. */
  forgetChat(chatId: string): void;
  /** Resolve a `tool/open-location` intent from page-held records and open
   * the Files panel; an outside path shows the shipped refusal instead. */
  openLocation(message: Record<string, unknown>): boolean;
  /** A dropped connection: forget in-flight listing requests. */
  connectionLost(): void;
  /** A live connection: retry the listings whose answers were lost. */
  connectionRestored(): void;
};

export function createFilesFeature(ctx: FilesFeatureCtx): FilesFeature {
  const shell = ctx.shell;
  let filesView: FilesView;
  /** The project the Files view is currently bound to (null = none). */
  let filesProjectId: string | null = null;
  let filesProjectLabel: string | null = null;
  let filesPendingContentFocus = false;
  let filesPendingOpenFocus = false;
  let filesWasHidden = false;
  const records = createToolCallRecords();

  function isNarrowViewport(): boolean {
    return typeof window !== "undefined" && typeof window.matchMedia === "function"
      && window.matchMedia("(max-width: 600px)").matches;
  }

  /** Bind the view to the tab's current project; a switch resets old navigation. */
  function syncFilesProject(): void {
    const selection = ctx.session.selection;
    const next = selection.kind === "present" ? selection.projectId : null;
    const label = selection.kind === "present" ? selection.canonicalDir : null;
    if (next === filesProjectId && label === filesProjectLabel) return;
    filesProjectId = next;
    filesProjectLabel = label;
    filesView.setProject(next, label);
    const width = filesView.width();
    if (width !== shell.sizes().filesWidth) shell.setSizes({ ...shell.sizes(), filesWidth: width });
    syncChangedFiles();
  }

  function syncChangedFiles(): void {
    if (filesView === undefined) return;
    const selection = ctx.session.selection;
    const chatId = ctx.session.currentChatId;
    if (selection.kind !== "present" || chatId === undefined) {
      filesView.setChangedFiles([]);
      return;
    }
    const childId = ctx.session.currentChildId;
    const baseDir = childId === undefined
      ? selection.canonicalDir
      : (item: Record<string, unknown>): string =>
          toolCwdOf(item) ?? records.childCwd(chatId, childId) ?? selection.canonicalDir;
    filesView.setChangedFiles(
      changedPathsFromItems(records.itemsFor(chatId, childId), selection.canonicalDir, baseDir),
    );
  }

  function noteFrame(frame: Record<string, unknown>): void {
    records.noteFrame(frame);
    if (frameAffectsFiles(frame)) syncChangedFiles();
  }

  function forgetChat(chatId: string): void {
    records.forgetChat(chatId);
    syncChangedFiles();
  }

  /** Cheap gate: streaming text ops leave the tree marks untouched. */
  function frameAffectsFiles(frame: Record<string, unknown>): boolean {
    const t = frame.t;
    if (t === "snapshot" || t === "view" || t === "child-facts") return true;
    if (t !== "op" || !isPlainObject(frame.op)) return false;
    if (frame.op.kind === "remove") return true;
    const item = frame.op.kind === "append" ? frame.op.item : frame.op.patch;
    return isPlainObject(item) && item.type === "tool";
  }

  function lineOf(location: ToolPathLocation): number | undefined {
    return typeof location.line === "number" && Number.isInteger(location.line) && location.line >= 1
      ? location.line
      : undefined;
  }

  function showOpenRefusal(reason: "outside-project" | "unusable-location"): void {
    const selection = ctx.session.selection;
    if (selection.kind !== "present") return;
    syncFilesProject();
    handleFilesMessage({ t: "files/refused", projectId: selection.projectId, request: "read", reason });
  }

  function openResolved(path: string, line: number | undefined): void {
    syncFilesProject();
    openFilesRegion();
    filesPendingContentFocus = true;
    filesView.openFile(path, line);
  }

  function openLocation(message: Record<string, unknown>): boolean {
    if (message.command !== "tool/open-location") return false;
    const selection = ctx.session.selection;
    if (selection.kind !== "present") return true;
    const chatId = typeof message.chatId === "string" && message.chatId.length > 0
      ? message.chatId
      : ctx.session.currentChatId;
    if (chatId === undefined) return true;
    const childId = chatId === ctx.session.currentChatId ? ctx.session.currentChildId : undefined;
    let location: ToolPathLocation | undefined;
    let toolCwd: string | undefined;
    if (typeof message.toolCallId === "string" && typeof message.locationIndex === "number") {
      location = records.toolLocation(chatId, childId, message.toolCallId, message.locationIndex);
      toolCwd = records.toolCwd(chatId, childId, message.toolCallId);
    } else if (typeof message.interactionId === "string" && typeof message.index === "number") {
      location = records.permissionLocation(chatId, message.interactionId, message.index);
    }
    if (location === undefined) {
      showOpenRefusal("unusable-location");
      return true;
    }
    // Child tool locations use the call's receipt-time dir; permission cards
    // keep the child's effective dir, matching the shared resolver.
    const baseDir = childId === undefined
      ? selection.canonicalDir
      : toolCwd ?? records.childCwd(chatId, childId) ?? selection.canonicalDir;
    const resolved = resolveProjectPath(location.path, selection.canonicalDir, baseDir);
    if (!resolved.ok) {
      showOpenRefusal(resolved.reason === "outside" ? "outside-project" : "unusable-location");
      return true;
    }
    openResolved(resolved.path, lineOf(location));
    return true;
  }

  function refreshFiles(): void {
    syncFilesProject();
    filesView.refresh();
  }

  function openFilesRegion(): void {
    syncFilesProject();
    if (isNarrowViewport()) {
      shell.setRightTab("files");
      if (shell.drawerKey() !== "files") ctx.openDrawer("files");
      return;
    }
    shell.setRightTab("files");
    shell.setFiles(true);
    filesView.setOpen(true);
  }

  function closeFilesRegion(): void {
    if (shell.drawerKey() === "files") {
      ctx.closeDrawer();
      return;
    }
    shell.setFiles(false);
    filesView.setOpen(false);
    shell.regions.filesToggle.focus();
  }

  /** Files/* frames terminate here and never reach the chat renderer. */
  function handleFilesMessage(message: FilesFrame): void {
    const t = message.t;
    if (t !== "files/listing" && t !== "files/content" && t !== "files/refused" && t !== "files/open") return;
    syncFilesProject();
    const selection = ctx.session.selection;
    if (selection.kind !== "present" || message.projectId !== selection.projectId) return;
    const storedRefusal = t === "files/refused" && message.request === "read" && message.path === undefined;
    if (t === "files/open" || storedRefusal) {
      openFilesRegion();
      filesPendingContentFocus = true;
    }
    // The refusal sentence is a project message in the bar (4F); the drawer
    // card below stays as the files region's own state.
    filesView.update(message);
    if (t === "files/refused" && message.request === "list" && !message.path) filesPendingOpenFocus = false;
    if (t === "files/listing" && message.path === "" && filesPendingOpenFocus) {
      filesPendingOpenFocus = false;
      filesView.focus();
    } else if (t === "files/content" && filesPendingContentFocus) {
      filesPendingContentFocus = false;
      shell.regions.files.querySelector<HTMLElement>("#files-content")?.focus();
    } else if (t === "files/refused" && filesPendingContentFocus) {
      filesPendingContentFocus = false;
      shell.regions.files.querySelector<HTMLElement>("#files-refresh")?.focus();
    }
    return;
  }

  function openInDrawer(): void {
    syncFilesProject();
    filesView.setOpen(true);
    filesView.refresh();
  }

  function closeFromDrawer(reason: "close" | "widen"): void {
    if (reason === "close") {
      filesView.setOpen(false);
      if (isNarrowViewport()) shell.setFiles(false);
    }
  }

  /** The files half of main's visibilitychange listener. */
  function onVisibilityChange(): void {
    if (document.visibilityState !== "visible") {
      filesWasHidden = true;
      return;
    }
    // One re-list + one re-read per hidden→visible transition
    // while the region is open; never while hidden, closed or on focus/blur.
    if (filesWasHidden) {
      filesWasHidden = false;
      if (shell.rightShows("files")) refreshFiles();
    }
  }

  function mount(): void {
    // The inert Files region mounts once into the shell's fourth
    // column. Every host string reaches it through textContent; the client only
    // ever asks for project-relative paths and never carries an authority path.
    filesView = createFilesView({
      root: shell.regions.files,
      projectId: null,
      storage: typeof sessionStorage === "undefined" ? null : sessionStorage,
      viewportWidth: typeof window === "undefined" ? 1440 : window.innerWidth,
      railWidth: shell.sizes().railWidth,
      on: {
        onList: path => ctx.postToHost({ command: "files/list", path }),
        onRead: (path, line) => ctx.postToHost({ command: "files/read", path, ...(line === undefined ? {} : { line }) }),
        onToggleHidden: () => undefined,
        onToggleWrap: () => undefined,
        onRefresh: () => filesView.refresh(),
        onClose: () => closeFilesRegion(),
        onOpenProjects: () => ctx.openDrawer("projects"),
      },
    });
    const filesInitialWidth = filesView.width();
    if (filesInitialWidth !== shell.sizes().filesWidth) {
      shell.setSizes({ ...shell.sizes(), filesWidth: filesInitialWidth });
    }

    // The shell's own listener toggles filesOpen first; this one then re-lists and
    // moves focus. One list and one read, never a timer.
    shell.regions.filesToggle.addEventListener("click", () => {
      if (isNarrowViewport()) return;
      syncFilesProject();
      const open = shell.rightShows("files");
      filesView.setOpen(open);
      if (open) {
        filesView.refresh();
        filesPendingOpenFocus = true;
        filesView.focus();
      }
    });
    // The width preference is the tab hint's fourth field.
    for (const type of ["pointerup", "keyup"] as const) {
      shell.regions.filesResize.addEventListener(type, () => {
        syncFilesProject();
        filesView.setWidth(shell.sizes().filesWidth, typeof window === "undefined" ? 1440 : window.innerWidth, shell.sizes().railWidth);
      });
    }
  }

  const frames: ShellFrames = framesOf(
    "late",
    handleFilesMessage,
    ["files/listing", "files/content", "files/refused", "files/open"],
  );

  return {
    mount,
    dispose: () => filesView.dispose(),
    handleMessage: handleFilesMessage,
    frames,
    onVisibilityChange,
    refresh: refreshFiles,
    syncProject: syncFilesProject,
    open: openFilesRegion,
    close: closeFilesRegion,
    openInDrawer,
    closeFromDrawer,
    isOpen: () => shell.sizes().filesOpen && shell.rightTab() === "files",
    leaveTab() {
      filesView.setOpen(false);
      // The view hides the region it shares with the other tab.
      shell.setSizes(shell.sizes());
    },
    noteFrame,
    forgetChat,
    openLocation,
    connectionLost: () => filesView.connectionLost(),
    connectionRestored: () => filesView.connectionRestored(),
  };
}
