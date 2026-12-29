// The Agents row inline confirmation block: own build, patch, open/close and
// teardown, plus the open-block set and the revision the user reviewed.

import type { AgentsRowConfirm, AgentsRowView } from "../agentsView/contract.js";
import { h, setText } from "./dom.js";
import type { RowEls } from "./agentsRows.js";

export type InlineQuestion = "own" | "delete" | "delete-again";

/** The question the block shows, while the row still has it. */
export function shownConfirm(row: AgentsRowView | undefined, question: InlineQuestion = "own"): AgentsRowConfirm | undefined {
  if (question === "own") return row?.confirm;
  return row?.deletion?.[question === "delete" ? 0 : 1];
}

export type InlineBlock = {
  readonly element: HTMLElement;
  question: InlineQuestion;
  kind: AgentsRowConfirm["kind"];
  readonly prompt: HTMLElement;
  readonly facts: HTMLElement;
  readonly notes: HTMLElement;
  readonly confirmBtn: HTMLButtonElement;
  readonly cancelBtn: HTMLButtonElement;
  json?: string;
  /** The consent revision the user was shown when the block was opened. The
   * grant echoes THIS value, never a later snapshot's. */
  revision?: string;
};

export interface AgentsInlineIntents {
  deleteSession(agentName: string, cwd: string, sessionId: string): void;
  consent(agentName: string, revision?: string): void;
  forgetSession(sessionId: string, agentName?: string, cwd?: string): void;
}

export interface AgentsInlinePort {
  readonly intents: AgentsInlineIntents;
  readonly current: Map<string, AgentsRowView>;
  readonly rows: Map<string, RowEls>;
  focusRow(rowId: string): void;
  isDisposed(): boolean;
}

export interface AgentsInlineController {
  open(rowId: string, question?: InlineQuestion): void;
  patch(row: AgentsRowView): void;
  close(rowId: string, options?: { restoreFocus?: boolean }): void;
  teardown(rowId: string): void;
}

