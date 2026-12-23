// "Search earlier messages": the words and the filter every client shares.

import type { EarlierPrompt } from "../wire/protocol.js";
import { filterTokens, matchesTokens } from "./textFilter.js";

export const PROMPT_SEARCH_COPY = {
  action: "Search earlier messages…",
  title: "Earlier messages",
  help: "What you sent in this project, in any chat; choosing one puts it in the message box",
  placeholder: "Type to search",
  loading: "Loading…",
  empty: "No messages are saved yet.",
  off: "Saving messages is turned off in the settings.",
  noMatch: "No earlier message matches.",
} as const;

/** The chat's title counts too: it is often what one remembers. */
export function searchPrompts(prompts: readonly EarlierPrompt[], query: string): readonly EarlierPrompt[] {
  const tokens = filterTokens(query);
  return tokens.length === 0 ? prompts : prompts.filter(prompt => matchesTokens([prompt.text, prompt.title ?? ""], tokens));
}

/** Why the list is empty. */
export function noPromptsText(found: { total: number; saving: boolean }): string {
  if (found.total > 0) return PROMPT_SEARCH_COPY.noMatch;
  return found.saving ? PROMPT_SEARCH_COPY.empty : PROMPT_SEARCH_COPY.off;
}
