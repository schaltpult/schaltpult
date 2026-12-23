// The host-side message center (messages refactor 3A, proposal 3.3). Pure: no
// DOM, no vscode, no node. It owns the live set of sticky and transient
// messages, rebuilt from host state every start, and the dismissals the user
// made (key + episode, saved through the `DismissalStore` port with an expiry).
//
// A producer calls `raise(code, scope, params, opts)` and `clear(key)`; the copy,
// severity, lifetime and dismissibility come from the catalog. Frames reach the
// surface through the `publish` port. Record messages are published but never
// kept: the timeline is their home.

import { TRANSIENT_MS } from "../presentation/messagePlacement.js";
import type { MessageClearFrame, MessageSetFrame } from "../wire/protocol.js";
import type { CatalogParams } from "./catalog.js";
import type { Log } from "../util/log.js";
import { composeMessage, scopeKey } from "./compose.js";
import { DISMISSAL_TTL_MS } from "./dismissals.js";
import type { DismissalStore } from "./dismissals.js";
import type { MessageAction, MessageAnchor, MessageCode, MessageScope, Severity, UserMessage } from "./model.js";


/** What the center publishes; the snapshot (`messages`) is returned by `snapshot()` and sent by the host. */
export type MessageFrame = MessageSetFrame | MessageClearFrame;

/** Who a published frame is for. Absent fields mean every tab of the project. */
export type PublishTarget = {
  /** Only this tab (an acting-tab-only message). */
  targetTabId?: string;
  /** Every tab except this one (the tab that caused the event shows it already). */
  originTabId?: string;
};

export type RaiseOptions = {
  /** Replaces the default key `${code}:${scopeKey}`. */
  key?: string;
  episode?: number;
  detail?: string;
  actions?: MessageAction[];
  anchor?: MessageAnchor;
  diagnosticRef?: number;
  needsAction?: boolean;
  /** Replaces the catalog severity (an agent `notice` brings its own). */
  severity?: Severity;
  /** Shown but never announced: another message already speaks for it. */
  silent?: boolean;
  targetTabId?: string;
  originTabId?: string;
  /**
   * Re-raising an identical live message changes nothing: no repeat count, no
   * frame. For sticky conditions a host re-derives from state (card headlines),
   * where "the same again" is not a repeat of an event.
   */
  idempotent?: boolean;
  /** Runs once when the user dismisses this message (after the dismissal is saved). */
  onDismiss?: () => void;
};

/** What a surface shows: the project (VS Code: the workspace) and the tab asking. */
export type MessageView = {
  projectId?: string;
  /** Other chats' messages are included: they are listed and counted, never hidden. */
  chatId?: string;
  tabId?: string;
};

type RaiseRest<C extends MessageCode> = [CatalogParams[C]] extends [undefined]
  ? [params?: undefined, opts?: RaiseOptions]
  : [params: CatalogParams[C], opts?: RaiseOptions];

export type MessageCenterPorts = {
  /** Debug trace: code, severity and scope of what is raised; never its text. */
  log?: Log;
  now(): number;
  dismissals: DismissalStore;
  publish(frame: MessageFrame, target?: PublishTarget): void;
};

export type MessageCenter = {
  /** Show a message; returns it, or undefined when its (key, episode) was dismissed. */
  raise<C extends MessageCode>(code: C, scope: MessageScope, ...rest: RaiseRest<C>): UserMessage | undefined;
  /** Withdraw one live message; true when it was live. */
  clear(key: string): boolean;
  /** Withdraw every live message of one scope (a chat closed); returns how many. */
  clearScope(scope: MessageScope): number;
  /** The live messages this view shows (dismissed and expired ones excluded). */
  snapshot(view: MessageView): UserMessage[];
  /** A tab went away: withdraw every live message that was addressed to it alone. */
  clearTab(tabId: string): number;
  /** The user dismissed a live, dismissible message: remember it and withdraw it. */
  dismiss(key: string, episode?: number): boolean;
  /** One message by key: a live one, or a record still remembered for merging and "Details". */
  get(key: string): UserMessage | undefined;
};

