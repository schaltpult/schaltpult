// Prompts the user keeps under a name, for all projects. The rules are here;
// where the list is stored is each host's own (`load`, `save`).

import { createSerializedDocumentStore, type SerializedDocumentOutcome } from "../storage/serializedDocument.js";
import { isPlainObject } from "../util/guards.js";
import { errorMessage } from "../util/errorMessage.js";
import type { NamedPrompt, SavedPromptsAnswer } from "../wire/protocol.js";

export const SAVED_PROMPTS_VERSION = 1;
const MAX_SAVED_PROMPTS = 200;
const MAX_PROMPT_NAME = 80;
const MAX_SAVED_PROMPT_LENGTH = 100_000;

export type SavedPromptsStorage = {
  /** The stored document; undefined when there is none. Throws when it cannot be read. */
  load(): Promise<unknown>;
  save(document: { version: number; prompts: readonly NamedPrompt[] }): Promise<void>;
};

export type SavedPrompts = {
  answer(): Promise<SavedPromptsAnswer>;
  /** Add, or replace the one with this name. */
  set(name: string, text: string): Promise<SavedPromptsAnswer>;
  remove(name: string): Promise<SavedPromptsAnswer>;
  /** Await every change so far. */
  flush(): Promise<void>;
  /** Reset-all: no write from now on. */
  latch(): void;
};

function isNamedPrompt(value: unknown): value is NamedPrompt {
  return isPlainObject(value) && typeof value.name === "string" && value.name !== "" && typeof value.text === "string";
}

const cleanPromptName = (name: string): string => name.replace(/\s+/g, " ").trim();
const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export type SavedPromptsRequest =
  | { command: "chat/saved-prompts" }
  | { command: "chat/saved-prompt-set"; name: string; text: string }
  | { command: "chat/saved-prompt-remove"; name: string };

/** What each host answers to one of the three commands. */
export function savedPromptsAnswer(store: SavedPrompts, request: SavedPromptsRequest): Promise<SavedPromptsAnswer> {
  switch (request.command) {
    case "chat/saved-prompts": return store.answer();
    case "chat/saved-prompt-set": return store.set(request.name, request.text);
    case "chat/saved-prompt-remove": return store.remove(request.name);
  }
}

export function createSavedPrompts(storage: SavedPromptsStorage): SavedPrompts {
  /** Read each time: another window or server may share the document. */
  function parsePrompts(stored: unknown): NamedPrompt[] {
    if (stored === undefined) return [];
    if (!isPlainObject(stored) || stored.version !== SAVED_PROMPTS_VERSION || !Array.isArray(stored.prompts)) {
      throw new Error("the stored list is not readable");
    }
    return stored.prompts.filter(isNamedPrompt).map(({ name, text }) => ({ name, text }));
  }

  const document = createSerializedDocumentStore<NamedPrompt[]>({
    load: () => storage.load(),
    save: prompts => storage.save({ version: SAVED_PROMPTS_VERSION, prompts }),
    version: SAVED_PROMPTS_VERSION,
    parse: parsePrompts,
    latchable: true,
    // A list that cannot be read is never replaced by an empty one.
    readProblem: (error, changing) =>
      `The saved prompts could not be ${changing ? "changed" : "read"}: ${errorMessage(error)}`,
    saveProblem: error => `The saved prompts could not be changed: ${errorMessage(error)}`,
  });

  function answerOf(outcome: SerializedDocumentOutcome<NamedPrompt[]>): SavedPromptsAnswer {
    return outcome.ok
      ? { prompts: outcome.document }
      : { prompts: outcome.document ?? [], problem: outcome.problem };
  }

  return {
    answer: async () => answerOf(await document.read()),
    set: async (rawName, text) => answerOf(await document.change(prompts => {
      const name = cleanPromptName(rawName);
      if (name === "" || name.length > MAX_PROMPT_NAME) return `A name has 1 to ${MAX_PROMPT_NAME} characters.`;
      if (text.trim() === "" || text.length > MAX_SAVED_PROMPT_LENGTH) return "The text is empty or too long.";
      const others = prompts.filter(prompt => !sameName(prompt.name, name));
      if (others.length >= MAX_SAVED_PROMPTS) return `At most ${MAX_SAVED_PROMPTS} prompts can be saved.`;
      return [...others, { name, text }].sort((a, b) => a.name.localeCompare(b.name));
    })),
    remove: async name => answerOf(await document.change(prompts => prompts.filter(prompt => prompt.name !== name))),
    flush: () => document.flush(),
    latch: () => document.latch(),
  };
}
