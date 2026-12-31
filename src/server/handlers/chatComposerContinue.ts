// The composer's "Continue with another agent" commands: the other agents of
// the project and the granted/consent launch that carries the text.

import { agentDisplayName } from "../../discovery/catalog.js";
import { decideLaunch } from "../../application/chatCommands.js";
import { messageText } from "../../messages/catalog.js";
import {
  otherAgents,
  planContinueWith,
  raiseContinueProblem,
  type ContinuePayload,
  type ContinueProblem,
} from "../../application/continueWith.js";
import type { AuthorizedOf } from "../authority/types.js";
import type { ChatComposerHandlersCtx } from "./chatComposerCtx.js";

export const CHAT_COMPOSER_CONTINUE_COMMANDS = [
  "chat/continue-options",
  "chat/continue-with",
] as const;

type ContinueCommand = (typeof CHAT_COMPOSER_CONTINUE_COMMANDS)[number];
type ContinueAuthorized = AuthorizedOf<ContinueCommand>;

type ChatComposerContinueCtx = Pick<
  ChatComposerHandlersCtx,
  | "deps" | "state" | "post" | "log" | "tabId" | "centerOf" | "entryOf" | "authorizedRuntime"
  | "showConsentCard" | "startGranted" | "consentIsDurable" | "runSafely"
>;

export type ChatComposerContinueHandlers = {
  handle(authorized: ContinueAuthorized): void;
};

export function createChatComposerContinueHandlers(ctx: ChatComposerContinueCtx): ChatComposerContinueHandlers {
  function handle(authorized: ContinueAuthorized): void {
    switch (authorized.command) {
      case "chat/continue-options": {
        const { chatId, projectId } = authorized.target;
        const entry = ctx.entryOf(chatId);
        if (entry === undefined) {
          ctx.log.warn("channel: chat/continue-options for an unknown chat");
          return;
        }
        ctx.post({
          t: "continue-options",
          chatId,
          agents: otherAgents(ctx.deps.catalogFor(projectId), entry.agentName),
        });
        return;
      }
      case "chat/continue-with": {
        const { chatId, projectId } = authorized.target;
        const runtime = ctx.authorizedRuntime(projectId);
        const entry = ctx.entryOf(chatId);
        if (entry === undefined) {
          ctx.log.warn("channel: chat/continue-with for an unknown chat");
          return;
        }
        const catalog = ctx.deps.catalogFor(projectId);
        const report = (problem: ContinueProblem): void => {
          raiseContinueProblem(ctx.centerOf(projectId), chatId, problem, {
            targetTabId: ctx.tabId,
            log: line => ctx.log.warn(`channel: ${line}`),
          });
        };
        const plan = planContinueWith({
          catalog,
          source: {
            chatId,
            agentName: entry.agentName,
            cwd: entry.cwd,
            title: ctx.state.rootsPresentation?.titleOf(chatId) ?? entry.chat.sessionTitle() ?? entry.agentName,
            agentDisplayName: agentDisplayName(catalog, entry.agentName),
            items: entry.chat.snapshot().items,
          },
          targetAgentName: authorized.intent.agent,
          scope: authorized.intent.scope,
        });
        if (!plan.ok) {
          report(plan.problem);
          return;
        }
        const decision = decideLaunch(catalog, runtime.consent, plan.entry.name);
        if (decision.kind === "unknown-agent") {
          const params = { agent: plan.entry.name };
          report({
            code: "configuration.missing-agent-definition",
            params,
            text: messageText("configuration.missing-agent-definition", params),
          });
          return;
        }
        const continuation: ContinuePayload = { sourceChatId: chatId, text: plan.text, cut: plan.cut };
        if (decision.kind === "consent-required") {
          ctx.showConsentCard(runtime, decision.entry, {
            kind: "continue",
            sourceChatId: continuation.sourceChatId,
            text: continuation.text,
            cut: continuation.cut,
          });
          return;
        }
        ctx.runSafely("chat/continue-with", (async () => {
          if (await ctx.consentIsDurable(runtime)) {
            await ctx.startGranted(runtime, decision.entry, undefined, continuation);
          }
        })());
        return;
      }
    }
  }
  return { handle };
}