export function createAgentsInline(port: AgentsInlinePort): AgentsInlineController {
  const { intents, current, rows, focusRow, isDisposed } = port;
  /** Row ids whose inline confirmation block is open (survives snapshot patches). */
  const openBlocks = new Set<string>();

  function buildBlock(els: RowEls, row: AgentsRowView, question: InlineQuestion): InlineBlock | undefined {
    const confirm = shownConfirm(row, question);
    if (confirm === undefined) return undefined;
    const element = h("div", "agents-inline");
    element.dataset.role = "agents-inline";
    element.setAttribute("role", "group");
    element.setAttribute("tabindex", "-1");
    element.dataset.kind = confirm.kind;
    element.setAttribute("aria-labelledby", els.label.id);
    element.setAttribute("hidden", "");
    const prompt = h("p", "agents-inline-prompt");
    prompt.dataset.role = "agents-inline-prompt";
    const facts = h("div", "agents-consent-facts");
    facts.dataset.role = "agents-consent-facts";
    const notes = h("div", "agents-inline-notes");
    notes.dataset.role = "agents-inline-notes";
    const actions = h("div", "agents-inline-actions");
    const confirmBtn = h("button", "agents-inline-action") as HTMLButtonElement;
    confirmBtn.dataset.role = "agents-inline-action";
    confirmBtn.type = "button";
    const cancelBtn = h("button", "agents-inline-cancel") as HTMLButtonElement;
    cancelBtn.dataset.role = "agents-inline-cancel";
    cancelBtn.type = "button";
    actions.append(confirmBtn, cancelBtn);
    element.append(prompt, facts, notes, actions);
    els.item.appendChild(element);
    const block: InlineBlock = { element, question, kind: confirm.kind, prompt, facts, notes, confirmBtn, cancelBtn };
    confirmBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const cur = current.get(row.id);
      const reviewed = block.revision;
      if (block.question === "delete") {
        open(row.id, "delete-again");
        return;
      }
      close(row.id);
      if (block.question === "delete-again") {
        if (cur?.deletion !== undefined && cur.agentName !== undefined && cur.cwd !== undefined && cur.sessionId !== undefined) {
          intents.deleteSession(cur.agentName, cur.cwd, cur.sessionId);
        }
      } else if (cur?.confirm?.kind === "consent" && cur.agentName !== undefined) {
        // Only the revision the user opened can be granted; an agent definition that
        // changed since collapsed the block (patch) and needs a re-open.
        if (reviewed !== undefined) intents.consent(cur.agentName, reviewed);
      } else if (cur?.confirm?.kind === "forget" && cur.sessionId !== undefined) {
        intents.forgetSession(cur.sessionId, cur.agentName, cur.cwd);
      }
    });
    cancelBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      close(row.id);
    });
    element.addEventListener("click", (e) => e.stopPropagation()); // a click on the question is not one on its row
    element.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      close(row.id);
    });
    return block;
  }

  function patchBlock(block: InlineBlock, row: AgentsRowView): void {
    const confirm = shownConfirm(row, block.question);
    if (confirm === undefined) return;
    const json = JSON.stringify(confirm);
    if (json === block.json) return;
    // A changed consent revision under an open block means the command the user
    // is reading is no longer the effective one: close it so granting requires
    // an explicit re-open of the new facts.
    const supersedes = openBlocks.has(row.id)
      && confirm.kind === "consent"
      && block.revision !== undefined
      && confirm.revision !== block.revision;
    block.json = json;
    block.kind = confirm.kind;
    block.element.dataset.kind = confirm.kind;
    setText(block.prompt, confirm.prompt);
    block.notes.replaceChildren();
    const facts = block.facts;
    facts.replaceChildren();
    for (const fact of confirm.facts) {
      const line = h("p", "agents-inline-fact");
      line.dataset.role = "agents-inline-fact";
      const label = h("span", "agents-inline-fact-label");
      label.dataset.role = "agents-inline-fact-label";
      label.textContent = fact.label;
      const value = h("span", fact.mono === true ? "agents-inline-mono" : "agents-inline-value");
      value.dataset.role = fact.mono === true ? "agents-inline-mono" : "agents-inline-value";
      value.textContent = fact.value;
      line.append(label, value);
      facts.appendChild(line);
    }
    for (const note of confirm.notes) {
      const line = h("p", "agents-inline-note");
      line.dataset.role = "agents-inline-note";
      line.textContent = note;
      block.notes.appendChild(line);
    }
    setText(block.confirmBtn, confirm.confirmLabel);
    setText(block.cancelBtn, confirm.cancelLabel);
    // The last question has "keep" where "continue" was: a double click deletes nothing.
    // Moved only when needed: a moved button loses the focus.
    const [first, last] = block.question === "delete-again"
      ? [block.cancelBtn, block.confirmBtn]
      : [block.confirmBtn, block.cancelBtn];
    const buttons = first.parentElement;
    if (buttons !== null && buttons.children[0] !== first) buttons.insertBefore(first, last);
    // A pushed snapshot is not a user action: only hand focus back to the row
    // when it was inside the block that is vanishing, never pull it from
    // elsewhere (the chat composer, another control).
    if (supersedes) close(row.id, { restoreFocus: block.element.contains(document.activeElement as never) });
  }

  function open(rowId: string, question: InlineQuestion = "own"): void {
    if (isDisposed()) return;
    const row = current.get(rowId);
    const els = rows.get(rowId);
    const confirm = shownConfirm(row, question);
    if (row === undefined || confirm === undefined || els === undefined) return;
    let block = els.inline;
    if (block === undefined) {
      block = buildBlock(els, row, question);
      if (block === undefined) return;
      els.inline = block;
    } else {
      block.question = question;
    }
    patchBlock(block, row);
    if (els.inline === undefined) return;
    block.revision = confirm.kind === "consent" ? confirm.revision : undefined;
    openBlocks.add(rowId);
    els.item.classList.add("has-inline");
    if (row.type !== "agent") els.item.setAttribute("aria-expanded", "true");
    block.element.removeAttribute("hidden");
    block.element.focus();
  }

  function patch(row: AgentsRowView): void {
    const els = rows.get(row.id);
    if (els === undefined) return;
    const confirm = shownConfirm(row, els.inline?.question);
    if (confirm === undefined) {
      teardown(row.id);
      return;
    }
    const block = els.inline;
    if (block === undefined) return;
    patchBlock(block, row);
    if (openBlocks.has(row.id)) {
      block.element.removeAttribute("hidden");
      els.item.classList.add("has-inline");
    }
  }

  /** `restoreFocus` is true for the user-initiated Cancel/Escape/confirm paths;
   * a snapshot-driven close passes it only when focus was inside the block. */
  function close(rowId: string, options: { restoreFocus?: boolean } = {}): void {
    const restoreFocus = options.restoreFocus ?? true;
    const els = rows.get(rowId);
    const block = els?.inline;
    if (els === undefined || block === undefined) return;
    openBlocks.delete(rowId);
    block.element.setAttribute("hidden", "");
    els.item.classList.remove("has-inline");
    const row = current.get(rowId);
    if (row !== undefined && row.type !== "agent") els.item.removeAttribute("aria-expanded");
    // Escape/Cancel return focus to the owning row action.
    const target = block.kind === "forget" ? els.forgetBtn : block.kind === "delete" ? els.deleteBtn : els.item;
    if (restoreFocus && !isDisposed() && target?.isConnected === true) {
      // A session row's actions are visibility-hidden until the row is hovered
      // or the roving owner; a pointer that left the row while the block was
      // open would make the action unfocusable. Make the row the owner first.
      if (target !== els.item) focusRow(rowId);
      target.focus();
    }
  }

  function teardown(rowId: string): void {
    const els = rows.get(rowId);
    const block = els?.inline;
    if (els !== undefined && block !== undefined) {
      block.element.remove();
      els.inline = undefined;
      els.item.classList.remove("has-inline");
      const row = current.get(rowId);
      if (row !== undefined && row.type !== "agent") els.item.removeAttribute("aria-expanded");
    }
    openBlocks.delete(rowId);
  }

  return { open, patch, close, teardown };
}
