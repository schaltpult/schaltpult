// "Saved prompts": texts the user keeps under a name, for every project.

import type { NamedPrompt, SavedPromptsAnswer } from "../wire/protocol.js";
import type { SavedPromptsRequest } from "../chat/savedPrompts.js";
import { SHARED_TERMS, withEllipsis } from "../presentation/commandCopy.js";
import { SAVED_PROMPTS_COPY } from "../presentation/savedPromptsView.js";
import type { Dialog, MenuEntry, MenuPage } from "./chatMenu.js";
import { answerNotice, runPageRequest } from "./questions.js";
import { cleanLine } from "./sanitize.js";

type SavedPromptsHost = {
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
  const show = (answer: SavedPromptsAnswer | undefined, done?: string): void =>
    answerNotice(host, answer, next => { prompts = next.prompts; }, done);
  const entry = (prompt: NamedPrompt, more: Partial<MenuEntry>): MenuEntry =>
    ({ id: `prompt:${prompt.name}`, label: cleanLine(prompt.name), detail: cleanLine(prompt.text).slice(0, 200), ...more });
  runPageRequest(() => host.ask({ command: "chat/saved-prompts" }), answer => show(answer));
  return {
    title: SAVED_PROMPTS_COPY.title,
    note: () => prompts === undefined ? SAVED_PROMPTS_COPY.loading : prompts.length === 0 ? SAVED_PROMPTS_COPY.empty : SAVED_PROMPTS_COPY.help,
    entries: () => {
      const text = host.message();
      return [
        ...(prompts ?? []).map(prompt => entry(prompt, { run: () => host.add(prompt.text) })),
        ...(text.trim() === "" ? [] : [{
          id: "save", label: withEllipsis(SAVED_PROMPTS_COPY.save),
          ask: () => host.askName(name => {
            runPageRequest(() => host.ask({ command: "chat/saved-prompt-set", name, text }), answer => show(answer, "The prompt is saved."));
          }),
        }]),
        ...((prompts?.length ?? 0) === 0 ? [] : [{
          id: "remove", label: "Remove a saved prompt…",
          open: (): MenuPage => ({
            title: "Remove a saved prompt", empty: SHARED_TERMS.emptyStates.panelEmpty.noPromptSaved,
            entries: () => (prompts ?? []).map(prompt => entry(prompt, {
              stays: true,
              run: () => { runPageRequest(() => host.ask({ command: "chat/saved-prompt-remove", name: prompt.name }), answer => show(answer)); },
            })),
          }),
        }]),
      ];
    },
  };
}
