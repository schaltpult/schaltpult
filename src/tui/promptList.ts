// "Search earlier messages": what the user sent in any chat of this project.

import { noPromptsText, PROMPT_SEARCH_COPY, searchPrompts } from "../presentation/promptSearch.js";
import { OWN_PROMPTS_COPY, ownPrompts, positionText, searchOwnPrompts } from "../presentation/ownPrompts.js";
import type { EarlierPrompt } from "../wire/protocol.js";
import { cleanLine } from "./sanitize.js";
import type { Theme } from "./theme.js";
import { ListView, type ListRow } from "./views/listView.js";

export type EarlierPrompts = { readonly prompts: readonly EarlierPrompt[]; readonly saving: boolean };

export function promptList(theme: Theme, height: () => number, scrollbars: () => boolean, choose: (text: string) => void): { list: ListView; show(found: EarlierPrompts): void } {
  let prompts: readonly EarlierPrompt[] = [];
  const rows = (query: string): readonly ListRow[] => searchPrompts(prompts, query).map(prompt => ({
    id: String(prompts.indexOf(prompt)),
    label: cleanLine(prompt.text),
    detail: [...(prompt.title === undefined ? [] : [cleanLine(prompt.title)]), new Date(prompt.at).toLocaleString()].join(", "),
  }));
  let empty: string = PROMPT_SEARCH_COPY.loading;
  const list = new ListView({
    theme, title: `${PROMPT_SEARCH_COPY.title}: type a part of one`, empty: () => empty, height, scrollbars, filter: rows,
    onOpen: id => { const prompt = prompts[Number(id)]; if (prompt !== undefined) choose(prompt.text); },
  });
  return {
    list,
    show(found) {
      ({ prompts } = found);
      empty = noPromptsText({ total: 0, saving: found.saving });
      list.setRows(rows(""));
    },
  };
}

/** The user's messages of the displayed chat; `choose` gets the row's id. */
export function ownPromptList(theme: Theme, items: readonly object[], height: () => number, scrollbars: () => boolean, choose: (id: string) => void): ListView {
  const prompts = ownPrompts(items);
  const rows = (query: string): readonly ListRow[] => searchOwnPrompts(prompts, query).map(prompt => ({
    id: prompt.id, label: cleanLine(prompt.firstLine), mark: theme.dim(positionText(prompt)),
  }));
  const list = new ListView({
    theme, title: `${OWN_PROMPTS_COPY.title}: type a part of one`, empty: prompts.length === 0 ? OWN_PROMPTS_COPY.empty : OWN_PROMPTS_COPY.noMatch,
    height, scrollbars, filter: rows, onOpen: choose,
  });
  list.setRows(rows(""));
  return list;
}