/** The registry's membership surface used to detect chats leaving the open set. */
type ChatMembership = {
  all(): ReadonlyArray<{ chatId: string }>;
  onChatsChange(callback: (change: { entries: ReadonlyArray<{ chatId: string }> }) => void): () => void;
};

/**
 * Withdraw each chat's message scope when the chat leaves the registry; chats
 * that stay registered keep their messages. Returns the unsubscribe.
 */
export function clearRetiredChatScopes(
  membership: ChatMembership,
  clearScope: MessageCenter["clearScope"],
): () => void {
  let known = new Set(membership.all().map((entry) => entry.chatId));
  return membership.onChatsChange(({ entries }) => {
    const current = new Set(entries.map((entry) => entry.chatId));
    for (const chatId of known) {
      if (!current.has(chatId)) clearScope({ kind: "chat", chatId });
    }
    known = current;
  });
}

/** How long a saved dismissal lasts. */

type Entry = { message: UserMessage; target: PublishTarget; onDismiss?: () => void };

/** Records the center remembers (never in a snapshot): repeats merge into them and "Details" finds them. */
const MAX_REMEMBERED_RECORDS = 200;

/** Does a message of scope `of` fall under the scope `within` being cleared? */
function scopeCovers(within: MessageScope, of: MessageScope): boolean {
  switch (within.kind) {
    case "app":
      return of.kind === "app";
    case "project":
      return of.kind === "project" && of.projectId === within.projectId;
    case "chat":
      // A closed chat takes its subagents and its fields with it.
      if (of.kind === "chat") return of.chatId === within.chatId && (within.childId === undefined || of.childId === within.childId);
      return of.kind === "field" && of.chatId === within.chatId;
    case "field":
      return of.kind === "field" && of.field === within.field && of.chatId === within.chatId && of.projectId === within.projectId;
  }
}

/** Would a raise of `next` change what `previous` shows? (Time and count aside.) */
function sameMessage(previous: UserMessage, next: UserMessage): boolean {
  return previous.code === next.code
    && previous.text === next.text
    && previous.severity === next.severity
    && previous.episode === next.episode
    && previous.needsAction === next.needsAction
    && previous.detail === next.detail
    && JSON.stringify(previous.anchor) === JSON.stringify(next.anchor)
    && JSON.stringify(previous.scope) === JSON.stringify(next.scope)
    && JSON.stringify(previous.actions) === JSON.stringify(next.actions);
}

function inView(message: UserMessage, target: PublishTarget, view: MessageView): boolean {
  if (view.tabId !== undefined) {
    if (target.targetTabId !== undefined && target.targetTabId !== view.tabId) return false;
    if (target.originTabId !== undefined && target.originTabId === view.tabId) return false;
  } else if (target.targetTabId !== undefined) {
    return false;
  }
  if (view.projectId === undefined) return true;
  const scope = message.scope;
  if (scope.kind === "project") return scope.projectId === view.projectId;
  if (scope.kind === "field" && scope.projectId !== undefined) return scope.projectId === view.projectId;
  return true;
}

