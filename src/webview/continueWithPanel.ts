// "Continue with another agent" over the transcript, in the web app and in
// VS Code: choose the other agent and how much of the chat goes into its new
// chat's message box. Nothing is sent by itself.

import { CONTINUE_TEXT_LIMIT, type ContinueScope } from "../domain/continueWith.js";
import { CONTINUE_WITH_COPY } from "../presentation/continueWith.js";
import type { ContinueOptionsAnswer } from "../wire/protocol.js";
import { button, h } from "./dom.js";
import { select } from "./formControls.js";
import { createOverlayPanel, type OverlayPanel } from "./overlayPanel.js";

type ContinueWithEnv = {
  /** Ask the host; it answers through `show`. False when there is no connection. */
  request(): boolean;
  submit(agent: string, scope: ContinueScope): void;
  /** The panel covers this and takes it out of the tab order. */
  transcript: HTMLElement;
  /** Where the focus goes when the panel closes. */
  restoreFocus(): void;
};

export type ContinueWithPanel = {
  open(): void;
  close(): void;
  isOpen(): boolean;
  show(answer: ContinueOptionsAnswer): void;
  setConnectionLive(live: boolean): void;
  dispose(): void;
};

type ContinueRefs = {
  agent: HTMLSelectElement;
  amount: HTMLSelectElement;
  warning: HTMLElement;
  status: HTMLElement;
  submit: HTMLButtonElement;
};

export function createContinueWithPanel(container: HTMLElement, env: ContinueWithEnv): ContinueWithPanel {
  let panel!: OverlayPanel<ContinueRefs>;
  let agents: readonly ContinueOptionsAnswer["agents"][number][] = [];
  let answered = false;

  function selectedAgent(): { name: string; displayName: string } | undefined {
    const name = panel.refs?.agent.value;
    return agents.find(agent => agent.name === name);
  }

  function syncWarning(): void {
    const refs = panel.refs;
    if (refs === undefined) return;
    const agent = selectedAgent();
    refs.warning.textContent = agent === undefined ? "" : CONTINUE_WITH_COPY.warning({ agent: agent.displayName });
    refs.warning.hidden = agent === undefined;
  }

  function showNote(text: string): void {
    const refs = panel.refs;
    if (refs === undefined) return;
    refs.status.textContent = text;
    refs.status.hidden = text === "";
  }

  function ask(): void {
    const refs = panel.refs;
    if (refs === undefined) return;
    refs.submit.disabled = true;
    showNote(env.request() ? CONTINUE_WITH_COPY.loading : CONTINUE_WITH_COPY.notConnected);
  }

  function renderAgents(answer: ContinueOptionsAnswer): void {
    const refs = panel.refs;
    if (refs === undefined) return;
    agents = answer.agents;
    refs.agent.textContent = "";
    for (const agent of agents) {
      const option = h("option") as HTMLOptionElement;
      option.value = agent.name;
      option.textContent = agent.displayName;
      refs.agent.append(option);
    }
    refs.agent.disabled = agents.length === 0;
    refs.submit.disabled = agents.length === 0;
    if (agents.length === 0) showNote(CONTINUE_WITH_COPY.empty);
    else showNote("");
    syncWarning();
  }

  function build(close: () => void): { root: HTMLElement; refs: ContinueRefs } {
    const el = h("div", "review-panel continue-panel");
    el.dataset.role = "continue-with-panel";
    el.setAttribute("role", "region");
    el.setAttribute("aria-label", CONTINUE_WITH_COPY.title);

    const head = h("div", "review-head");
    const title = h("h2", "review-title");
    title.textContent = CONTINUE_WITH_COPY.title;
    const back = button(CONTINUE_WITH_COPY.back, { className: "btn-secondary review-back", role: "continue-with-back", onClick: close });
    head.append(title, back);

    const form = h("form", "continue-form") as HTMLFormElement;
    const agent = h("select") as HTMLSelectElement;
    agent.dataset.role = "continue-agent";
    agent.setAttribute("aria-label", CONTINUE_WITH_COPY.agent);
    agent.disabled = true;
    const agentField = h("label", "continue-field");
    const agentLabel = h("span", "continue-label");
    agentLabel.textContent = CONTINUE_WITH_COPY.agent;
    agentField.append(agentLabel, agent);

    const amount = select(undefined, "continue-amount", [
      ["whole", CONTINUE_WITH_COPY.whole],
      ["last", CONTINUE_WITH_COPY.last],
    ] as const);
    amount.setAttribute("aria-label", CONTINUE_WITH_COPY.amount);
    const amountField = h("label", "continue-field");
    const amountLabel = h("span", "continue-label");
    amountLabel.textContent = CONTINUE_WITH_COPY.amount;
    amountField.append(amountLabel, amount);

    const warning = h("p", "continue-warning");
    warning.dataset.role = "continue-warning";
    warning.setAttribute("role", "note");
    warning.hidden = true;

    const tools = h("p", "continue-note");
    tools.textContent = CONTINUE_WITH_COPY.toolsLeftOut;
    const unsent = h("p", "continue-note");
    unsent.textContent = CONTINUE_WITH_COPY.unsent;
    const limit = h("p", "continue-note");
    limit.textContent = CONTINUE_WITH_COPY.limit({ limit: CONTINUE_TEXT_LIMIT });

    const status = h("p", "review-note continue-status");
    status.dataset.role = "continue-status";
    status.setAttribute("role", "status");

    const actions = h("div", "continue-actions");
    const submitNow = (): void => {
      if (submit.disabled) return;
      const agentName = agent.value;
      if (agentName === "") return;
      const scope: ContinueScope = amount.value === "last" ? "last" : "whole";
      env.submit(agentName, scope);
      close();
    };
    const submit = button(CONTINUE_WITH_COPY.confirm, { className: "btn-primary", role: "continue-with-submit", onClick: submitNow });
    const cancel = button(CONTINUE_WITH_COPY.cancel, { className: "btn-secondary", role: "continue-with-cancel", onClick: close });
    actions.append(submit, cancel);

    form.append(agentField, amountField, warning, tools, unsent, limit, status, actions);
    el.append(head, form);

    agent.addEventListener("change", syncWarning);
    form.addEventListener("submit", (event: Event) => {
      event.preventDefault();
      submitNow();
    });
    return { root: el, refs: { agent, amount, warning, status, submit } };
  }

  panel = createOverlayPanel<ContinueRefs>({
    container,
    inert: env.transcript,
    ignoreImeOnEscape: true,
    build,
    onOpen: () => { answered = false; ask(); },
    onUnmount: () => {
      agents = [];
      answered = false;
    },
    restoreFocus: env.restoreFocus,
  });

  return {
    open() {
      panel.open();
      panel.refs?.agent.focus();
    },
    close: panel.close,
    isOpen: panel.isOpen,
    show(answer) {
      if (!panel.isOpen()) return;
      answered = true;
      renderAgents(answer);
    },
    setConnectionLive(live) {
      if (panel.refs === undefined || answered) return;
      if (live) ask();
      else showNote(CONTINUE_WITH_COPY.notConnected);
    },
    dispose: panel.dispose,
  };
}
