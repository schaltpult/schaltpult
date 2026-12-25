// The rows and small questions that the menus share.

import type { Dialog } from "./chatMenu.js";
import { cleanLine } from "./sanitize.js";
import type { Theme } from "./theme.js";
import type { PromptRow } from "./views/promptPanel.js";

export const words = (text: string): PromptRow => ({ kind: "text", text });

export function createQuestions(theme: Theme, close: () => void) {
  /** An answer that closes the question. */
  const answer = (label: string, run: () => void = () => {}): PromptRow => ({ kind: "choice", label, run: () => { close(); run(); } });

  /** One line of text. */
  function askFor(key: string, title: string, label: string, value: string, action: string, submit: (value: string) => void, intro: readonly string[] = []): Dialog {
    let typed = value;
    return () => ({
      key, title,
      rows: [
        ...intro.map(words), words(theme.bold(label)),
        { kind: "input", id: "value", value: cleanLine(value), set: next => { typed = next; } },
        answer(action, () => submit(typed)), answer("Cancel"),
      ],
    });
  }

  const askTitle = (current: string, rename: (title: string) => void): Dialog =>
    askFor("rename", "Rename this chat", "Title", current, "Rename", title => { if (title.trim() !== "") rename(title.trim().slice(0, 1000)); });

  return { answer, askFor, askTitle };
}
