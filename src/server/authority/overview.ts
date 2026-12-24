// N-3: the root-navigation family validated by validateOverviewIntent. The
// authority keys are stripped, then the shared pure validator gates
// membership and strict per-command keys. A forged/unknown/foreign chat is
// refused with zero effects.
import { validateOverviewIntent } from "../../agentOverview/overviewIntentValidator.js";
import { intentFields, refuse, type Authorizer } from "./shared.js";

type OverviewAuthorityCommand =
  | "overview/activate"
  | "overview/select-child"
  | "overview/toggle-expand"
  | "overview/toggle-idle-group"
  | "overview/rename"
  | "overview/pin"
  | "overview/mark-unread"
  | "overview/close-request"
  | "overview/close-confirm"
  | "overview/close-cancel"
  | "overview/restart-request"
  | "overview/cancel-turn"
  | "overview/start"
  | "overview/next-input";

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
    return {
      ok: true,
      command: {
        command: intent.command,
        target: { kind: "connection", projectId },
        intent,
      },
    };
  }
  if (projectId === null) return refuse(`${overviewCommand} without a project authority`);
  if (intent.command === "overview/select-child") {
    return {
      ok: true,
      command: {
        command: "overview/select-child",
        target: { kind: "chat", projectId, chatId: intent.chatId },
        intent,
      },
    };
  }
  if (intent.command === "overview/pin") {
    return { ok: true, command: { command: "overview/pin", target: { kind: "chat", projectId, chatId: intent.chatId }, intent } };
  }
  if (intent.command === "overview/rename") {
    return {
      ok: true,
      command: {
        command: "overview/rename",
        target: { kind: "chat", projectId, chatId: intent.chatId },
        intent,
      },
    };
  }
  return {
    ok: true,
    command: {
      command: intent.command,
      target: { kind: "chat", projectId, chatId: intent.chatId },
      intent,
    },
  };
};

export const OVERVIEW_AUTHORIZERS = {
  "overview/activate": overviewIntent,
  "overview/select-child": overviewIntent,
  "overview/toggle-expand": overviewIntent,
  "overview/toggle-idle-group": overviewIntent,
  "overview/rename": overviewIntent,
  "overview/pin": overviewIntent,
  "overview/mark-unread": overviewIntent,
  "overview/close-request": overviewIntent,
  "overview/close-confirm": overviewIntent,
  "overview/close-cancel": overviewIntent,
  "overview/restart-request": overviewIntent,
  "overview/cancel-turn": overviewIntent,
  "overview/start": overviewIntent,
  "overview/next-input": overviewIntent,
};
