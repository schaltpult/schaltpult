// "Always allow…" on a pending permission card: a button that first shows in
// full what the rule covers, and saves only after a second click. Opening it
// answers nothing.

import { PERMISSION_RULE_COPY as COPY } from "../presentation/permissionRulesView.js";
import type { PermissionRuleOffer } from "../wire/protocol.js";
import { h } from "./dom.js";

let counter = 0;

export function appendRuleOffer(card: HTMLElement, rule: PermissionRuleOffer, onSave: () => void): void {
  const row = h("div", "opts rule-offer-row");
  const open = h("button", "opt opt-secondary") as HTMLButtonElement;
  open.type = "button";
  open.dataset.role = "rule-offer";
  open.textContent = COPY.offer;
  open.setAttribute("aria-expanded", "false");
  let shown: HTMLElement | null = null;

  function close(): void {
    shown?.remove();
    shown = null;
    row.hidden = false;
    open.setAttribute("aria-expanded", "false");
    open.focus();
  }
  function show(): void {
    if (shown !== null) return;
    const box = h("div", "rule-confirm");
    box.dataset.role = "rule-confirm";
    box.setAttribute("role", "group");
    const heading = h("div", "card-title");
    heading.id = `rule-confirm-${++counter}`;
    heading.textContent = `${COPY.ask} ${rule.title}`;
    box.setAttribute("aria-labelledby", heading.id);
    const list = h("ul", "rule-lines");
    for (const line of rule.lines) {
      const item = h("li", "mono");
      item.textContent = line; // agent text: textContent only
      list.appendChild(item);
    }
    const note = h("div", "meta");
    note.textContent = `${COPY.help} ${COPY.trust}`;
    const answers = h("div", "opts");
    const back = h("button", "opt opt-secondary") as HTMLButtonElement;
    back.type = "button";
    back.dataset.role = "rule-back";
    back.textContent = COPY.back;
    back.addEventListener("click", close);
    const save = h("button", "opt opt-secondary") as HTMLButtonElement;
    save.type = "button";
    save.dataset.role = "rule-save";
    save.textContent = COPY.save;
    save.addEventListener("click", () => {
      if (save.disabled) return;
      card.querySelectorAll("button").forEach(button => { button.disabled = true; });
      onSave();
    });
    answers.append(back, save);
    box.append(heading, list, note, answers);
    card.insertBefore(box, row);
    shown = box;
    row.hidden = true;
    open.setAttribute("aria-expanded", "true");
    // Not the button that saves.
    back.focus();
  }
  open.addEventListener("click", show);
  row.appendChild(open);
  card.appendChild(row);
}
