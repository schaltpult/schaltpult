// The ten `tab/*` lifecycle frames (the first branch of the socket's message
// chain, registered with stage "first"). Shell-owned: none mounts the chat,
// restores a hint or changes the source's selection; the duplicate controller
// writes the exact copy.

import type { ClientCommand } from "../wire/clientCommands.js";
import { frameTable, type ShellFrames } from "./frameHandler.js";
import type { ServerFrameOf } from "../wire/standaloneFrames.js";
import type { KeyValueStore, SurfaceState } from "./ports.js";
import type { Reconnect } from "./reconnect.js";
import { writeResumeToken } from "./resumeToken.js";
import { LOCAL_KEYS } from "./localMessages.js";
import { raiseTicketStatus, type StatusSink } from "../messages/deliveryMessages.js";
import type { createLocalDraft } from "./resumeInstall.js";
import type { ViewSessionState } from "./viewSessionState.js";

/** The shell callbacks the tab frames drive, grouped into one port. */
export type TabFramesPort = {
  reconnect(): Reconnect | undefined;
  setResumed(resumed: boolean): void;
  readonly session: Pick<ViewSessionState, "selection">;
  readonly sessionStorage: KeyValueStore;
  readonly localDraft: ReturnType<typeof createLocalDraft>;
  readonly localStatus: StatusSink;
  show(state: SurfaceState): void;
  postToHost(message: ClientCommand): void;
  applySelectionState?(projectId: string, canonicalDir: string): void;
  loadLauncherAgents?(projectId: string): Promise<void>;
  noteDraft(chatId: string, draft: string): void;
  applyRestoredDraft(): void;
  forgetChat?(chatId: string): void;
  showResumeEnded(chatId: string, title: string): void;
  onCloneTicket?(ticket: string): void;
  onCloneResult?(outcome: "cloned" | "failed", reason: string | undefined): void;
  onCloneExpired?(): void;
};

export function createTabFrames(ctx: TabFramesPort): ShellFrames {
  const { sessionStorage, localStatus, localDraft } = ctx;

  /** Adopt the clone ticket's project before any presentation.
   * No restore fetch and no webview/ready — the server already bound this
   * connection and presents the copied chat itself. */
  function adoptClonedProject(projectId: string, canonicalDir: string): void {
    ctx.applySelectionState?.(projectId, canonicalDir);
    void ctx.loadLauncherAgents?.(projectId);
  }

  // The typed handover. Terminal: the machine stops retrying, every
  // control goes inert, and the last facts stay.
  function handleSuperseded(): void {
    ctx.reconnect()?.superseded();
    // The host raises the handover sentence through its center (4C).
  }
  // The silent resync had no fresh snapshot pair to
  // give. The last view stays read-only; a page reload is the only
  // recovery and no user action is ever replayed.
  function handleResyncFailed(): void {
    ctx.reconnect()?.stale();
    // The host raises the stale sentence through its center (4C).
  }
  // Every resume reply is authoritative for this
  // tab's storage — a native Duplicate receives a new token here and
  // overwrites the copied one.
  function handleResume(frame: ServerFrameOf<"tab/resume">): void {
    ctx.setResumed(frame.status === "resumed");
    const selection = ctx.session.selection;
    if (selection.kind === "present") {
      writeResumeToken(sessionStorage, selection.projectId, frame.token);
    }
    // A fresh context (evicted/unknown/duplicate) sends no
    // tab/restore for this episode, so the offline gap buffer can never
    // be reconciled — drop it instead of resurrecting it on a resync.
    if (frame.status !== "resumed") localDraft.clear();
    // An LRU-evicted context returns fresh; the host says so once (4C).
  }
  // The clone lifecycle is shell-owned. None of these
  // frames mounts the chat, restores a hint or changes the source's
  // selection; the duplicate controller writes the exact copy.
  function handleCloned(frame: ServerFrameOf<"tab/cloned">): void {
    adoptClonedProject(frame.projectId, frame.canonicalDir);
  }
  // The resumed install's own draft. Text composed while
  // the socket was down is newer than the host's copy and is re-sent as
  // one `chat/draft`; the renderer's composer already shows it.
  function handleRestore(frame: ServerFrameOf<"tab/restore">): void {
    const { chatId, draft } = frame;
    const local = localDraft.reconcile(chatId, draft === undefined ? {} : { draft });
    if (local.kind === "keep-local") ctx.postToHost({ command: "chat/draft", chatId, text: local.text });
    else if (draft !== undefined) {
      // A confirmed new chat (and a resume) carries its draft in
      // the restore tail; the mount mirrors the host's committed text.
      ctx.noteDraft(chatId, draft);
      ctx.applyRestoredDraft();
    }
    // Tab/restore is the last frame of an in-place resume install,
    // so the episode's gap buffers are settled once it has been consumed.
    localDraft.settleEpisode();
  }
  function handleCloneRefused(frame: ServerFrameOf<"tab/clone-refused">): void {
    // Stay at the no-project state: nothing was copied and nothing binds.
    ctx.show("authorized");
    raiseTicketStatus(localStatus, LOCAL_KEYS.clone, frame.reason === "expired" ? "clone.expired" : "clone.used");
  }
  // The selected root ended while this tab was away.
  // The inherited stop/stopped tail follows; this names the surface.
  function handleEnded(frame: ServerFrameOf<"tab/ended">): void {
    ctx.forgetChat?.(frame.chatId);
    ctx.showResumeEnded(frame.chatId, frame.title);
  }
  function handleCloneTicket(frame: ServerFrameOf<"tab/clone-ticket">): void {
    ctx.onCloneTicket?.(frame.ticket);
  }
  function handleCloneResult(frame: ServerFrameOf<"tab/clone-result">): void {
    ctx.onCloneResult?.(frame.outcome, frame.reason);
  }

  return frameTable("first", {
    "tab/superseded": handleSuperseded,
    "resync-failed": handleResyncFailed,
    "tab/resume": handleResume,
    "tab/cloned": handleCloned,
    "tab/restore": handleRestore,
    "tab/clone-refused": handleCloneRefused,
    "tab/ended": handleEnded,
    "tab/clone-ticket": handleCloneTicket,
    "tab/clone-result": handleCloneResult,
    "tab/clone-expired": () => ctx.onCloneExpired?.(),
  });
}
