// The saved prompts as every client shows them.

import type { NamedPrompt } from "../wire/protocol.js";
import { filterTokens, matchesTokens } from "./textFilter.js";

export const SAVED_PROMPTS_COPY = {
  action: "Saved prompts…",
  title: "Saved prompts",
  help: "Texts you keep under a name, in every project",
  empty: "No prompt is saved yet. Write a message, then save it here under a name.",
  noMatch: "No saved prompt matches.",
  loading: "Loading…",
  search: "Type a part of a name or text",
  name: "Name",
  save: "Save the message as a prompt",
  nothingToSave: "Write a message first to save it as a prompt.",
  remove: "Remove",
} as const;

export function searchSavedPrompts(prompts: readonly NamedPrompt[], query: string): readonly NamedPrompt[] {
  const tokens = filterTokens(query);
  return prompts.filter(prompt => matchesTokens([prompt.name, prompt.text], tokens));
}
