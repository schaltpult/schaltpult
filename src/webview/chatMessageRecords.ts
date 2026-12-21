// The message-bar records cluster out of mountChatView: the mount-owned bar,
// the record entries the bar points at, notice rows and the pending cross-chat
// jump. State lives inside the factory; exposed collections and the pendingJump
// accessor stay live (never copied at construction).

import { h } from "./dom.js";
import { buildPanelLite } from "./statusBar.js";
import { cssEscape } from "./cssEscape.js";
import { createHostMessageFeed } from "./hostMessages.js";
import { createMessageBarHandle, type MessageBarHandle } from "./messageView.js";
import type { FieldRef, MessageAnchor, UserMessage } from "../messages/model.js";
import { OPEN_CHAT_ACTION_ID, chatOfMessage } from "../messages/messageActions.js";
import type { BarView, ScopeNames } from "../presentation/messagePlacement.js";
import { recordFromItem, recordMessage } from "./legacyMessages.js";
import type { createChatViewState } from "./chatViewState.js";

export type ChatMessageRecordsPort = {
  readonly root: HTMLElement;
  readonly injectedMessages: MessageBarHandle | undefined;
  readonly viewState: ReturnType<typeof createChatViewState>;
  byId(id: string): HTMLElement | null;
  findIdOr(id: string): HTMLElement | undefined;
  emit(command: string, extra?: Record<string, unknown>): void;
};

