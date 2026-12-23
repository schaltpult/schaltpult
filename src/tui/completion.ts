// What the message box completes: slash commands of the agent at the start of
// the message, and project files after an `@`.

import type { AutocompleteItem, AutocompleteProvider, AutocompleteSuggestions } from "@earendil-works/pi-tui";
import type { FilesEntryView } from "../files/contract.js";
import { isSlashPrefix, rankMatches, type SlashCommandLite } from "../presentation/slashCommands.js";
import { cleanLine } from "./sanitize.js";

const MAX_FILES = 200;

/** The `@path` the cursor stands behind. */
const FILE_TOKEN = /(?:^|\s)@([^\s@]*)$/;

export type CompletionSource = {
  commands(): readonly SlashCommandLite[];
  listFiles(directory: string): Promise<readonly FilesEntryView[]>;
};

export function createCompletion(source: CompletionSource): AutocompleteProvider {
  function commandItems(typed: string): AutocompleteSuggestions | null {
    const matches = rankMatches([...source.commands()], typed.slice(1).toLowerCase());
    if (matches.length === 0) return null;
    return {
      prefix: typed,
      items: matches.map(command => ({
        value: `/${command.name}`, label: `/${cleanLine(command.name)}`, description: cleanLine(command.description),
      })),
    };
  }

  /** Directories that a listing has shown. A word with a slash can be something
   * else, as in `@types/node`, and the server reports a listing it refuses. */
  const known = new Set([""]);
  async function list(directory: string): Promise<readonly FilesEntryView[]> {
    if (!known.has(directory)) {
      await list(directory.slice(0, Math.max(0, directory.lastIndexOf("/"))));
      if (!known.has(directory)) return [];
    }
    const entries = await source.listFiles(directory);
    for (const entry of entries) if (entry.kind === "dir") known.add(directory === "" ? entry.name : `${directory}/${entry.name}`);
    return entries;
  }

  async function fileItems(path: string): Promise<AutocompleteSuggestions | null> {
    const cut = path.lastIndexOf("/") + 1;
    const directory = path.slice(0, cut);
    const typed = path.slice(cut).toLowerCase();
    const entries = await list(directory.replace(/\/$/, ""));
    const items = entries
      // A name with a space or a control character cannot be written as a token.
      .filter(entry => entry.name.toLowerCase().includes(typed) && !/[\s\x00-\x1f\x7f-\x9f@]/.test(entry.name))
      .sort((a, b) => Number(b.name.toLowerCase().startsWith(typed)) - Number(a.name.toLowerCase().startsWith(typed)))
      .slice(0, MAX_FILES)
      .map((entry): AutocompleteItem => {
        const name = `${entry.name}${entry.kind === "dir" ? "/" : ""}`;
        return { value: `@${directory}${name}`, label: cleanLine(name) };
      });
    return items.length === 0 ? null : { prefix: `@${path}`, items };
  }

  return {
    triggerCharacters: ["@"],
    async getSuggestions(lines, cursorLine, cursorCol, { signal }) {
      const before = (lines[cursorLine] ?? "").slice(0, cursorCol);
      if (cursorLine === 0 && isSlashPrefix(before)) return commandItems(before);
      const file = FILE_TOKEN.exec(before);
      if (file === null) return null;
      const found = await fileItems(file[1]!);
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
