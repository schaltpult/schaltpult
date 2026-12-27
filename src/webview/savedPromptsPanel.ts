// "Saved prompts" over the transcript, in the web app and in VS Code: pick
// one, save the message in the box under a name, remove one.

import { MESSAGE_CAP, tooLongText } from "../client/composerSubmission.js";
import { SAVED_PROMPTS_COPY, searchSavedPrompts } from "../presentation/savedPromptsView.js";
import type { NamedPrompt, SavedPromptsAnswer } from "../wire/protocol.js";
import { h } from "./dom.js";
import { createPickPanel, type PickPanel } from "./pickPanel.js";

const MAX_SHOWN_TEXT = 400;

export type SavedPromptsEnv = {
  /** Ask the host; it answers through `show`. False when there is no connection. */
  request(): boolean;
  /** The text of the message box. */
  draft(): string;
  save(name: string, text: string): void;
  remove(name: string): void;
  choose(text: string): void;
  transcript: HTMLElement;
  restoreFocus(): void;
};

export type SavedPromptsPanel = Omit<PickPanel<NamedPrompt>, "show"> & { show(answer: SavedPromptsAnswer): void };

export function createSavedPromptsPanel(container: HTMLElement, env: SavedPromptsEnv): SavedPromptsPanel {
  let refs: { name: HTMLInputElement; state: HTMLElement } | undefined;
  /** The name a save is on its way for; the field empties when it worked. */
  let saving: string | undefined;

  /** The panel covers the transcript only, so the message can still change. */
  function saveForm(): HTMLElement {
    const form = h("form", "saved-prompt-form") as HTMLFormElement;
    const name = h("input", "prompt-search-input") as HTMLInputElement;
    name.type = "text";
    name.placeholder = SAVED_PROMPTS_COPY.name;
    name.setAttribute("aria-label", SAVED_PROMPTS_COPY.name);
    name.setAttribute("autocomplete", "off");
    name.dataset.role = "saved-prompt-name";
    const button = h("button", "btn-secondary");
    button.type = "submit";
    button.dataset.role = "saved-prompt-save";
    button.textContent = SAVED_PROMPTS_COPY.save;
    const state = h("p", "review-note");
    state.dataset.role = "saved-prompt-state";
    state.setAttribute("role", "status");
    form.append(name, button, state);
    form.addEventListener("submit", (event: Event) => {
      event.preventDefault();
      const text = env.draft();
      if (text.trim() === "") { state.textContent = SAVED_PROMPTS_COPY.nothingToSave; return; }
      if (text.length > MESSAGE_CAP) { state.textContent = tooLongText(text.length); return; }
      if (name.value.trim() === "") { name.focus(); return; }
      state.textContent = "";
      saving = name.value;
      env.save(name.value, text);
    });
    refs = { name, state };
    return form;
  }

  const panel = createPickPanel<NamedPrompt>(container, {
    role: "saved-prompts",
    copy: { title: SAVED_PROMPTS_COPY.title, label: SAVED_PROMPTS_COPY.search, placeholder: SAVED_PROMPTS_COPY.search, loading: SAVED_PROMPTS_COPY.loading },
    request: env.request,
    search: searchSavedPrompts,
    row(prompt) {
      const head = h("div", "saved-prompt-head");
      const name = h("span", "saved-prompt-name");
      name.textContent = prompt.name;
      const remove = h("button", "btn-secondary saved-prompt-remove");
      remove.type = "button";
      remove.textContent = SAVED_PROMPTS_COPY.remove;
      remove.setAttribute("aria-label", `${SAVED_PROMPTS_COPY.remove} ${prompt.name}`);
      remove.addEventListener("click", (event: Event) => {
        event.stopPropagation(); // not also a choice of the row
        env.remove(prompt.name);
      });
      head.append(name, remove);
      const text = h("div", "prompt-row-about prompt-row-text");
      text.textContent = prompt.text.trim().slice(0, MAX_SHOWN_TEXT);
      return [head, text];
    },
    note: ({ found, shown, total }) => total === 0 ? SAVED_PROMPTS_COPY.empty
      : found === 0 ? SAVED_PROMPTS_COPY.noMatch
        : found > shown ? `The first ${shown} of ${found} are shown.` : `${found} ${found === 1 ? "prompt" : "prompts"}`,
    choose: prompt => env.choose(prompt.text),
    above: saveForm,
    transcript: env.transcript,
    restoreFocus: env.restoreFocus,
  });
  return {
    ...panel,
    show(answer) {
      if (refs !== undefined) {
        refs.state.textContent = answer.problem ?? "";
        if (saving !== undefined && answer.problem === undefined && refs.name.value === saving) refs.name.value = "";
      }
      saving = undefined;
      panel.show(answer.prompts);
    },
  };
}
