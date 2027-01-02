// "Worktrees" over the transcript: make one for this chat, tell the agent to
// work in one that is there, and remove those that are done.

import { removeQuestion, worktreeAbout, worktreeInstructions, WORKTREES_COPY, worktreesNote, worktreeWarning } from "../presentation/worktrees.js";
import type { WorktreeRow } from "../wire/worktrees.js";
import type { WorktreesAccess } from "./capabilities.js";
import { button, h } from "./dom.js";
import { createOverlayPanel, type OverlayPanel } from "./overlayPanel.js";

type WorktreesEnv = {
  worktrees: WorktreesAccess;
  /** Names the chat and puts the words into its message box; false when they do not fit. */
  begin(worktree: { readonly name: string; readonly path: string }, words: string): boolean;
  /** A local notice after the panel closes. */
  notice?(text: string): void;
  transcript: HTMLElement;
  restoreFocus(): void;
};

export type WorktreesPanel = { open(): void; close(): void; isOpen(): boolean; dispose(): void };

type Refs = { name: HTMLInputElement; create: HTMLButtonElement; status: HTMLElement; list: HTMLElement };

export function createWorktreesPanel(container: HTMLElement, env: WorktreesEnv): WorktreesPanel {
  const { worktrees } = env;
  let panel!: OverlayPanel<Refs>;
  let unsubscribe = (): void => {};
  /** The one the user is asked about. */
  let asking: string | undefined;
  /** Said until the next request. */
  let said = "";
  let drawn = "";

  function begin(tree: { readonly name: string; readonly path: string }): void {
    if (env.begin(tree, worktreeInstructions(tree))) { panel.close(); return; }
    said = WORKTREES_COPY.full;
    render();
  }

  function create(): void {
    const refs = panel.refs;
    if (refs === undefined || worktrees.busy()) return;
    if (refs.name.value.trim() === "") { refs.name.focus(); return; }
    said = "";
    void worktrees.create(refs.name.value).then(made => {
      // The user may have gone to another chat, whose message box is not meant.
      if (made === undefined || panel.refs !== refs) return;
      begin(made);
      if (made.warning !== undefined) env.notice?.(worktreeWarning(made.warning));
    });
  }

  function row(tree: WorktreeRow): HTMLElement {
    const el = h("li", "worktree-row");
    el.dataset.path = tree.path;
    const about = h("div", "worktree-words");
    const name = h("strong");
    name.textContent = tree.name;
    const facts = h("p", "review-note");
    facts.textContent = `${tree.path} · ${worktreeAbout(tree)}`;
    about.append(name, facts);
    el.append(about);
    if (asking !== tree.path) {
      const use = button(WORKTREES_COPY.use, { className: "btn-secondary", role: "worktree-use", onClick: () => begin(tree) });
      use.setAttribute("aria-label", `${WORKTREES_COPY.use}: ${tree.name}`);
      const remove = button(WORKTREES_COPY.remove, {
        className: "btn-secondary", role: "worktree-remove",
        onClick: () => { asking = tree.path; render(); focusIn(tree.path, "worktree-keep"); },
      });
      remove.setAttribute("aria-label", `${WORKTREES_COPY.remove}: ${tree.name}`);
      el.append(use, remove);
      return el;
    }
    const question = h("div", "worktree-question");
    question.setAttribute("role", "group");
    question.setAttribute("aria-label", removeQuestion(tree));
    const words = h("p", "review-note");
    words.textContent = `${removeQuestion(tree)} ${WORKTREES_COPY.removeAbout}`;
    const actions = h("div", "continue-actions");
    actions.append(
      button(WORKTREES_COPY.remove, {
        className: "btn-secondary", role: "worktree-remove-confirm",
        onClick: () => {
          if (worktrees.busy()) return;
          asking = undefined;
          said = "";
          void worktrees.remove(tree.path);
          panel.refs?.name.focus();
        },
      }),
      button(WORKTREES_COPY.cancel, {
        className: "btn-secondary", role: "worktree-keep",
        onClick: () => { asking = undefined; render(); focusIn(tree.path, "worktree-remove"); },
      }),
    );
    question.append(words, actions);
    el.append(question);
    return el;
  }

  function focusIn(path: string, role: string): void {
    const found = [...panel.refs?.list.children ?? []].find(node => (node as HTMLElement).dataset.path === path);
    found?.querySelector<HTMLElement>(`[data-role='${role}']`)?.focus();
  }

  function render(): void {
    const refs = panel.refs;
    if (refs === undefined) return;
    const answer = worktrees.answer();
    const busy = worktrees.busy();
    refs.create.setAttribute("aria-disabled", String(busy));
    refs.status.textContent = busy ? answer === undefined ? WORKTREES_COPY.loading : WORKTREES_COPY.working
      : said !== "" ? said
      : answer === undefined ? "" : worktreesNote(answer) || (answer.worktrees.length === 0 ? WORKTREES_COPY.empty : "");
    // Git's counts are asked often; rows that say the same keep the focus.
    const next = JSON.stringify([answer?.worktrees ?? [], asking]);
    if (next === drawn) return;
    drawn = next;
    refs.list.replaceChildren(...(answer?.worktrees ?? []).map(row));
  }

  function build(close: () => void): { root: HTMLElement; refs: Refs } {
    const el = h("div", "review-panel continue-panel");
    el.dataset.role = "worktrees-panel";
    el.setAttribute("role", "region");
    el.setAttribute("aria-label", WORKTREES_COPY.title);
    const head = h("div", "review-head");
    const title = h("h2", "review-title");
    title.textContent = WORKTREES_COPY.title;
    head.append(title, button(WORKTREES_COPY.back, { className: "btn-secondary review-back", role: "worktrees-back", onClick: close }));
    const form = h("form", "saved-prompt-form") as HTMLFormElement;
    const name = h("input", "prompt-search-input") as HTMLInputElement;
    name.type = "text";
    name.maxLength = 200;
    name.placeholder = WORKTREES_COPY.branch;
    name.setAttribute("aria-label", WORKTREES_COPY.branch);
    name.setAttribute("autocomplete", "off");
    name.dataset.role = "worktree-name";
    const submit = button(WORKTREES_COPY.create, { className: "btn-primary", type: "submit", role: "worktree-create" });
    form.append(name, submit);
    form.addEventListener("submit", (event: Event) => { event.preventDefault(); create(); });
    const status = h("p", "review-note");
    status.dataset.role = "worktrees-status";
    status.setAttribute("role", "status");
    const about = h("p", "review-note");
    about.textContent = `${WORKTREES_COPY.about} ${WORKTREES_COPY.next}`;
    const list = h("ul", "worktree-list");
    const scroller = h("div", "review-scroll");
    scroller.append(about, status, list);
    el.append(head, form, scroller);
    return { root: el, refs: { name, create: submit, status, list } };
  }

  panel = createOverlayPanel<Refs>({
    container, inert: env.transcript, ignoreImeOnEscape: true, build,
    onOpen() {
      unsubscribe = worktrees.subscribe(render);
      void worktrees.load();
      render();
    },
    onUnmount() { unsubscribe(); unsubscribe = () => {}; asking = undefined; said = ""; drawn = ""; },
    restoreFocus: env.restoreFocus,
  });

  return {
    open() { panel.open(); panel.refs?.name.focus(); },
    close: panel.close, isOpen: panel.isOpen, dispose: panel.dispose,
  };
}
