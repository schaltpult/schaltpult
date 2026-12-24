// "Schaltpult: Always Allowed Requests…": the rules of this workspace; picking
// one asks and removes it.

import * as vscode from "vscode";
import type { PermissionRules } from "../chat/permissionRules.js";
import { PERMISSION_RULE_COPY as COPY } from "../presentation/permissionRulesView.js";

export const PERMISSION_RULES_COMMAND = "schaltpult.permissionRules";
/** The rules are in the workspace's own storage, so all of them are this project's. */
export const VSCODE_RULES_PROJECT = "workspace";

/** "$(name)" in a pick list is an icon; in a command it is text. */
const plain = (text: string): string => text.replace(/\$\(/g, "\\$(");

export function createPermissionRulesCommand(rules: PermissionRules): () => Promise<void> {
  return async () => {
    for (;;) {
      const { rules: list, problem } = rules.list(VSCODE_RULES_PROJECT);
      if (problem !== undefined) { void vscode.window.showQuickPick([{ label: problem }], { title: COPY.title }); return; }
      if (list.length === 0) { void vscode.window.showQuickPick([{ label: COPY.empty }], { title: COPY.title }); return; }
      const picked = await vscode.window.showQuickPick(
        list.map(rule => ({ label: rule.title, detail: plain(rule.lines.join(" · ")), rule })),
        { title: COPY.title, placeHolder: "Choose a rule to see it in full or to remove it", matchOnDetail: true },
      );
      if (picked === undefined) return;
      const { id, title, lines } = picked.rule;
      const choice = await vscode.window.showQuickPick([
        { label: COPY.back, remove: false },
        { label: `$(trash) ${COPY.remove}`, remove: true },
        ...lines.map(line => ({ label: plain(line), remove: false })),
      ], { title });
      if (choice?.remove !== true) continue;
      const answer = await rules.remove(VSCODE_RULES_PROJECT, id);
      if (answer.problem !== undefined) { void vscode.window.showQuickPick([{ label: answer.problem }], { title: COPY.title }); return; }
    }
  };
}
