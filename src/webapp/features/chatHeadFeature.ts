// 8F7: the chat-head projection and the transcript-edge fade out of
// main.ts. The moved bodies are the pre-split text; only module-scope reads
// became `ctx.*`. No module-scope mutable state; the edge listener is private
// to the factory and dies with it.

import type { ShellController } from "../shell.js";
import { isObjectLike } from "../../util/guards.js";
import type { ViewSessionState } from "../../client/viewSessionState.js";
export type ChatHeadFeatureCtx = {
  readonly shell: ShellController;
  
readonly session: Pick<ViewSessionState, "currentChatId">;};

export type ChatHeadFeature = {
  noteFrame(data: Record<string, unknown>): void;
  syncControls(data: Record<string, unknown>): void;
  bindTranscriptEdge(): void;
};

export function createChatHeadFeature(ctx: ChatHeadFeatureCtx): ChatHeadFeature {
  const shell = ctx.shell;

  /** Mirror the renderer's shared header projection into the
   * shell's chat head. The frame is the same one the banner receives; no new
   * server data and no DOM observer. */
  function noteChatHeadFrame(data: Record<string, unknown>): void {
    const view = data.view;
    if (view === "welcome" || view === "consent" || view === "add-form") {
      shell.setChatAgent(undefined);
      shell.setChatProject(undefined);
      shell.setChatState(undefined);
      return;
    }
    const chatId = data.chatId;
    if (view !== "show-chat" && (typeof chatId !== "string" || chatId !== ctx.session.currentChatId)) return;
    const header = data.header;
    if (isObjectLike(header)) {
      const agent = header.agent;
      const stateWord = header.stateWord;
      if (typeof agent === "string") shell.setChatAgent(agent);
      const directory = header.directory;
      const directoryLabel = header.directoryLabel;
      shell.setChatProject(
        typeof directory === "string" && typeof directoryLabel === "string"
          ? { label: directoryLabel, directory }
          : undefined,
      );
      if (typeof stateWord === "string") shell.setChatState(stateWord);
      return;
    }
    if (view === "show-chat") {
      shell.setChatAgent(undefined);
      shell.setChatProject(undefined);
      shell.setChatState(undefined);
      return;
    }
    if (data.t === "turn" && typeof data.stateWord === "string") shell.setChatState(data.stateWord);
  }

  /** The shared visibility pair is re-parented into the View menu
   * after the renderer built it. Roles, names, handlers and the store survive. */
  function syncChatHeadControls(data: Record<string, unknown>): void {
    const view = data.view;
    if (view === "show-child") {
      shell.setViewControls(undefined);
      return;
    }
    if (view !== "show-chat") return;
    const controls = shell.regions.chatMount.querySelector<HTMLElement>(".banner [data-role='banner-controls']");
    shell.setViewControls(controls ?? undefined);
  }

  /** The transcript edge's fade follows the scroll position. The
   * listener lives with the mounted transcript and dies with it. */
  let transcriptEdge: { timeline: HTMLElement; listener: () => void } | undefined;

  function bindTranscriptEdge(): void {
    const middle = shell.regions.chatMount.querySelector<HTMLElement>(".middle");
    const timeline = middle?.querySelector<HTMLElement>("[data-role='timeline']") ?? undefined;
    if (middle === null || middle === undefined || timeline === undefined) {
      if (transcriptEdge !== undefined) {
        transcriptEdge.timeline.removeEventListener("scroll", transcriptEdge.listener);
        transcriptEdge = undefined;
      }
      return;
    }
    if (transcriptEdge?.timeline === timeline) return;
    if (transcriptEdge !== undefined) transcriptEdge.timeline.removeEventListener("scroll", transcriptEdge.listener);
    const listener = (): void => {
      middle.dataset.scrolled = timeline.scrollTop > 0 ? "true" : "false";
    };
    timeline.addEventListener("scroll", listener, { passive: true });
    transcriptEdge = { timeline, listener };
    listener();
  }

  return {
    noteFrame: noteChatHeadFrame,
    syncControls: syncChatHeadControls,
    bindTranscriptEdge,
  };
}