export function createChatMessageRecords(port: ChatMessageRecordsPort) {
  const { root, injectedMessages, viewState, byId, findIdOr, emit } = port;
// --- Message bar (messages refactor 2C) ---------------------------------------
//
// The legacy display frames reach the message bar through the pure adapter in
// legacyMessages.ts. The mount owns the bar only when the shell did not pass
// one in; either way it clears what it raised when it goes.

const ownBar = injectedMessages === undefined;
const messages: MessageBarHandle = injectedMessages ?? createMessageBarHandle({ mount: root });
/** Keys this mount raised, so dispose clears exactly its own entries. */
const ownedKeys = new Set<string>();
/** The host MessageCenter's messages (3A) live beside the adapter's entries: they
 * are replaced by `messages` snapshots and never touched by the legacy frames. */
const hostMessages = createHostMessageFeed(messages, () => Date.now());
const chatTitles = new Map<string, string>();
const childNames = new Map<string, string>();
/** Record entries (timeline rows the bar points at), by message key. */
const records = new Map<string, { rowId: string; chatId: string; childId?: string }>();
let localRowSeq = 0;

function now(): number {
  return Date.now();
}

function raise(message: UserMessage): void {
  ownedKeys.add(message.key);
  messages.set(message);
}

function withdraw(key: string): void {
  if (!ownedKeys.delete(key)) return;
  records.delete(key);
  messages.clear(key);
}

/** Keep the bar the last child of the root: a view render empties the root and
 * later appends land after it. Only a bar this mount owns is placed here. */
function keepBarLast(): void {
  if (!ownBar) return;
  const element = messages.element;
  if (element.parentElement !== root || element.nextElementSibling !== null) root.appendChild(element);
}

function isLivePhase(phase: string): boolean {
  return phase === "running" || phase === "cancelRequested";
}

function barView(): BarView {
  return {
    ...(viewState.session.currentChatId !== "" ? { chatId: viewState.session.currentChatId } : {}),
    ...(viewState.session.childSelection !== null ? { childId: viewState.session.childSelection.childId } : {}),
  };
}

/** The picker a field names: by config id, or by the option name `option-error` reports. */
function pickerFor(name: string): { id: string; name: string } | undefined {
  const pickers = buildPanelLite(viewState.session.sessionOptions).blocks.flatMap((b) => b.pickers);
  return pickers.find((p) => p.id === name) ?? pickers.find((p) => p.name === name);
}

const barNames: Partial<ScopeNames> = {
  chat: (chatId) => chatTitles.get(chatId) ?? chatId,
  child: (chatId, childId) => childNames.get(`${chatId}\u0000${childId}`) ?? childId,
  field: (field) => {
    if (field === "composer") return "Composer";
    if (field.startsWith("option:")) {
      const name = field.slice("option:".length);
      return `${pickerFor(name)?.name ?? name} picker`;
    }
    if (field.startsWith("attachment:")) return "Attachment";
    return field.slice(field.indexOf(":") + 1);
  },
};

function rowIn(timeline: HTMLElement | null, rowId: string): HTMLElement | null {
  if (timeline === null) return null;
  return timeline.querySelector<HTMLElement>(`[data-id="${cssEscape(rowId)}"]`)
    ?? timeline.querySelector<HTMLElement>(`[data-message-row="${cssEscape(rowId)}"]`)
    ?? null;
}

/** A chat-scoped toned notice: the timeline row stays as before; the bar gets a record entry. */
function appendNoticeRow(chatId: string, childId: string | undefined, tone: "error" | "warning", text: string): void {
  const rowId = `notice-row-${++localRowSeq}`;
  const row = h("div", `row notice tone-${tone}`);
  row.dataset.messageRow = rowId;
  row.textContent = text;
  byId("timeline")?.appendChild(row);
  viewState.handles.timelineView?.refreshViewport();
  raiseRecord(chatId, childId, { type: "notice", id: rowId, text, tone });
}

function raiseRecord(chatId: string, childId: string | undefined, item: { type?: unknown; id?: unknown; text?: unknown; tone?: unknown }): void {
  const source = recordFromItem(chatId, childId, item);
  if (source === undefined) return;
  const message = recordMessage(source, now());
  records.set(message.key, { rowId: source.rowId, chatId, ...(childId !== undefined ? { childId } : {}) });
  raise(message);
}

function dropRecordRow(chatId: string, childId: string | undefined, rowId: string): void {
  for (const [key, record] of [...records]) {
    if (record.rowId === rowId && record.chatId === chatId && record.childId === childId) withdraw(key);
  }
}

/** A new turn started for the chat: its earlier records are no longer current. */
function clearRecords(chatId: string): void {
  for (const [key, record] of [...records]) if (record.chatId === chatId) withdraw(key);
}

/** After a replay: records whose row is gone have nothing to point at. */
function pruneRecords(chatId: string, childId: string | undefined): void {
  const timeline = byId("timeline");
  for (const [key, record] of [...records]) {
    if (record.chatId !== chatId || record.childId !== childId) continue;
    if (rowIn(timeline, record.rowId) === null) withdraw(key);
  }
}

/** A Jump to for a message of another chat: the row to scroll to once that chat is on screen. */
let pendingJump: { chatId: string; rowId: string } | null = null;

function jumpToRow(anchor: Extract<MessageAnchor, { kind: "timeline" }>, message: UserMessage): void {
  const chatId = chatOfMessage(message);
  if (chatId !== undefined && chatId !== viewState.session.currentChatId) {
    // The row belongs to a chat that is not on screen: ask the host to show that chat,
    // then scroll when its view arrives. The entry stays until the user is there.
    pendingJump = { chatId, rowId: anchor.rowId };
    emit("message/action", { key: message.key, actionId: OPEN_CHAT_ACTION_ID });
    return;
  }
  scrollToRow(anchor.rowId);
}

function scrollToRow(rowId: string): void {
  const anchor = { rowId };
  rowIn(byId("timeline"), anchor.rowId)?.scrollIntoView({ block: "center" });
  // The user went there: the entry has done its job.
  for (const [key, record] of [...records]) if (record.rowId === anchor.rowId) withdraw(key);
  // A record the host raised (4A) is cleared by the host with the next turn; here it only leaves the bar.
  for (const entry of messages.entries()) {
    if (entry.owner === "host" && entry.lifetime === "record" && entry.anchor?.kind === "timeline" && entry.anchor.rowId === anchor.rowId
      && entry.scope.kind === "chat" && entry.scope.chatId === viewState.session.currentChatId && entry.scope.childId === viewState.session.childSelection?.childId) {
      messages.clear(entry.key);
    }
  }
}

function goToCard(anchor: Extract<MessageAnchor, { kind: "card" }>): void {
  const card = byId(anchor.cardId);
  if (card === null) return;
  const target = card.querySelector<HTMLElement>("button, [tabindex]");
  if (target !== null) target.focus();
  card.scrollIntoView({ block: "nearest" });
}

function focusMessageField(field: FieldRef): void {
  if (field === "composer" || field.startsWith("attachment:")) {
    viewState.compose.handle?.focus();
    return;
  }
  if (!field.startsWith("option:")) return;
  const picker = pickerFor(field.slice("option:".length));
  const control = Array.from(findIdOr("status-bar")?.querySelectorAll<HTMLElement>(".session-control") ?? [])
    .find((c) => c.dataset.configId === picker?.id);
  (control?.querySelector<HTMLElement>("input") ?? control)?.focus();
}

const unbindMessages = messages.bind({
  view: barView,
  names: barNames,
  onAction: (message, actionId) => {
    // A host-owned message's buttons are the host's to run (VS Code: this mount owns the bar).
    if (message.owner === "host" && ownBar) emit("message/action", { key: message.key, actionId });
  },
  onDismiss: (message) => {
    // Host-owned: the host saves the dismissal (key + episode) and withdraws the message.
    if (message.owner === "host") {
      if (ownBar) emit("message/dismiss", { key: message.key, ...(message.episode !== undefined ? { episode: message.episode } : {}) });
      return;
    }
  },
  focusField: focusMessageField,
  jumpTo: jumpToRow,
  goTo: goToCard,
});

  return {
    ownBar,
    messages,
    ownedKeys,
    hostMessages,
    chatTitles,
    childNames,
    get pendingJump() { return pendingJump; },
    set pendingJump(next: { chatId: string; rowId: string } | null) { pendingJump = next; },
    now,
    raise,
    keepBarLast,
    isLivePhase,
    rowIn,
    appendNoticeRow,
    raiseRecord,
    dropRecordRow,
    clearRecords,
    pruneRecords,
    scrollToRow,
    unbind: unbindMessages,
  };
}
