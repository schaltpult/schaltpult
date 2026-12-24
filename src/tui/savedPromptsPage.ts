// "Saved prompts": texts the user keeps under a name, for every project.

import type { NamedPrompt, SavedPromptsAnswer } from "../wire/protocol.js";
import type { SavedPromptsRequest } from "../chat/savedPrompts.js";
import { SAVED_PROMPTS_COPY } from "../presentation/savedPromptsView.js";
import type { Dialog, MenuEntry, MenuPage } from "./chatMenu.js";
import { cleanLine } from "./sanitize.js";

export type SavedPromptsHost = {
  /** Undefined when the connection is lost. */
  ask(request: SavedPromptsRequest): Promise<SavedPromptsAnswer | undefined>;
  /** What stands in the message box. */
  message(): string;
  add(text: string): void;
  askName(save: (name: string) => void): Dialog;
  tell(text: string): void;
  refresh(): void;
};

export function savedPromptsPage(host: SavedPromptsHost): MenuPage {
  let prompts: readonly NamedPrompt[] | undefined;
  const show = (answer: SavedPromptsAnswer | undefined, done?: string): void => {
    if (answer === undefined) { host.tell("The connection was lost."); return; }
    ({ prompts } = answer);
    if (answer.problem !== undefined) host.tell(cleanLine(answer.problem));
    else if (done !== undefined) host.tell(done);
    host.refresh();
  };
  const entry = (prompt: NamedPrompt, more: Partial<MenuEntry>): MenuEntry =>
    ({ id: `prompt:${prompt.name}`, label: cleanLine(prompt.name), detail: cleanLine(prompt.text).slice(0, 200), ...more });
  void host.ask({ command: "chat/saved-prompts" }).then(answer => show(answer));
  return {
    title: SAVED_PROMPTS_COPY.title,
    note: () => prompts === undefined ? SAVED_PROMPTS_COPY.loading : prompts.length === 0 ? SAVED_PROMPTS_COPY.empty : SAVED_PROMPTS_COPY.help,
    entries: () => {
      const text = host.message();
      return [
        ...(prompts ?? []).map(prompt => entry(prompt, { run: () => host.add(prompt.text) })),
        ...(text.trim() === "" ? [] : [{
          id: "save", label: `${SAVED_PROMPTS_COPY.save}…`,
          ask: () => host.askName(name => {
            void host.ask({ command: "chat/saved-prompt-set", name, text }).then(answer => show(answer, "The prompt is saved."));
          }),
        }]),
        ...((prompts?.length ?? 0) === 0 ? [] : [{
          id: "remove", label: "Remove a saved prompt…",
          open: (): MenuPage => ({
            title: "Remove a saved prompt", empty: "No prompt is saved.",
            entries: () => (prompts ?? []).map(prompt => entry(prompt, {
              stays: true,
              run: () => { void host.ask({ command: "chat/saved-prompt-remove", name: prompt.name }).then(answer => show(answer)); },
            })),
          }),
        }]),
      ];
    },
  };
}
