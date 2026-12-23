// "Search earlier messages" over the transcript, in the web app and in VS Code.
// It uses the frame of the review panel (styles and the covered transcript).

import { noPromptsText, PROMPT_SEARCH_COPY, searchPrompts } from "../presentation/promptSearch.js";
import type { EarlierPrompt } from "../wire/protocol.js";
import { allocateDomId } from "./domId.js";
import { h } from "./dom.js";
import { stepIndex } from "./keyNav.js";
import { createWaitingBanner, type WaitingBanner } from "./waitingBanner.js";

/** More rows than this help nobody; typing narrows them. */
const MAX_ROWS = 100;
const MAX_SHOWN_TEXT = 400;
const NOT_CONNECTED = "Not connected to the server.";

export type PromptSearchEnv = {
  /** Ask the host; it answers through `show`. False when there is no connection. */
  request(): boolean;
  choose(text: string): void;
  transcript: HTMLElement;
  restoreFocus(): void;
};

export type PromptSearchPanel = {
  open(): void;
  close(): void;
  isOpen(): boolean;
  show(answer: { prompts: readonly EarlierPrompt[]; saving: boolean }): void;
  setConnectionLive(live: boolean): void;
  /** The transcript behind the panel holds an unanswered question. */
  setWaiting(waiting: boolean): void;
  dispose(): void;
};

export function createPromptSearchPanel(container: HTMLElement, env: PromptSearchEnv): PromptSearchPanel {
  let root: HTMLElement | undefined;
  let refs: { input: HTMLInputElement; list: HTMLElement; note: HTMLElement; banner: WaitingBanner } | undefined;
  let answer: { prompts: readonly EarlierPrompt[]; saving: boolean } | undefined;
  let waiting = false;
  let rows: { prompt: EarlierPrompt; el: HTMLElement }[] = [];
  let active = 0;

  function mark(next: number): void {
    rows[active]?.el.setAttribute("aria-selected", "false");
    active = next;
    const row = rows[active];
    if (refs === undefined) return;
    if (row === undefined) {
      refs.input.removeAttribute("aria-activedescendant");
      return;
    }
    row.el.setAttribute("aria-selected", "true");
    refs.input.setAttribute("aria-activedescendant", row.el.id);
    row.el.scrollIntoView?.({ block: "nearest" });
  }

  function choose(prompt: EarlierPrompt): void {
    unmount();
    env.choose(prompt.text);
  }

  function rowOf(prompt: EarlierPrompt): HTMLElement {
    const el = h("div", "prompt-row");
    el.id = allocateDomId("prompt-row");
    el.setAttribute("role", "option");
    el.setAttribute("aria-selected", "false");
    const text = h("div", "prompt-row-text");
    text.textContent = prompt.text.trim().slice(0, MAX_SHOWN_TEXT);
    const about = h("div", "prompt-row-about");
    about.textContent = [prompt.title, new Date(prompt.at).toLocaleDateString()].filter(part => part !== undefined && part !== "").join(" · ");
    el.append(text, about);
    el.addEventListener("mousedown", (event: Event) => event.preventDefault()); // the field keeps the focus
    el.addEventListener("click", () => choose(prompt));
    return el;
  }

  function ask(): void {
    if (refs === undefined) return;
    refs.note.textContent = env.request() ? PROMPT_SEARCH_COPY.loading : NOT_CONNECTED;
  }

  function render(): void {
    if (refs === undefined) return;
    refs.list.textContent = "";
    rows = [];
    if (answer === undefined) return;
    const found = searchPrompts(answer.prompts, refs.input.value);
    rows = found.slice(0, MAX_ROWS).map(prompt => ({ prompt, el: rowOf(prompt) }));
    refs.list.append(...rows.map(row => row.el));
    refs.note.textContent = found.length === 0
      ? noPromptsText({ total: answer.prompts.length, saving: answer.saving })
      : found.length > MAX_ROWS ? `The newest ${MAX_ROWS} of ${found.length} are shown.` : `${found.length} ${found.length === 1 ? "message" : "messages"}`;
    mark(0);
  }

  function build(): HTMLElement {
    const el = h("div", "review-panel prompt-search");
    el.dataset.role = "prompt-search";
    el.setAttribute("role", "region");
    el.setAttribute("aria-label", PROMPT_SEARCH_COPY.title);
    const head = h("div", "review-head");
    const title = h("h2", "review-title");
    title.textContent = PROMPT_SEARCH_COPY.title;
    const back = h("button", "btn-secondary review-back");
    back.type = "button";
    back.dataset.role = "prompt-search-back";
    back.textContent = "Back to chat";
    back.addEventListener("click", close);
    head.append(title, back);
    const banner = createWaitingBanner(waiting);
    const input = h("input", "prompt-search-input") as HTMLInputElement;
    const list = h("div", "prompt-rows");
    list.id = allocateDomId("prompt-rows");
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", PROMPT_SEARCH_COPY.title);
    input.type = "text";
    input.placeholder = PROMPT_SEARCH_COPY.placeholder;
    input.setAttribute("autocomplete", "off");
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-label", PROMPT_SEARCH_COPY.action.replace("…", ""));
    input.setAttribute("aria-expanded", "true");
    input.setAttribute("aria-controls", list.id);
    input.addEventListener("input", render);
    input.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.isComposing === true) return;
      const row = rows[active];
      if (event.key === "Enter" && row !== undefined) {
        event.preventDefault();
        choose(row.prompt);
        return;
      }
      // Home and End belong to the text.
      const next = event.key === "ArrowUp" || event.key === "ArrowDown" ? stepIndex(event.key, active, rows.length, { wrap: true }) : undefined;
      if (next === undefined) return;
      event.preventDefault();
      mark(next);
    });
    const note = h("p", "review-note");
    note.dataset.role = "prompt-search-note";
    note.setAttribute("role", "status");
    const scroller = h("div", "review-scroll");
    scroller.append(list);
    el.append(head, banner.el, input, note, scroller);
    el.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation(); // not also "stop the agent"
      close();
    });
    refs = { input, list, note, banner };
    return el;
  }

  function open(): void {
    if (root === undefined) {
      answer = undefined;
      root = build();
      container.append(root);
      env.transcript.setAttribute("inert", "");
      ask();
    }
    refs?.input.focus();
  }

  function unmount(): void {
    if (root === undefined) return;
    root.remove();
    root = undefined;
    refs = undefined;
    rows = [];
    answer = undefined; // full texts are not kept behind a closed panel
    env.transcript.removeAttribute("inert");
  }

  function close(): void {
    if (root === undefined) return;
    unmount();
    env.restoreFocus();
  }

  return {
    open, close,
    isOpen: () => root !== undefined,
    show(next) {
      if (root === undefined) return;
      answer = next;
      render();
    },
    setConnectionLive(live) {
      if (root === undefined || answer !== undefined) return;
      if (live) ask();
      else refs!.note.textContent = NOT_CONNECTED;
    },
    setWaiting(next) {
      waiting = next;
      refs?.banner.setWaiting(waiting);
    },
    dispose: unmount,
  };
}
