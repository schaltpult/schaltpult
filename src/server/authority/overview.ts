// N-3: the root-navigation family validated by validateOverviewIntent. The
// authority keys are stripped, then the shared pure validator gates
// membership and strict per-command keys. A forged/unknown/foreign chat is
// refused with zero effects.
import { validateOverviewIntent } from "../../agentOverview/overviewIntentValidator.js";
import type { OverviewAuthorityCommand } from "./types.js";
import { intentFields, intentVerdict, refuse, type Authorizer } from "./shared.js";


const overviewIntent: Authorizer<OverviewAuthorityCommand> = (envelope, ctx) => {
  const { command: overviewCommand, projectId, facts, state } = ctx;
  const openChatIds = projectId !== null
    ? facts.openChatIds?.(projectId) ?? state.openChatIds
    : state.openChatIds;
  const restartOfferedChatIds = projectId !== null ? facts.restartOfferedChatIds?.(projectId) ?? [] : [];
  const childIdsByChat = projectId !== null ? facts.childIdsByChat?.(projectId) ?? {} : {};
  const verdict = validateOverviewIntent(intentFields(envelope), { openChatIds, restartOfferedChatIds, childIdsByChat });
  if (!verdict.accepted) return refuse(`intent rejected: ${verdict.reason}`);
  const intent = verdict.intent;
  if (intent.command === "overview/ready" || intent.command === "overview/local-ui" || intent.command === "overview/find" || intent.command === "overview/child-cancel") {
    return refuse(`intent rejected: unexpected overview command ${intent.command}`);
  }
  if (intent.command === "overview/start" || intent.command === "overview/next-input") {
    return intentVerdict(intent.command, { kind: "connection", projectId }, intent);
  }
  if (projectId === null) return refuse(`${overviewCommand} without a project authority`);
  if (intent.command === "overview/mark-all-read") return intentVerdict(intent.command, { kind: "project", projectId }, intent);
  return intentVerdict(intent.command, { kind: "chat", projectId, chatId: intent.chatId }, intent);
};

export const OVERVIEW_AUTHORIZERS = {
  "overview/activate": overviewIntent,
  "overview/select-child": overviewIntent,
  "overview/toggle-expand": overviewIntent,
  "overview/toggle-idle-group": overviewIntent,
  "overview/rename": overviewIntent,
  "overview/pin": overviewIntent,
  "overview/mark-unread": overviewIntent,
  "overview/mark-all-read": overviewIntent,
  "overview/close-request": overviewIntent,
  "overview/close-confirm": overviewIntent,
  "overview/close-cancel": overviewIntent,
  "overview/restart-request": overviewIntent,
  "overview/cancel-turn": overviewIntent,
  "overview/start": overviewIntent,
  "overview/next-input": overviewIntent,
};
