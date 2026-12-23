// "Search earlier messages": what the user sent in any chat of this project.

import { noPromptsText, PROMPT_SEARCH_COPY, searchPrompts } from "../presentation/promptSearch.js";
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
