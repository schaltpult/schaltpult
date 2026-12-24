// "Always allowed": the rules of this project, each in full, with Remove.

import { PERMISSION_RULE_COPY as COPY } from "../presentation/permissionRulesView.js";
import type { PermissionRulesAnswer } from "../wire/protocol.js";
import type { MenuPage } from "./chatMenu.js";
import { cleanLine, literalText } from "./sanitize.js";

export type PermissionRulesHost = {
  /** Read the rules, or remove one. Undefined when the connection is lost. */
  ask(removeId?: string): Promise<PermissionRulesAnswer | undefined>;
  tell(text: string): void;
  refresh(): void;
  /** Close the open question. */
  close(): void;
};

export function permissionRulesPage(host: PermissionRulesHost): MenuPage {
  let answer: PermissionRulesAnswer | undefined;
  const show = (next: PermissionRulesAnswer | undefined, done?: string): void => {
    if (next === undefined) { host.tell("The connection was lost."); return; }
    answer = next;
    if (next.problem !== undefined) host.tell(cleanLine(next.problem));
    else if (done !== undefined) host.tell(done);
    host.refresh();
  };
  void host.ask().then(next => show(next));
  return {
    title: COPY.title,
    note: () => answer === undefined ? COPY.loading : answer.problem !== undefined ? cleanLine(answer.problem) : answer.rules.length === 0 ? COPY.empty : COPY.about,
    entries: () => (answer?.rules ?? []).map(rule => ({
      id: `rule:${rule.id}`,
      label: `${COPY.remove}: ${literalText(rule.title)}…`,
      detail: rule.lines.map(line => literalText(line).replace(/\n/g, " ")).join(" · "),
      ask: () => () => ({
        key: `rule:${rule.id}`, title: `${COPY.remove}: ${literalText(rule.title)}?`,
        rows: [
          ...rule.lines.map(line => ({ kind: "text" as const, text: literalText(line) })),
          { kind: "choice" as const, label: "Keep it", run: () => host.close() },
          { kind: "choice" as const, label: COPY.remove, run: () => { host.close(); void host.ask(rule.id).then(next => show(next, COPY.removed)); } },
        ],
      }),
    })),
  };
}
