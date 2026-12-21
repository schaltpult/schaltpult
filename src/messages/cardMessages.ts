// Card headlines raised by the host (messages refactor 4D). Pure: no DOM, no
// vscode, no node.
//
// Interactive cards (stalled warning, recovery, restart lease, sign-in, child
// recovery) stay cards: they take input. Their headline sentence is a sticky
// message on a stable key, so the bar lists it with "Go to" and a screen reader
// hears the state change once. The host owns it: it is raised from the same
// facts the card is projected from and cleared when the card state goes to
// `none`, so a reload or a second tab rebuilds exactly what is true.
//
// Two shapes:
//   - chat-wide conditions (stalled, recovery, sign-in) are keyed by chat and
//     raised from the chat's own state, whichever tab or panel shows it;
//   - per-view cards (the armed Restart lease, a subagent's recovery banner)
//     are derived from the frames posted to one view (`createCardObserver`), and
//     withdrawn when that view moves on.

import type { HostMessage, RecoveryKind } from "../wire/protocol.js";
import type { AuthCardFailure, AuthCardState } from "./catalog.js";
import type { StatusSink } from "./deliveryMessages.js";
import type { MessageAnchor, MessageCode, MessageScope } from "./model.js";

/** `data-role` / id of the card element the "Go to" action focuses. */
export const CARD_RECOVERY = "recovery-card";
export const CARD_RESTART = "restart-card";
export const CARD_STALLED = "stalled-card";
export const CARD_AUTH = "auth-card";
export const CARD_AUTH_ROW = "auth-required-row";
export const CARD_CHILD_RECOVERY = "child-recovery-banner";

const cardAnchor = (cardId: string): MessageAnchor => ({ kind: "card", cardId });
const chatScope = (chatId: string, childId?: string): MessageScope =>
  childId === undefined ? { kind: "chat", chatId } : { kind: "chat", chatId, childId };

// ---- keys -------------------------------------------------------------------

export function stalledKey(chatId: string): string {
  return `card:stalled:${chatId}`;
}

export function recoveryCardKey(chatId: string): string {
  return `card:recovery:${chatId}`;
}

export function authCardKey(chatId: string): string {
  return `card:auth:${chatId}`;
}

/** Per-view keys carry the tab (web app) so two tabs of one project never share a lease. */
function viewKey(kind: string, tabId: string | undefined, ...rest: string[]): string {
  return ["card", kind, ...(tabId === undefined ? [] : [tabId]), ...rest].join(":");
}

export function restartCardKey(chatId: string, tabId?: string): string {
  return viewKey("restart", tabId, chatId);
}

export function childRecoveryKey(chatId: string, childId: string, tabId?: string): string {
  return viewKey("child-recovery", tabId, chatId, childId);
}

// ---- chat-wide conditions ---------------------------------------------------------

const RECOVERY_CODES = {
  "open-failed": "recovery.open-failed",
  "restore-failed": "recovery.restore-failed",
  unsupported: "recovery.unsupported",
  gone: "recovery.gone",
} as const satisfies Record<Exclude<RecoveryKind, "none">, MessageCode>;

/**
 * The recovery card's headline for a chat: raised while the binding needs
 * recovery, withdrawn when it goes to `none`. The inline "start a new session"
 * confirmation is a step inside the card, not a different condition, so it does
 * not change the headline.
 */
export function syncRecoveryMessage(
  sink: StatusSink,
  chatId: string,
  card: { kind: RecoveryKind; agent: string; cwd: string },
): void {
  const key = recoveryCardKey(chatId);
  if (card.kind === "none") {
    sink.clear(key);
    return;
  }
  const code = RECOVERY_CODES[card.kind];
  const params = card.kind === "unsupported" || card.kind === "gone" ? undefined : { agent: card.agent, cwd: card.cwd };
  sink.raise(code, chatScope(chatId), params, { key, anchor: cardAnchor(CARD_RECOVERY), idempotent: true });
}

