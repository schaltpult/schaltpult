// A transcript as a Markdown document, for "Save as Markdown" of every client.
// The words of both sides are taken as they are; tools become one line each,
// because their input and output are long and may hold what nobody wants in a
// file that is passed on. Rows come from the wire unchecked.

import { fieldsOf } from "../util/guards.js";
import { COMMAND_COPY, SHARED_TERMS } from "./commandCopy.js";
import { quoteBlock as quoted } from "./messageParts.js";

const saveMarkdown = COMMAND_COPY["transcript.saveMarkdown"];

export const SAVE_MARKDOWN_COPY = {
  action: saveMarkdown.label,
  title: saveMarkdown.title,
  help: saveMarkdown.help,
  empty: "This chat has no messages yet.",
} as const;

const textOf = (value: unknown): string => typeof value === "string" ? value : "";
const lineOf = (value: unknown): string => textOf(value).replace(/\s+/g, " ").trim();

/** Inline code that may itself hold backticks. */
function code(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map(run => run.length));
  const fence = "`".repeat(longest + 1);
  const pad = longest > 0 ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

function attachmentsLine(value: unknown): string {
  const names = (Array.isArray(value) ? value : []).map(entry => lineOf(fieldsOf(entry).name)).filter(name => name !== "");
  return names.length === 0 ? "" : `Attached: ${names.map(code).join(", ")}`;
}

function diffPaths(diff: unknown): string[] {
  const block = fieldsOf(diff);
  const changes = Array.isArray(block.changes) ? block.changes : undefined;
  const paths = changes === undefined ? [block.path] : changes.map(change => fieldsOf(change).path);
  return paths.map(lineOf).filter(path => path !== "");
}

function toolLine(row: Record<string, unknown>): string {
  const status = lineOf(row.status);
  const files = (Array.isArray(row.diffs) ? row.diffs : []).flatMap(diffPaths);
  return `- ${code(lineOf(row.title) || "Tool")}${status === "" || status === "done" ? "" : ` (${status.replace(/-/g, " ")})`}`
    + (files.length === 0 ? "" : ` changed ${[...new Set(files)].map(code).join(", ")}`);
}

function planLines(entries: unknown): string {
  return (Array.isArray(entries) ? entries : []).map(entry => {
    const { content, status } = fieldsOf(entry);
    return `- [${status === "completed" ? "x" : " "}] ${lineOf(content)}`;
  }).join("\n");
}

/** The heading of a chat's Markdown document. */
export function markdownHeading(title: string): string {
  return `# ${lineOf(title) || SHARED_TERMS.panels.chat}`;
}

/** Reasoning, stderr, tool output and the summary of a compaction are left out. */
export function chatMarkdownBody(items: readonly object[], about: { title: string; agent: string }): string {
  const parts: string[] = [];
  let speaker = "";
  let lastWasTool = false;
  const say = (who: string, text: string, tool = false): void => {
    if (text.trim() === "") return;
    if (who !== speaker) {
      parts.push(`## ${who}`);
      lastWasTool = false; // a heading starts a new section, not part of the tool list
    }
    speaker = who;
    if (tool && lastWasTool) parts[parts.length - 1] += `\n${text}`;
    else parts.push(text.replace(/^\n+|\s+$/g, ""));
    lastWasTool = tool;
  };
  const agent = lineOf(about.agent) || "Agent";
  for (const item of items) {
    const row = fieldsOf(item);
    switch (row.type) {
      case "user":
        speaker = ""; // two messages in a row are two messages
        say("You", [textOf(row.text), attachmentsLine(row.attachments)].filter(part => part.trim() !== "").join("\n\n"));
        break;
      case "agent": say(agent, textOf(row.text)); break;
      case "tool": say(agent, toolLine(row), true); break;
      case "plan": say(agent, typeof row.markdown === "string" ? row.markdown : planLines(row.entries)); break;
      case "image": say(agent, `*Image: ${lineOf(row.alt) || "without a description"}*`); break;
      case "sessionMessage": say(agent, quoted([lineOf(row.label), textOf(row.content)].filter(part => part !== "").join("\n\n"))); break;
      case "compaction": say(agent, quoted([row.label, row.error].map(lineOf).filter(part => part !== "").join(": "))); break;
      case "notice":
      case "crash": say(agent, quoted(textOf(row.text))); break;
    }
  }
  return parts.join("\n\n");
}

/** The whole chat as a Markdown document, for "Save as Markdown". */
export function chatMarkdown(items: readonly object[], about: { title: string; agent: string }): string {
  const heading = markdownHeading(about.title);
  const body = chatMarkdownBody(items, about);
  return body === "" ? `${heading}\n` : `${heading}\n\n${body}\n`;
}

/** Is there anything to save? */
export function hasMessages(items: readonly object[]): boolean {
  return items.some(item => ["user", "agent"].includes(textOf(fieldsOf(item).type)));
}

/** A name every file system takes, from a title an agent may have written. */
export function markdownFileName(title: string): string {
  const cleaned = title.normalize("NFC").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "");
  const name = Array.from(cleaned).slice(0, 60).join("").replace(/-+$/, "");
  return `${name === "" ? "chat" : name}.md`;
}
