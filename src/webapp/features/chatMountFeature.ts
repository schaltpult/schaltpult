// 8F7: the chat renderer mount out of main.ts. The moved bodies are the
// pre-split text; only module-scope reads became `ctx.*`. No module-scope
// mutable state: `pendingRestoreDraft`, `focusAfterSwitch` and the composer
// height helpers are private to the factory.

import { DRAFT_RECOVERED, mountChatView } from "../../webview/chatMount.js";
import type { SubmissionState } from "../../client/composerSubmission.js";
import { createChatMemory } from "../../presentation/chatMemory.js";
import type { Emitter } from "../../util/emitter.js";
import type { ChatDisplay } from "../../client/ackGate.js";
import type { BrowserActions } from "../browserActions.js";
import type { UncommittedChanges, WorktreesAccess } from "../../webview/capabilities.js";
import { createWebappChatCapabilities } from "../chatCapabilities.js";
import type { StatusSink } from "../../messages/deliveryMessages.js";
import type { RevisionTracker } from "../../client/resumeInstall.js";
import { LOCAL_KEYS } from "../../client/localMessages.js";
import { isObjectLike } from "../../util/guards.js";
import type { KeyValueStore } from "../../client/ports.js";
import { readJson, writeJson } from "../safeStorage.js";
import { focusableIn } from "../focusable.js";
import type { ViewPort, HostPort } from "../featurePorts.js";
export type ChatView = ReturnType<typeof mountChatView>;

/** Reassigned shell state is read through functions so the call site sees the
 * live value. `chatView` stays in main (eight readers outside this module);
 * `setChatView` is its only write here. */
type ChatMountFeatureCtx = ViewPort & HostPort & {
  /** The user came here by a switch of project: the first chat takes the keyboard. */
  readonly focusFirstChat?: boolean;
  readonly bridge: Emitter<[unknown]>;
  readonly browserActions: BrowserActions;
  chatView(): ChatView | undefined;
  setChatView(next: ChatView | undefined): void;
  readonly revisions: RevisionTracker;
  setDisplay(state: ChatDisplay): void;
  openLauncher(sourceChatId: string): void;
  readonly uncommitted?: UncommittedChanges;
  readonly worktrees?: WorktreesAccess;
  /** The window's local message sink. */
  readonly localStatus: StatusSink;
  /** Per-browser presentation storage (localStorage); absent when unavailable. */
  readonly storage?: KeyValueStore | undefined;
  /** Passes every host frame to the mounted view; absent, frames arrive as is. */
  decorateHostFrame?(message: unknown): unknown;
};

type ChatMountFeature = {
  ensure(): void;
  switchRoot(): void;
  retireStopped(): void;
  noteDraft(chatId: string, text: string): void;
  /** The answer to a send of a chat that no view shows; the shown one took it already. */
  noteAnswer(message: Record<string, unknown>): void;
  applyRestoredDraft(): void;
  focusComposer(): void;
  consumeFocusAfterSwitch(): void;
  /** Exactly one focus move after a confirmed presentation — the revealed
   * card's first control, else the composer, else New conversation. */
  focusAfterRootReveal(): void;
  /** Re-place the mounted view's field markers after the shell bar changed. */
  refreshMarkers(): void;
};

