// The "always allow" rules: made by the user on a permission card, bound to one
// project and one agent definition. What a rule covers is in permissionScope.ts;
// where the list is stored is each host's own (`load`, `save`).
//
// The stored list is read for every request: a rule removed in another window
// or server is gone here too. A list that cannot be read means no rules.

import { createHash } from "node:crypto";
import {
  consentIdentity, encodeConsentRecord, parseTrustedIdentity, sameConsentIdentity,
  type ConsentIdentity, type ConsentLaunchTuple,
} from "../storage/consentIdentity.js";
import { createSerializedDocumentStore } from "../storage/serializedDocument.js";
import { errorMessage } from "../util/errorMessage.js";
import { isPlainObject } from "../util/guards.js";
import { literalText } from "../util/literalText.js";
import type { Log } from "../util/log.js";
import type { PermissionRulesAnswer, PermissionRuleView } from "../wire/protocol.js";
import { describeScope, parseScope, permissionScope, scopeKey, type PermissionScope, type ScopeRequest } from "./permissionScope.js";

export const PERMISSION_RULES_VERSION = 1;
const MAX_PERMISSION_RULES = 500;

/** A rule that is not saved: what the card offers. */
export type PermissionRuleDraft = { readonly agent: ConsentIdentity; readonly scope: PermissionScope };
type PermissionRule = PermissionRuleDraft & { readonly project: string };

export type PermissionRulesStorage = {
  /** The stored document; undefined when there is none. Throws when it cannot be read. */
  load(): unknown;
  save(document: { version: number; rules: readonly PermissionRule[] }): Promise<void>;
};

/** What one chat needs. */
export type ChatPermissionRules = {
  /** The rule this request could have; undefined when no rule can cover it. */
  draft(definition: ConsentLaunchTuple, request: ScopeRequest): PermissionRuleDraft | undefined;
  allows(draft: PermissionRuleDraft): boolean;
};

export type PermissionRules = {
  forChat(project: string, agentName: string): ChatPermissionRules;
  list(project: string): PermissionRulesAnswer;
  /** `problem` says why nothing was saved. */
  add(project: string, draft: PermissionRuleDraft): Promise<PermissionRulesAnswer>;
  remove(project: string, id: string): Promise<PermissionRulesAnswer>;
  flush(): Promise<void>;
  /** Reset-all: no write from now on. */
  latch(): void;
};

const sameRule = (a: PermissionRule, b: PermissionRule): boolean =>
  a.project === b.project && sameConsentIdentity(a.agent, b.agent) && scopeKey(a.scope) === scopeKey(b.scope);

const idOf = (rule: PermissionRule): string => createHash("sha256")
  .update(JSON.stringify([rule.project, encodeConsentRecord(rule.agent), scopeKey(rule.scope)])).digest("hex");

/** One bad entry makes the whole list unreadable: nobody knows what else changed. */
function parseRules(document: unknown): PermissionRule[] {
  if (document === undefined) return [];
  if (!isPlainObject(document) || document.version !== PERMISSION_RULES_VERSION || !Array.isArray(document.rules)) {
    throw new Error("the stored list is not readable");
  }
  return document.rules.map((entry: unknown) => {
    const agent = isPlainObject(entry) ? parseTrustedIdentity(JSON.stringify(entry.agent)) : null;
    const scope = isPlainObject(entry) ? parseScope(entry.scope) : undefined;
    if (!isPlainObject(entry) || typeof entry.project !== "string" || agent === null || scope === undefined) {
      throw new Error("the stored list has an entry that is not readable");
    }
    return { project: entry.project, agent, scope };
  });
}

function viewOf(rule: PermissionRule): PermissionRuleView {
  const { title, lines } = describeScope(rule.scope);
  return { id: idOf(rule), title, lines: [...lines, ...agentLines(rule)] };
}
const agentLines = ({ agent, scope }: PermissionRuleDraft): string[] =>
  [`Agent: ${literalText(agent.agent)}`, `Project: ${literalText(scope.directory)}`];

/** What the user reads before a rule is saved. */
export function describeDraft(draft: PermissionRuleDraft): { title: string; lines: string[] } {
  const { title, lines } = describeScope(draft.scope);
  return { title, lines: [...lines, ...agentLines(draft)] };
}

export function createPermissionRules(storage: PermissionRulesStorage, log: Log): PermissionRules {
  /** Removed here and not written yet, whatever the stored list still says. */
  const removed = new Set<string>();
  let reported: string | undefined;

  function read(): { rules: PermissionRule[]; problem?: string } {
    try {
      const rules = parseRules(storage.load());
      reported = undefined;
      return { rules: rules.filter(rule => !removed.has(idOf(rule))) };
    } catch (error) {
      const problem = `The permission rules could not be read, so none applies: ${errorMessage(error)}`;
      if (problem !== reported) log.error(`permission rules: ${problem}`);
      reported = problem;
      return { rules: [], problem };
    }
  }

  function list(project: string, problem?: string): PermissionRulesAnswer {
    const state = read();
    const said = problem ?? state.problem;
    return {
      rules: state.rules.filter(rule => rule.project === project).map(viewOf),
      ...(said === undefined ? {} : { problem: said }),
    };
  }

  const document = createSerializedDocumentStore<PermissionRule[]>({
    load: () => storage.load(),
    save: async rules => {
      const written = [...removed];
      await storage.save({ version: PERMISSION_RULES_VERSION, rules });
      // `next` is without them. From here on the stored list decides, so that a
      // rule saved again in another window counts.
      for (const id of written) removed.delete(id);
    },
    version: PERMISSION_RULES_VERSION,
    parse: stored => {
      const rules = parseRules(stored);
      reported = undefined;
      return rules.filter(rule => !removed.has(idOf(rule)));
    },
    latchable: true,
    readProblem: error => {
      const problem = `The permission rules could not be read, so none applies: ${errorMessage(error)}`;
      if (problem !== reported) log.error(`permission rules: ${problem}`);
      reported = problem;
      return problem;
    },
    saveProblem: error => {
      const failure = `The permission rules could not be saved: ${errorMessage(error)}`;
      log.error(`permission rules: ${failure}`);
      return failure;
    },
  });

  async function change(project: string, edit: (rules: PermissionRule[]) => PermissionRule[] | string): Promise<PermissionRulesAnswer> {
    const outcome = await document.change(edit);
    // Every outcome ends in the same fresh list read, so another window's rule counts.
    return outcome.ok ? list(project) : list(project, outcome.problem);
  }

  return {
    forChat: (project, agentName) => ({
      draft(definition, request) {
        const scope = permissionScope(request);
        return scope === undefined ? undefined : { agent: consentIdentity(agentName, definition), scope };
      },
      allows: draft => read().rules.some(rule => sameRule(rule, { ...draft, project })),
    }),
    list: project => list(project),
    add: (project, draft) => {
      const rule: PermissionRule = { project, agent: draft.agent, scope: draft.scope };
      return change(project, rules => {
        removed.delete(idOf(rule));
        if (rules.some(other => sameRule(other, rule))) return rules;
        if (rules.length >= MAX_PERMISSION_RULES) return `At most ${MAX_PERMISSION_RULES} rules can be saved.`;
        return [...rules, rule];
      });
    },
    remove: (project, id) => {
      // From now on, not only once it is written.
      removed.add(id);
      return change(project, rules => rules.filter(rule => rule.project !== project || idOf(rule) !== id));
    },
    flush: () => document.flush(),
    latch: () => document.latch(),
  };
}
