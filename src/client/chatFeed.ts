// The displayed chat for a client that renders from data alone: one model, one
// transcript, and the frames that change them. The DOM renderer has its own
// dispatch (`src/webview/chatMount.ts`), because each of its frames also moves
// focus, scroll or a mounted component; both apply frames through the same
// functions of `chatModel.ts`.

import type { ChatHeaderView, ChildFactsView, HostMessage } from "../wire/protocol.js";
import {
  applyAttachments,
  applyAttachmentsUnavailable,
  applyInteractions,
  applyLoadOverlay,
  applyOptionError,
  applyQueuedPrompts,
  applyRecovery,
  applyRestart,
  applySessionMeta,
  applyTurn,
  applyTurnHealth,
  applyUrlOpenResult,
  chatSeedOf,
  createChatModel,
  dropForeignRecovery,
  frameInScope,
  noteCrashRow,
  presentChat,
  presentChild,
  type ChatModel,
  type HostFrame,
} from "./chatModel.js";
import { createTranscript, type Transcript, type TranscriptChange } from "./transcript.js";

/** What the presented view is; `setup` is a consent or add-agent screen. */
export type ChatSurface = "none" | "chat" | "child" | "setup";

/** Questions the host asks outside the interaction cards. */
export type ChatPrompts = {
  consent: Extract<HostMessage, { t: "view"; view: "consent" }> | undefined;
  auth: HostFrame<"auth"> | undefined;
  /** Closing needs a decision; the host's reason, if it gave one. */
  close: { text?: string } | undefined;
};

/** The displayed subagent. `unavailable`: nothing of it was kept. */
export type ChildFacts = ChildFactsView & { unavailable?: true; recovery?: string };

export type ChatFeed = {
  readonly model: ChatModel;
  readonly transcript: Transcript;
  readonly prompts: ChatPrompts;
  surface(): ChatSurface;
  header(): ChatHeaderView | null;
  child(): ChildFacts | undefined;
  /** Favourite values of the displayed chat's agent, by option id. */
  favorites(): Readonly<Record<string, readonly string[]>>;
  /** The rows this frame changed; `none` when it only changed facts or nothing. */
  apply(frame: HostMessage): TranscriptChange;
  /** The displayed chat is gone. */
  close(): TranscriptChange;
};

const NONE: TranscriptChange = { kind: "none" };