export function createChatMountFeature(ctx: ChatMountFeatureCtx): ChatMountFeature {
  const shell = ctx.shell;
  /** Each chat gets a mount of its own; this outlives them. */
  const memory = createChatMemory();

  /** The composer height is per-browser presentation state. The
   * renderer's `getState`/`setState` seam reads and writes only this key. */
  const COMPOSER_HEIGHT_KEY = "schaltpult.composerHeight";

  function readStoredComposerHeight(): number | undefined {
    return readJson<number | undefined>(ctx.storage, COMPOSER_HEIGHT_KEY, undefined, (value) => {
      if (!isObjectLike(value)) return undefined;
      const height = value.composerHeight;
      return typeof height === "number" && Number.isFinite(height) ? height : undefined;
    });
  }

  function writeStoredComposerHeight(state: unknown): void {
    if (!isObjectLike(state)) return;
    const value = state.composerHeight;
    if (typeof value !== "number" || !Number.isFinite(value)) return;
    writeJson(
      ctx.storage,
      COMPOSER_HEIGHT_KEY,
      { composerHeight: value },
      (next) => isObjectLike(next) && typeof next.composerHeight === "number" && Number.isFinite(next.composerHeight),
    );
  }

  function ensureChatView(): void {
    if (ctx.chatView()) {
      // Re-entering the authorized boot may have left the login/empty
      // placeholder visible. An explicitly opened launcher keeps its surface.
      const launcher = (shell.regions as { launcher?: HTMLElement }).launcher;
      if (launcher === undefined || launcher.hidden) shell.showSurface("chat");
      return;
    }
    ctx.escapeStack.close("launcher");
    ctx.setChatView(mountChatView({
      root: shell.regions.chatMount,
      // One message area: the chat view raises into the shell's bar and mounts none of its own.
      messages: shell.messages,
      // The standalone authority now accepts the root-chat
      // approval toggle; the fact stays on the owning aggregate.
      // The auth card copies through this bridge — never the clipboard directly.
      // The browser shell reports its per-tab viewport on a
      // trailing scroll idle; the native VSIX mount never passes this.
          // The server now accepts the shared
      // option intents, so the already-built session-controls cluster is offered.
      capabilities: createWebappChatCapabilities(text => ctx.browserActions.copyText(text), (name, text) => ctx.browserActions.saveText(name, text), chatId => ctx.openLauncher(chatId), ctx.uncommitted, ctx.worktrees),
      memory,
      bridge: {
        post: ctx.postToHost,
        subscribe: listener => {
          const decorate = ctx.decorateHostFrame;
          return ctx.bridge.on(decorate === undefined ? listener : message => listener(decorate(message)));
        },
        // The browser has no host-state mirror, so a resized
        // composer survives reload through localStorage (per browser).
        getState: () => {
          const composerHeight = readStoredComposerHeight();
          return composerHeight === undefined ? undefined : { composerHeight };
        },
        setState: writeStoredComposerHeight,
        // A mount exists because the server presented something: that frame is on
        // its way to it, and asking again would show the same chat twice.
        ready: () => {},
      },
    }));
    shell.showSurface("chat");
  }

  /** Replace ONLY the Chat region's mount. Focus is restored to
   * the new composer only when the previously focused node lived inside the old
   * mount and was therefore removed. */
  let focusAfterSwitch = ctx.focusFirstChat === true;
  let awaitingFirstChat = focusAfterSwitch;
  function switchChatMount(): void {
    const focused = typeof document !== "undefined" ? document.activeElement : null;
    awaitingFirstChat = false;
    focusAfterSwitch = focused !== null && shell.regions.chatMount.contains(focused);
    // The outgoing root's base is no longer installed here; the
    // next presentation of it re-establishes one with its own snapshot.
    const currentChatId = ctx.session.currentChatId;
    if (currentChatId !== undefined) ctx.revisions.forget(currentChatId);
    ctx.chatView()?.dispose();
    ctx.setChatView(undefined);
    // Truthful until the host's snapshot for the new root arrives (§10 rules).
    ctx.localStatus.raise("chat.loading", { kind: "app" }, undefined, { key: LOCAL_KEYS.loading });
    ctx.setDisplay("loading");
  }

  /** The retired chat has no reading position left to report; a stale mount
   * would report one for it on the next presentation. */
  function retireStoppedChat(): void {
    ctx.chatView()?.retire();
  }

  /** A host restore draft that arrives before/after the mount install. */
  let pendingRestoreDraft: { chatId: string; text: string } | undefined;

  /** Apply a restore-tail draft once its chat is presented. */
  function applyRestoredDraft(): void {
    const pending = pendingRestoreDraft;
    const chatView = ctx.chatView();
    if (pending === undefined || pending.chatId !== ctx.session.currentChatId || chatView === undefined) return;
    pendingRestoreDraft = undefined;
    chatView.update({ t: DRAFT_RECOVERED, chatId: pending.chatId, text: pending.text, source: "restore" });
  }

  function noteDraft(chatId: string, text: string): void {
    pendingRestoreDraft = { chatId, text };
  }

  function noteAnswer(message: Record<string, unknown>): void {
    if (message.t !== "submission-state" || typeof message.chatId !== "string") return;
    memory.submissions.of(message.chatId).answer(message.state as SubmissionState);
  }

  function focusChatComposer(): void {
    shell.regions.chatMount.querySelector<HTMLElement>("[data-role='composer-input']")?.focus();
  }

  function focusAfterRootReveal(): void {
    const slot = shell.regions.chatMount.querySelector<HTMLElement>("[data-role='interaction-slot']");
    const target = (slot === null ? undefined : focusableIn(slot)[0])
      ?? shell.regions.chatMount.querySelector<HTMLElement>("[data-role='composer-input']")
      ?? document.getElementById("new-conversation");
    target?.focus();
  }

  function consumeFocusAfterSwitch(): void {
    if (!focusAfterSwitch) return;
    focusChatComposer();
    if (!awaitingFirstChat) { focusAfterSwitch = false; return; }
    // After a page load the composer can still be hidden behind the loading
    // surface: try again with the next frame, unless the user went elsewhere.
    const focused = document.activeElement;
    if (focused !== null && focused !== document.body) awaitingFirstChat = focusAfterSwitch = false;
  }

  return {
    ensure: ensureChatView,
    switchRoot: switchChatMount,
    retireStopped: retireStoppedChat,
    noteDraft,
    noteAnswer,
    applyRestoredDraft,
    focusComposer: focusChatComposer,
    consumeFocusAfterSwitch,
    focusAfterRootReveal,
    /** Host messages reach the shell's bar directly; re-place the mounted view's field markers. */
    refreshMarkers: () => ctx.chatView()?.refreshMarkers(),
  };
}