/** The sign-in card's headline for a chat; a state of `none` (or no flow) withdraws it. */
export function syncAuthMessage(
  sink: StatusSink,
  chatId: string,
  flow: { state: AuthCardState; failure?: AuthCardFailure } | undefined,
): void {
  const key = authCardKey(chatId);
  if (flow === undefined || flow.state === "none") {
    sink.clear(key);
    return;
  }
  sink.raise("auth.card", chatScope(chatId), {
    state: flow.state,
    ...(flow.failure !== undefined ? { failure: flow.failure } : {}),
  }, {
    key,
    anchor: cardAnchor(flow.state === "dismissed" ? CARD_AUTH_ROW : CARD_AUTH),
    idempotent: true,
  });
}

// ---- per-view cards ----------------------------------------------------------------

/** The structural kinds a subagent recovery message shows for; staging is progress, none is a clear. */
const CHILD_RECOVERY_KINDS: ReadonlySet<string> = new Set(["failed", "request-only", "retired", "unreachable", "unavailable"]);

export type CardObserverOptions = {
  sink: StatusSink;
  /** Web app: the tab the view belongs to (its messages are for that tab only). */
  tabId?: string;
  /** The chat's recovery truth: an open recovery card owns the headline, so the restart lease yields. */
  recoveryKindOf(chatId: string): RecoveryKind;
};

export type CardObserver = {
  /** Derive messages from one frame posted to the view; unrelated frames are ignored. */
  observe(frame: HostMessage): void;
  /** The view is gone (connection closed, panel disposed): withdraw everything it raised. */
  retire(): void;
};

type Raised = { chatId: string; childId?: string };

export function createCardObserver(options: CardObserverOptions): CardObserver {
  const { sink, tabId } = options;
  const raised = new Map<string, Raised>();
  const target = tabId === undefined ? {} : { targetTabId: tabId };

  function withdrawWhere(predicate: (entry: Raised) => boolean): void {
    for (const [key, entry] of [...raised]) {
      if (!predicate(entry)) continue;
      raised.delete(key);
      sink.clear(key);
    }
  }

  function restart(frame: Extract<HostMessage, { t: "restart" }>): void {
    const key = restartCardKey(frame.chatId, tabId);
    if (frame.confirmRestart !== true || options.recoveryKindOf(frame.chatId) !== "none") {
      raised.delete(key);
      sink.clear(key);
      return;
    }
    raised.set(key, { chatId: frame.chatId });
    sink.raise("restart.confirm", chatScope(frame.chatId), {
      agent: frame.agentDisplayName || frame.agentName,
      cwd: frame.cwd,
    }, { key, anchor: cardAnchor(CARD_RESTART), idempotent: true, ...target });
  }

  function childRecovery(frame: Extract<HostMessage, { t: "child-recovery" }>): void {
    const key = childRecoveryKey(frame.chatId, frame.childId, tabId);
    if (!CHILD_RECOVERY_KINDS.has(frame.kind) || frame.text === "") {
      raised.delete(key);
      sink.clear(key);
      return;
    }
    raised.set(key, { chatId: frame.chatId, childId: frame.childId });
    sink.raise("child.recovery", chatScope(frame.chatId, frame.childId), { text: frame.text }, {
      key,
      anchor: cardAnchor(CARD_CHILD_RECOVERY),
      severity: frame.kind === "failed" ? "warning" : "info",
      idempotent: true,
      ...target,
    });
  }

  function view(frame: Extract<HostMessage, { t: "view" }>): void {
    if (frame.view === "show-chat") {
      // The root is shown: its own lease stays (its frames follow), a subagent's banner and
      // another chat's lease do not.
      withdrawWhere(entry => entry.childId !== undefined || entry.chatId !== frame.chatId);
    } else if (frame.view === "show-child") {
      // A subagent is shown: the root's cards are not; another subagent's banner is not.
      withdrawWhere(entry => entry.childId === undefined || entry.chatId !== frame.chatId || entry.childId !== frame.childId);
    } else {
      withdrawWhere(() => true);
    }
  }

  return {
    observe(frame) {
      switch (frame.t) {
        case "restart": return restart(frame);
        case "child-recovery": return childRecovery(frame);
        case "view": return view(frame);
        default: return;
      }
    },
    retire() {
      withdrawWhere(() => true);
    },
  };
}
