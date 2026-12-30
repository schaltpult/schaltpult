// The rows and small questions that the menus share.

import type { Dialog } from "./chatMenu.js";
import { COMMAND_COPY } from "../presentation/commandCopy.js";
import { cleanLine } from "./sanitize.js";
import type { Theme } from "./theme.js";
import type { PromptRow } from "./views/promptPanel.js";

export const words = (text: string): PromptRow => ({ kind: "text", text });

/** A choice that leaves the question open. */
export const choice = (label: string, run: () => void = () => {}): PromptRow => ({ kind: "choice", label, run });

/** Start a page request; its answer updates the page. */
export function runPageRequest<A>(ask: () => Promise<A | undefined>, show: (answer: A | undefined) => void): void {
  void ask().then(show);
}

type NoticeHost = {
  tell(text: string): void;
  refresh(): void;
};

/** One shape for the answers of the menu pages: lost connection, problem,
 * optional done sentence, then redrawn. */
export function answerNotice<T extends { readonly problem?: string }>(
  host: NoticeHost,
  answer: T | undefined,
  apply: (answer: T) => void,
  done?: string,
): void {
  if (answer === undefined) { host.tell("The connection was lost."); return; }
  apply(answer);
  if (answer.problem !== undefined) host.tell(cleanLine(answer.problem));
  else if (done !== undefined) host.tell(done);
  host.refresh();
}

export function createQuestions(theme: Theme, close: () => void) {
  /** An answer that closes the question. */
  const answer = (label: string, run: () => void = () => {}): PromptRow => choice(label, () => { close(); run(); });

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
    askFor("rename", COMMAND_COPY["chat.rename"].thisChat, "Title", current, "Rename", title => { if (title.trim() !== "") rename(title.trim().slice(0, 1000)); });

  return { answer, askFor, askTitle };
}
