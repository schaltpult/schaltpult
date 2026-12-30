// What can be copied from the displayed transcript, newest first.

import type { TimelineItem, ToolItem } from "../timeline/types.js";
import { COMMAND_COPY, SHARED_TERMS } from "../presentation/commandCopy.js";
import { QUOTE_COPY } from "../presentation/messageParts.js";
import type { MenuEntry, MenuPage } from "./chatMenu.js";
import { cleanLine } from "./sanitize.js";

type CodeBlock = { readonly language: string; readonly text: string };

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
    title: COMMAND_COPY["transcript.copy"].title,
    empty: SHARED_TERMS.emptyStates.panelEmpty.nothingToCopy,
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

/** The parts of an answer between blank lines; a code block stays whole. */
export function paragraphs(markdown: string): string[] {
  const parts: string[][] = [[]];
  let fence = "";
  for (const line of markdown.split(/\r?\n/)) {
    const mark = /^[ \t]*(`{3,}|~{3,})/.exec(line)?.[1] ?? "";
    if (fence === "" && line.trim() === "") { parts.push([]); continue; }
    if (fence === "") fence = mark;
    else if (mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = "";
    parts[parts.length - 1]!.push(line);
  }
  return parts.map(lines => lines.join("\n")).filter(text => text.trim() !== "");
}

/** Without a mouse selection of its own, the terminal offers whole answers and their paragraphs. */
export function quotePage(items: () => readonly TimelineItem[], quote: (text: string) => void): MenuPage {
  return {
    title: QUOTE_COPY.action, empty: SHARED_TERMS.emptyStates.panelEmpty.noAnswerYet,
    entries: () => [...items()].reverse().flatMap((item): MenuEntry[] => {
      if (item.type !== "agent" || item.text.trim() === "") return [];
      const parts = paragraphs(item.text);
      const entry = (id: string, what: string, text: string): MenuEntry => ({ id, label: `${what}: ${cleanLine(text.trim()).slice(0, 200)}`, run: () => quote(text) });
      return [entry(item.id, "Answer", item.text), ...(parts.length < 2 ? [] : parts.map((text, index) => entry(`${item.id}:${index}`, "  Part", text)))];
    }),
  };
}
