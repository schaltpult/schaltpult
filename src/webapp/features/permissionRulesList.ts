// The "always allow" rules in the settings drawer: each in full, with Remove.

import type { ServerFrameOf } from "../../wire/standaloneFrames.js";
import type { ClientCommand } from "../../wire/clientCommands.js";
import { PERMISSION_RULE_COPY as COPY } from "../../presentation/permissionRulesView.js";
import type { PermissionRulesAnswer } from "../../wire/protocol.js";

export type PermissionRulesList = {
  readonly element: HTMLElement;
  /** Ask the server for this project's rules; without a project there are none. */
  read(projectId: string | undefined): void;
  receive(answer: ServerFrameOf<"permission-rules">): void;
};

export function createPermissionRulesList(post: (message: ClientCommand) => void): PermissionRulesList {
  let shownProject: string | undefined;
  const element = document.createElement("section");
  element.id = "settings-permission-rules";
  element.className = "settings-section";
  element.hidden = true;
  const heading = document.createElement("h3");
  heading.id = "settings-permission-rules-heading";
  heading.className = "settings-section-heading";
  heading.textContent = COPY.title;
  element.setAttribute("aria-labelledby", heading.id);
  const about = document.createElement("p");
  about.className = "settings-description";
  about.textContent = `${COPY.about} ${COPY.trust}`;
  const status = document.createElement("p");
  status.dataset.role = "permission-rules-status";
  status.setAttribute("role", "status");
  status.tabIndex = -1;
  const list = document.createElement("ul");
  list.className = "settings-keys";
  element.append(heading, about, status, list);

  function show({ rules, problem }: PermissionRulesAnswer, said = ""): void {
    const refocus = list.contains(document.activeElement);
    status.textContent = problem ?? (rules.length === 0 ? `${said} ${COPY.empty}`.trim() : said);
    list.replaceChildren(...rules.map(rule => {
      const row = document.createElement("li");
      row.className = "settings-row permission-rule";
      row.dataset.role = "permission-rule";
      const title = document.createElement("strong");
      title.textContent = rule.title;
      const lines = document.createElement("ul");
      lines.className = "permission-rule-lines";
      lines.append(...rule.lines.map(line => {
        const item = document.createElement("li");
        item.textContent = line;
        return item;
      }));
      const remove = document.createElement("button");
      remove.type = "button";
      remove.dataset.role = "permission-rule-remove";
      remove.textContent = COPY.remove;
      remove.setAttribute("aria-label", `${COPY.remove}: ${rule.title}, ${rule.lines[0] ?? ""}`);
      remove.addEventListener("click", () => {
        removing = rule.id;
        post({ command: "settings/permission-rule-remove", id: rule.id });
      });
      row.append(title, lines, remove);
      return row;
    }));
    // The focused button is gone: stay in the list.
    if (refocus) (list.querySelector<HTMLElement>("button") ?? status).focus();
  }
  let removing: string | undefined;

  return {
    element,
    read(projectId) {
      element.hidden = projectId === undefined;
      if (projectId === undefined) return;
      if (projectId !== shownProject) {
        shownProject = projectId;
        removing = undefined;
        list.replaceChildren();
        status.textContent = COPY.loading;
      }
      post({ command: "settings/permission-rules" });
    },
    receive(answer) {
      if (answer.projectId !== shownProject) return;
      const done = removing !== undefined && !answer.rules.some(rule => rule.id === removing);
      removing = undefined;
      show(answer, done ? COPY.removed : "");
    },
  };
}
