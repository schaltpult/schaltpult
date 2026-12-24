// Prompts the user keeps under a name, for all projects. The rules are here;
// where the list is stored is each host's own (`load`, `save`).

import { isPlainObject } from "../util/guards.js";
import { errorMessage } from "../util/errorMessage.js";
import type { NamedPrompt, SavedPromptsAnswer } from "../wire/protocol.js";

export const SAVED_PROMPTS_VERSION = 1;
export const MAX_SAVED_PROMPTS = 200;
export const MAX_PROMPT_NAME = 80;
export const MAX_SAVED_PROMPT_LENGTH = 100_000;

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

export const cleanPromptName = (name: string): string => name.replace(/\s+/g, " ").trim();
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
  let tail: Promise<unknown> = Promise.resolve();
  let latched = false;

  /** Read each time: another window or server may share the document. */
  async function read(): Promise<NamedPrompt[]> {
    const stored = await storage.load();
    if (stored === undefined) return [];
    if (!isPlainObject(stored) || stored.version !== SAVED_PROMPTS_VERSION || !Array.isArray(stored.prompts)) {
      throw new Error("the stored list is not readable");
    }
    return stored.prompts.filter(isNamedPrompt).map(({ name, text }) => ({ name, text }));
  }

  function run(change?: (prompts: NamedPrompt[]) => NamedPrompt[] | string): Promise<SavedPromptsAnswer> {
    const work = tail.then(async (): Promise<SavedPromptsAnswer> => {
      let prompts: NamedPrompt[] = [];
      try {
        prompts = await read();
        const next = change?.(prompts);
        if (typeof next === "string") return { prompts, problem: next };
        if (next === undefined) return { prompts };
        if (latched) return { prompts, problem: "The application is being reset." };
        await storage.save({ version: SAVED_PROMPTS_VERSION, prompts: next });
        return { prompts: next };
      } catch (error) {
        // A list that cannot be read is never replaced by an empty one.
        return { prompts, problem: `The saved prompts could not be ${change === undefined ? "read" : "changed"}: ${errorMessage(error)}` };
      }
    });
    tail = work;
    return work;
  }

  return {
    answer: () => run(),
    set: (rawName, text) => run(prompts => {
      const name = cleanPromptName(rawName);
      if (name === "" || name.length > MAX_PROMPT_NAME) return `A name has 1 to ${MAX_PROMPT_NAME} characters.`;
      if (text.trim() === "" || text.length > MAX_SAVED_PROMPT_LENGTH) return "The text is empty or too long.";
      const others = prompts.filter(prompt => !sameName(prompt.name, name));
      if (others.length >= MAX_SAVED_PROMPTS) return `At most ${MAX_SAVED_PROMPTS} prompts can be saved.`;
      return [...others, { name, text }].sort((a, b) => a.name.localeCompare(b.name));
    }),
    remove: name => run(prompts => prompts.filter(prompt => prompt.name !== name)),
    flush: async () => { await tail; },
    latch: () => { latched = true; },
  };
}