export function createMessageCenter(ports: MessageCenterPorts): MessageCenter {
  const live = new Map<string, Entry>();
  const records = new Map<string, UserMessage>();

  function remember(message: UserMessage): void {
    records.delete(message.key);
    records.set(message.key, message);
    if (records.size > MAX_REMEMBERED_RECORDS) {
      const oldest = records.keys().next();
      if (!oldest.done) records.delete(oldest.value);
    }
  }

  function prune(): void {
    const at = ports.now();
    for (const [key, entry] of live) {
      if (entry.message.lifetime === "transient" && entry.message.createdAt + TRANSIENT_MS <= at) live.delete(key);
    }
  }

  function publishTarget(opts: RaiseOptions | undefined): PublishTarget {
    return {
      ...(opts?.targetTabId === undefined ? {} : { targetTabId: opts.targetTabId }),
      ...(opts?.originTabId === undefined ? {} : { originTabId: opts.originTabId }),
    };
  }

  function raise<C extends MessageCode>(code: C, scope: MessageScope, ...rest: RaiseRest<C>): UserMessage | undefined {
    const params = rest[0] as CatalogParams[C];
    const opts = rest[1];
    const key = opts?.key ?? `${code}:${scopeKey(scope)}`;
    const episode = opts?.episode;
    if (ports.dismissals.has(key, episode ?? 0)) return undefined;

    prune();
    const at = ports.now();
    const sample = composeMessage(code, scope, params, { ...opts, key }, at);
    const previous = sample.lifetime === "record" ? records.get(key) : live.get(key)?.message;
    if (opts?.idempotent === true && previous !== undefined && sameMessage(previous, sample)) {
      // Nothing changed: keep the entry (and its dismissal hook up to date), publish nothing.
      const entry = live.get(key);
      if (entry !== undefined && opts.onDismiss !== undefined) entry.onDismiss = opts.onDismiss;
      return previous;
    }
    const merges = previous !== undefined
      && previous.text === sample.text
      && previous.episode === episode;
    const message: UserMessage = merges
      ? { ...sample, owner: "host", count: (previous.count ?? 1) + 1 }
      : { ...sample, owner: "host" };
    const target = publishTarget(opts);
    // The timeline is the home of a record: it is shown once and not in a snapshot;
    // only the last of each key is remembered so a repeat merges and Details works.
    if (message.lifetime === "record") remember(message);
    else live.set(key, { message, target, ...(opts?.onDismiss === undefined ? {} : { onDismiss: opts.onDismiss }) });
    ports.log?.debug(`message: raised ${message.code} (severity=${message.severity}, lifetime=${message.lifetime}, scope=${scopeKey(scope)}${message.count === undefined ? "" : `, count=${message.count}`})`);
    ports.publish({ t: "message/set", message }, target);
    return message;
  }

  function withdraw(key: string): boolean {
    const entry = live.get(key);
    if (entry !== undefined) ports.log?.debug(`message: cleared ${entry.message.code} (scope=${scopeKey(entry.message.scope)})`);
    if (entry === undefined) {
      // A record is not live but its entry may still be in a bar: tell it to go.
      const record = records.get(key);
      if (record === undefined) return false;
      records.delete(key);
      ports.publish({ t: "message/clear", key }, {});
      return true;
    }
    live.delete(key);
    ports.publish({ t: "message/clear", key }, entry.target);
    return true;
  }

  return {
    raise,
    clear(key) {
      prune();
      return withdraw(key);
    },
    clearScope(scope) {
      prune();
      let cleared = 0;
      for (const [key, entry] of [...live]) {
        if (scopeCovers(scope, entry.message.scope) && withdraw(key)) cleared += 1;
      }
      return cleared;
    },
    clearTab(tabId) {
      prune();
      let cleared = 0;
      for (const [key, entry] of [...live]) {
        if (entry.target.targetTabId === tabId && withdraw(key)) cleared += 1;
      }
      return cleared;
    },
    snapshot(view) {
      prune();
      const list: UserMessage[] = [];
      for (const { message, target } of live.values()) {
        // A transient is an event: it is never replayed to a tab that
        // (re)connects or reloads. The one exception is a transient addressed to
        // the requesting tab itself (e.g. tab.evicted, raised before that tab's
        // subscription exists): its bind snapshot is how it arrives.
        if (message.lifetime === "transient" && (target.targetTabId === undefined || target.targetTabId !== view.tabId)) continue;
        if (inView(message, target, view)) list.push({ ...message });
      }
      return list;
    },
    dismiss(key, episode) {
      prune();
      const entry = live.get(key);
      if (entry === undefined || !entry.message.dismissible) return false;
      // Only a sticky message with an episode is a state the user can have seen and put
      // away; a transient or episode-less key is raised again for each new event, so a saved
      // dismissal would silently swallow every later raise of that key.
      const dismissedEpisode = episode ?? entry.message.episode;
      if (entry.message.lifetime === "sticky" && dismissedEpisode !== undefined) {
        ports.dismissals.add(key, dismissedEpisode, ports.now() + DISMISSAL_TTL_MS);
      }
      const withdrawn = withdraw(key);
      entry.onDismiss?.();
      return withdrawn;
    },
    get(key) {
      prune();
      const message = live.get(key)?.message ?? records.get(key);
      return message === undefined ? undefined : { ...message };
    },
  };
}
