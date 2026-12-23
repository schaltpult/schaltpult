// What can be copied from the displayed transcript, newest first.

import type { TimelineItem, ToolItem } from "../timeline/types.js";
import type { MenuEntry, MenuPage } from "./chatMenu.js";
import { cleanLine } from "./sanitize.js";

export type CodeBlock = { readonly language: string; readonly text: string };

/** The fenced code blocks of a Markdown text, also inside a list. */
export function codeBlocks(markdown: string): CodeBlock[] {
  const blocks: CodeBlock[] = [];
  let open: { indent: string; fence: string; language: string; lines: string[] } | undefined;
  const close = (): void => {
    if (open !== undefined && open.lines.length > 0) blocks.push({ language: open.language, text: open.lines.join("\n") });
    open = undefined;
  };
  for (const line of markdown.split(/\r?\n/)) {
    const [, indent = "", fence = "", rest = ""] = /^([ \t]*)(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    if (open === undefined) {
      if (fence === "" || (fence[0] === "`" && rest.includes("`"))) continue;
      open = { indent, fence, language: rest.trim().split(/\s+/)[0] ?? "", lines: [] };
    } else if (fence !== "" && fence[0] === open.fence[0] && fence.length >= open.fence.length && rest.trim() === "") close();
    else open.lines.push(line.startsWith(open.indent) ? line.slice(open.indent.length) : line.trimStart());
  }
  close(); // an answer that is still being written has no closing fence yet
  return blocks;
}

type ToolPart = { readonly id: string; readonly name: string; readonly text: string };

/** The texts of a tool that were kept whole; half a text is not offered. */
export function toolTexts(item: ToolItem): ToolPart[] {
  return [
    ...(item.rawInputTruncated === true ? [] : [{ id: "input", name: "Input", text: item.rawInput ?? "" }]),
    ...(item.terminals ?? []).flatMap((terminal, index) => terminal.truncated ? [] : [{ id: `terminal:${index}`, name: "Terminal", text: terminal.text }]),
    ...(item.rawOutputTruncated === true ? [] : [{ id: "output", name: "Output", text: item.rawOutput ?? "" }]),
  ].filter(part => part.text.trim() !== "");
}

export function copyPage(items: () => readonly TimelineItem[], copy: (text: string) => void): MenuPage {
  const entry = (id: string, what: string, text: string, about = text): MenuEntry =>
    ({ id, label: `${what}: ${cleanLine(about.trim().split("\n")[0] ?? "").slice(0, 200)}`, run: () => copy(text) });
  return {
    title: "Copy from this chat",
    empty: "Nothing to copy yet.",
    entries: () => [...items()].reverse().flatMap((item): MenuEntry[] => {
      if (item.type === "user") return item.text.trim() === "" ? [] : [entry(item.id, "Your message", item.text)];
      if (item.type === "agent") {
        return item.text.trim() === "" ? [] : [
          entry(item.id, "Answer", item.text),
          ...codeBlocks(item.text).map((block, index) => entry(`${item.id}:code:${index}`, `  Code${block.language === "" ? "" : ` (${cleanLine(block.language)})`}`, block.text)),
        ];
      }
      if (item.type === "tool") return toolTexts(item).map(part => entry(`${item.id}:${part.id}`, `${part.name} of a tool`, part.text, item.title));
      return [];
    }),
  };
}
