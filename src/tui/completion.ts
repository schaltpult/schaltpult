// What the message box completes: slash commands of the agent at the start of
// the message, and project files after an `@`.

import type { AutocompleteItem, AutocompleteProvider, AutocompleteSuggestions } from "@earendil-works/pi-tui";
import type { FilesEntryView } from "../files/contract.js";
import { createFileMatcher, typedFilePath } from "../presentation/fileReferences.js";
import { isSlashPrefix, rankMatches, type SlashCommandLite } from "../presentation/slashCommands.js";
import { cleanLine, cleanText } from "./sanitize.js";

export type CompletionSource = {
  commands(): readonly SlashCommandLite[];
  listFiles(directory: string): Promise<readonly FilesEntryView[]>;
};

/** A choice goes into the message box as it is, which draws it. A name with
 * control characters is not offered: cleaned, it would name something else. */
const isDrawable = (text: string): boolean => cleanText(text) === text;

export function createCompletion(source: CompletionSource): AutocompleteProvider {
  function commandItems(typed: string): AutocompleteSuggestions | null {
    const matches = rankMatches(source.commands().filter(command => isDrawable(command.name)), typed.slice(1).toLowerCase());
    if (matches.length === 0) return null;
    return {
      prefix: typed,
      items: matches.map(command => ({
        value: `/${command.name}`, label: `/${cleanLine(command.name)}`, description: cleanLine(command.description),
      })),
    };
  }

  const match = createFileMatcher(source.listFiles);
  async function fileItems(path: string): Promise<AutocompleteSuggestions | null> {
    const items = (await match(path)).filter(({ value }) => isDrawable(value)).map(({ value, name }): AutocompleteItem => ({ value, label: cleanLine(name) }));
    return items.length === 0 ? null : { prefix: `@${path}`, items };
  }

  return {
    triggerCharacters: ["@"],
    async getSuggestions(lines, cursorLine, cursorCol, { signal }) {
      const before = (lines[cursorLine] ?? "").slice(0, cursorCol);
      if (cursorLine === 0 && isSlashPrefix(before)) return commandItems(before);
      const typed = typedFilePath(before);
      if (typed === undefined) return null;
      const found = await fileItems(typed);
      return signal.aborted ? null : found;
    },
    applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
      const line = lines[cursorLine] ?? "";
      // After a directory the completion goes on inside it.
      const text = item.value.endsWith("/") ? item.value : `${item.value} `;
      const start = cursorCol - prefix.length;
      const next = [...lines];
      next[cursorLine] = line.slice(0, start) + text + line.slice(cursorCol).replace(/^ /, "");
      return { lines: next, cursorLine, cursorCol: start + text.length };
    },
    // Tab moves the focus; it completes only while the menu is open.
    shouldTriggerFileCompletion: () => false,
  };
}
