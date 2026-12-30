// "Always allowed": the rules of this project, each in full, with Remove.

import { withEllipsis } from "../presentation/commandCopy.js";
import { PERMISSION_RULE_COPY as COPY } from "../presentation/permissionRulesView.js";
import type { PermissionRulesAnswer } from "../wire/protocol.js";
import type { MenuPage } from "./chatMenu.js";
import { answerNotice, choice, runPageRequest, words } from "./questions.js";
import { cleanLine, literalText } from "./sanitize.js";

type PermissionRulesHost = {
  /** Read the rules, or remove one. Undefined when the connection is lost. */
  ask(removeId?: string): Promise<PermissionRulesAnswer | undefined>;
  tell(text: string): void;
  refresh(): void;
  /** Close the open question. */
  close(): void;
};

export function permissionRulesPage(host: PermissionRulesHost): MenuPage {
  let answer: PermissionRulesAnswer | undefined;
  const show = (next: PermissionRulesAnswer | undefined, done?: string): void =>
    answerNotice(host, next, value => { answer = value; }, done);
  runPageRequest(() => host.ask(), next => show(next));
  return {
    title: COPY.title,
    note: () => answer === undefined ? COPY.loading : answer.problem !== undefined ? cleanLine(answer.problem) : answer.rules.length === 0 ? COPY.empty : COPY.about,
    entries: () => (answer?.rules ?? []).map(rule => ({
      id: `rule:${rule.id}`,
      label: withEllipsis(`${COPY.remove}: ${literalText(rule.title)}`),
      detail: rule.lines.map(line => literalText(line).replace(/\n/g, " ")).join(" · "),
      ask: () => () => ({
        key: `rule:${rule.id}`, title: `${COPY.remove}: ${literalText(rule.title)}?`,
        rows: [
          ...rule.lines.map(line => words(literalText(line))),
          choice("Keep it", () => host.close()),
          choice(COPY.remove, () => { host.close(); runPageRequest(() => host.ask(rule.id), next => show(next, COPY.removed)); }),
        ],
      }),
    })),
  };
}
