// What a client remembers about its chats while it runs, over the mounts of
// the chat view: the web app mounts a new one for every chat.

import { createSubmissions, type Submissions } from "../client/composerSubmission.js";
import { createContextNotices, type ContextNotices } from "./contextNotice.js";
import { createReviewNotes, type ReviewNotes } from "./reviewNotes.js";

export type ChatMemory = {
  readonly contextNotices: ContextNotices;
  reviewNotes(chatId: string): ReviewNotes;
  /** Whole texts of message boxes, by chat, where the host takes only the beginning as a draft. */
  readonly longTexts: Map<string, string>;
  readonly submissions: Submissions;
};

export function createChatMemory(): ChatMemory {
  const notes = new Map<string, ReviewNotes>();
  return {
    contextNotices: createContextNotices(),
    longTexts: new Map(),
    submissions: createSubmissions(),
    reviewNotes(chatId) {
      const known = notes.get(chatId);
      if (known !== undefined) return known;
      const created = createReviewNotes();
      notes.set(chatId, created);
      return created;
    },
  };
}