export function createChatFeed(): ChatFeed {
  const model = createChatModel();
  const transcript = createTranscript();
  let surface: ChatSurface = "none";
  let header: ChatHeaderView | null = null;
  let child: ChildFacts | undefined;
  let favorites: Readonly<Record<string, readonly string[]>> = {};
  const prompts: ChatPrompts = { consent: undefined, auth: undefined, close: undefined };

  function present(frame: HostFrame<"view">): TranscriptChange {
    const sameTarget = frame.view === "show-chat"
      ? frameInScope(model, frame)
      : frame.view === "show-child" && frameInScope(model, frame);
    // The host pushes the prompts of the presented chat again.
    prompts.consent = frame.view === "consent" ? frame : undefined;
    prompts.auth = undefined;
    prompts.close = undefined;
    child = frame.view === "show-child" ? frame : undefined;
    favorites = frame.view === "show-chat" ? frame.modelFavorites ?? {} : {};
    if (frame.view === "show-chat") {
      surface = "chat";
      header = frame.header ?? null;
      model.session.childSelection = null;
      presentChat(model, frame.chatId, chatSeedOf(frame));
      dropForeignRecovery(model, frame.chatId);
    } else if (frame.view === "show-child") {
      surface = "child";
      header = null;
      presentChild(model, frame.chatId, frame.childId);
    } else {
      surface = frame.view === "welcome" ? "none" : "setup";
      header = null;
      model.session.childSelection = null;
      model.session.currentChatId = "";
    }
    // The snapshot that follows replaces the rows; keeping them until then
    // spares a same-chat re-presentation an empty frame.
    return sameTarget ? NONE : transcript.clear();
  }

  function applyOp(frame: HostFrame<"op">): TranscriptChange {
    if (!frameInScope(model, frame)) return NONE;
    if (frame.op.kind === "append" && frame.op.item?.type === "crash") noteCrashRow(model);
    return transcript.apply(frame.op);
  }

  function applySnapshot(frame: HostFrame<"snapshot">): TranscriptChange {
    if (!frameInScope(model, frame)) return NONE;
    if (frame.items.some(item => item.type === "crash")) noteCrashRow(model);
    return transcript.replace(frame);
  }

  /** The header travels whole with some frames and in parts with others. */
  function patchHeader(patch: Partial<ChatHeaderView>): void {
    if (header !== null) header = { ...header, ...patch };
  }

  function applyFacts(frame: HostMessage): void {
    switch (frame.t) {
      case "session-meta":
        if (applySessionMeta(model, frame) === undefined) return;
        model.session.bannerText = frame.bannerTitle;
        if (frame.header !== undefined && frame.header !== null) header = frame.header;
        else patchHeader({ title: frame.bannerTitle });
        return;
      case "turn":
        if (applyTurn(model, frame) === undefined) return;
        patchHeader({
          ...(typeof frame.stateWord === "string" ? { stateWord: frame.stateWord } : {}),
          ...(frame.account === undefined ? {} : { account: frame.account }),
          ...(frame.quota === undefined ? {} : { quota: frame.quota }),
          ...(frame.forkOffered === undefined ? {} : { forkOffered: frame.forkOffered }),
        });
        return;
      case "background":
        if (frameInScope(model, frame)) patchHeader({ backgroundText: frame.text, backgroundItems: frame.items ?? [] });
        return;
      case "child-facts":
        if (child !== undefined && frameInScope(model, frame)) child = { ...frame, ...(child.recovery === undefined ? {} : { recovery: child.recovery }) };
        return;
      case "child-recovery":
        if (child === undefined || !frameInScope(model, frame)) return;
        if (frame.kind === "none") delete child.recovery;
        else child = { ...child, recovery: frame.text };
        return;
      case "model-favorites":
        if (frame.chatId === model.session.currentChatId) favorites = frame.favorites;
        return;
      case "load/overlay": applyLoadOverlay(model, frame); return;
      case "interactions": applyInteractions(model, frame); return;
      case "url-open-result": applyUrlOpenResult(model, frame); return;
      case "chat-attachments": applyAttachments(model, frame); return;
      case "attachments-unavailable": applyAttachmentsUnavailable(model, frame); return;
      case "queued-prompts": applyQueuedPrompts(model, frame); return;
      case "option-error": applyOptionError(model, frame); return;
      case "recovery": applyRecovery(model, frame); return;
      case "restart": applyRestart(model, frame); return;
      case "turn-health": applyTurnHealth(model, frame); return;
      case "auth":
        if (frameInScope(model, { chatId: frame.chatId })) prompts.auth = frame.state === "none" ? undefined : frame;
        return;
      case "close/confirm":
        if (frame.chatId === model.session.currentChatId) prompts.close = frame.text === undefined ? {} : { text: frame.text };
        return;
      default: return; // A frame this client does not show yet.
    }
  }

  function close(): TranscriptChange {
    surface = "none";
    header = null;
    child = undefined;
    favorites = {};
    prompts.consent = undefined;
    prompts.auth = undefined;
    prompts.close = undefined;
    model.session.childSelection = null;
    model.session.currentChatId = "";
    return transcript.clear();
  }

  return {
    model,
    transcript,
    prompts,
    surface: () => surface,
    header: () => header,
    child: () => child,
    favorites: () => favorites,
    apply(frame) {
      if (frame.t === "view") return present(frame);
      if (frame.t === "snapshot") return applySnapshot(frame);
      if (frame.t === "op") return applyOp(frame);
      applyFacts(frame);
      return NONE;
    },
    close,
  };
}
