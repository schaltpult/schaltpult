// The read state a project shares with every connection of that project and
// with the project feed of the other projects. It uses the same model as the
// per-connection state (`createReadStates`) and reports only a change of an
// unread flag, never every streamed append.

import type { ProjectFactEvent } from "../application/projectFacts.js";
import { chatChildKey } from "../util/chatChildKey.js";
import { createEmitter } from "../util/emitter.js";
import { createReadStates } from "./readState.js";

export type SharedReadStates = {
  unread(chatId: string): boolean;
  childUnread(chatId: string, childId: string): boolean;
  /** Records one project fact: timeline appends mark unseen, membership prunes. */
  noteEvent(event: ProjectFactEvent): void;
  ack(chatId: string, revision: number): void;
  ackChild(chatId: string, childId: string, revision: number): void;
  markUnread(chatId: string): void;
  opened(chatId: string): void;
  readAll(): void;
  /** Fires after an unread flag changed. */
  onChange(listener: () => void): () => void;
  dispose(): void;
};

export function createSharedReadStates(): SharedReadStates {
  const roots = createReadStates();
  const children = createReadStates();
  const changed = createEmitter<[]>();

  function flipRoot(chatId: string, run: () => void): void {
    const before = roots.unread(chatId);
    run();
    if (roots.unread(chatId) !== before) changed.emit();
  }

  function flipChild(chatId: string, childId: string, run: (key: string) => void): void {
    const key = chatChildKey(chatId, childId);
    const before = children.unread(key);
    run(key);
    if (children.unread(key) !== before) changed.emit();
  }

  function noteAppend(chatId: string, revision: number, itemId: string): void {
    flipRoot(chatId, () => { roots.noteAppend(chatId, revision, itemId); });
  }

  function noteChildAppend(chatId: string, childId: string, revision: number, itemId: string): void {
    flipChild(chatId, childId, key => { children.noteAppend(key, revision, itemId); });
  }

  function prune(liveChatIds: readonly string[]): void {
    const live = new Set(liveChatIds);
    roots.prune(live);
    children.prune(children.keys().filter(key => live.has(key.split("\u0000")[0]!)));
  }

  function noteEvent(event: ProjectFactEvent): void {
    if (event.type === "membership") {
      prune(event.chatIds);
      return;
    }
    if (event.type !== "aggregate") return;
    if (event.seam === "emit") {
      const envelope = event.args[0];
      const op = envelope.op;
      if (op?.kind === "append" && typeof op.item?.id === "string" && typeof envelope.rev === "number") {
        noteAppend(event.chatId, envelope.rev, op.item.id);
      }
    } else if (event.seam === "onChildOp") {
      const envelope = event.args[0];
      const op = envelope.op;
      if (op.kind === "append" && typeof op.item.id === "string") {
        noteChildAppend(envelope.rootChatId, envelope.childId, envelope.rev, op.item.id);
      }
    }
  }

  return {
    unread: chatId => roots.unread(chatId),
    childUnread: (chatId, childId) => children.unread(chatChildKey(chatId, childId)),
    noteEvent,
    ack: (chatId, revision) => flipRoot(chatId, () => { roots.ack(chatId, revision); }),
    ackChild: (chatId, childId, revision) => flipChild(chatId, childId, key => { children.ack(key, revision); }),
    markUnread: chatId => flipRoot(chatId, () => { roots.markUnread(chatId); }),
    opened: chatId => flipRoot(chatId, () => { roots.opened(chatId); }),
    readAll() {
      const hadUnread = roots.keys().some(chatId => roots.unread(chatId))
        || children.keys().some(key => children.unread(key));
      roots.readAll();
      children.readAll();
      if (hadUnread) changed.emit();
    },
    onChange: listener => changed.on(listener),
    dispose() {
      changed.clear();
    },
  };
}
