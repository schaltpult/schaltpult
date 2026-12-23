// The filter of the Agents pane, for every client: an entry is found by its own
// words and by those of the entries above it, which stay visible with it.

import { matchesTokens } from "./textFilter.js";

export type TreeEntry = {
  /** The entry belongs to the last one before it with a lower level. */
  readonly level: number;
  readonly words: string;
  /** Always shown: what it stands for is not in the list yet. */
  readonly unlisted?: boolean;
};

export type TreeFound = {
  /** By position: whether the entry is shown. */
  readonly shown: readonly boolean[];
  /** The position of the first entry that was found itself. */
  readonly first: number | undefined;
};

/** `around`: words that count for every entry, such as the project's name. */
export function filterTree(entries: readonly TreeEntry[], tokens: readonly string[], around: readonly string[] = []): TreeFound {
  const shown: boolean[] = [];
  let first: number | undefined;
  let above: number[] = [];
  entries.forEach((entry, at) => {
    above = above.filter(parent => entries[parent]!.level < entry.level);
    const found = matchesTokens([...around, ...above.map(parent => entries[parent]!.words), entry.words], tokens);
    if (found) first ??= at;
    shown[at] = found || entry.unlisted === true;
    if (shown[at]) for (const parent of above) shown[parent] = true;
    above.push(at);
  });
  return { shown, first };
}
