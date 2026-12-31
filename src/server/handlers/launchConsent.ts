// 8E1: launch and consent handlers out of attachView. The moved bodies
// are the pre-extraction text; only closure access became `ctx.*`. The launch
// helpers (`showConsentCard`, `startGranted`, `consentIsDurable`,
// `consentPending`, `show`, `postWelcome`) are read by other paths and
// stay in attachView, reached through ctx. No module-scope mutable state.

import { consentIdentityChangedNotice, decideLaunch, grantShownConsent, missingAgentDefinitionNotice } from "../../application/chatCommands.js";
import type { AuthorizedOf } from "../authority/types.js";
import type { ViewChannelDeps, ViewPort } from "../channelDeps.js";
import type { ConsentPurpose } from "../tabContext.js";
import type { ConsentLaunchTuple } from "../../storage/consentIdentity.js";

export const LAUNCH_CONSENT_COMMANDS = [
  "welcome/click",
  "consent/accept",
  "consent/decline",
] as const;

type LaunchConsentCommand = (typeof LAUNCH_CONSENT_COMMANDS)[number];
type LaunchConsentAuthorized = AuthorizedOf<LaunchConsentCommand>;

export type ConsentPending = {
  chatId: string;
  projectId: string;
  agentName: string;
  agentDefinition: ConsentLaunchTuple;
  purpose: ConsentPurpose;
};

/** The connection facts and launch helpers this family reads. Reassigned
 * closure variables are functions, so the call site reads the live value. */
export type LaunchConsentHandlersCtx = {
  readonly deps: Pick<ViewChannelDeps, "catalogFor">;
} & Pick<
  ViewPort,
  | "send" | "log" | "consentPending" | "postWelcome" | "showConsentCard" | "startGranted"
  | "consentIsDurable" | "answerConsent" | "restoreChatView" | "reconnectChatAfterConsent"
  | "runSafely" | "authorizedRuntime" | "show" | "consumeConsent" | "coveredChatId"
>;

export type LaunchConsentHandlers = {
  handle(authorized: LaunchConsentAuthorized): void;
};

export function createLaunchConsentHandlers(ctx: LaunchConsentHandlersCtx): LaunchConsentHandlers {
  function handle(authorized: LaunchConsentAuthorized): void {
    switch (authorized.command) {
      case "welcome/click": {
        const runtime = ctx.authorizedRuntime(authorized.target.projectId);
        // BeginLaunch is the launch authority. Root B may
        // start while root A is still establishing, and a duplicate launch of
        // the same in-flight agent is refused there with a truthful notice.
        ctx.runSafely("welcome/click", (async () => {
          const decision = decideLaunch(ctx.deps.catalogFor(authorized.target.projectId), runtime.consent, authorized.intent.name);
          if (decision.kind === "unknown-agent") {
            // The current effective catalog is authoritative;
            // a removed/renamed agent definition is an actionable refusal, never a
            // captured-agent definition launch.
            const missing = missingAgentDefinitionNotice(authorized.intent.name);
            ctx.log.warn(`channel: welcome/click refused — ${missing.reason}`);
            ctx.send({
              t: "configuration/missing-agent-definition",
              projectId: authorized.target.projectId,
              name: authorized.intent.name,
              reason: missing.reason,
              hint: missing.hint,
            });
            return;
          }
          if (decision.kind === "granted") {
            if (await ctx.consentIsDurable(runtime)) await ctx.startGranted(runtime, decision.entry, authorized.intent.startId);
            else {
              ctx.show({ kind: "launcher" });
              ctx.postWelcome();
            }
          } else {
            const startId = authorized.intent.startId;
            ctx.showConsentCard(runtime, decision.entry, { kind: "launch", ...(startId !== undefined ? { startId } : {}) });
          }
        })());
        return;
      }
      case "consent/accept": {
        const runtime = ctx.authorizedRuntime(authorized.target.projectId);
        const pending = ctx.consentPending();
        const coveredChatId = ctx.coveredChatId();
        ctx.consumeConsent();
        if (!pending || pending.chatId !== authorized.target.chatId || pending.projectId !== authorized.target.projectId) {
          ctx.log.warn("channel: consent/accept without a matching pending consent");
          ctx.show({ kind: "launcher" });
          ctx.postWelcome();
          return;
        }
        const refuseLaunch = (): void => {
          // The welcome view ends the start in the client, which then offers its
          // first message again; the covered chat is shown after it.
          ctx.show({ kind: "launcher" });
          ctx.postWelcome();
          if (coveredChatId !== "") ctx.restoreChatView(runtime, coveredChatId);
        };
        const launchStartId = pending.purpose.kind === "launch" ? pending.purpose.startId : undefined;
        const continuation = pending.purpose.kind === "continue"
          ? { sourceChatId: pending.purpose.sourceChatId, text: pending.purpose.text, cut: pending.purpose.cut }
          : undefined;
        // Grant compares the captured identity against the CURRENT effective catalog.
        ctx.runSafely("consent/accept", (async () => {
          const granted = grantShownConsent(ctx.deps.catalogFor(pending.projectId), runtime.consent, pending);
          if (granted.kind === "identity-changed") {
            ctx.log.warn("channel: consent identity changed since display — grant withdrawn");
            ctx.send(consentIdentityChangedNotice());
            if (pending.purpose.kind === "reconnect") {
              ctx.answerConsent(pending.chatId, false);
              ctx.restoreChatView(runtime, pending.purpose.chatId);
              return;
            }
            if (pending.purpose.kind === "continue") ctx.restoreChatView(runtime, pending.purpose.sourceChatId);
            else refuseLaunch();
            return;
          }
          const current = granted.entry;
          // Never report a grant as durable before its write
          // settled. A failed flush refuses the launch explicitly and
          // withdraws the grant.
          if (!await ctx.consentIsDurable(runtime, current)) {
            if (pending.purpose.kind === "reconnect") {
              ctx.answerConsent(pending.chatId, false);
              ctx.restoreChatView(runtime, pending.purpose.chatId);
            } else if (pending.purpose.kind === "continue") {
              ctx.restoreChatView(runtime, pending.purpose.sourceChatId);
            } else {
              refuseLaunch();
            }
            return;
          }
          if (pending.purpose.kind === "reconnect") {
            const chatId = pending.purpose.chatId;
            ctx.restoreChatView(runtime, chatId);
            if (!ctx.answerConsent(pending.chatId, true)) ctx.reconnectChatAfterConsent(runtime, chatId);
            return;
          }
          await ctx.startGranted(runtime, current, launchStartId, continuation);
        })());
        return;
      }
      case "consent/decline": {
        const pending = ctx.consentPending();
        const matches = pending !== undefined
          && pending.chatId === authorized.target.chatId
          && pending.projectId === authorized.target.projectId;
        ctx.consumeConsent();
        if (matches && pending.purpose.kind === "reconnect") {
          const runtime = ctx.authorizedRuntime(authorized.target.projectId);
          ctx.answerConsent(pending.chatId, false);
          ctx.restoreChatView(runtime, pending.purpose.chatId);
          return;
        }
        if (matches && pending.purpose.kind === "continue") {
          const runtime = ctx.authorizedRuntime(authorized.target.projectId);
          ctx.restoreChatView(runtime, pending.purpose.sourceChatId);
          return;
        }
        ctx.show({ kind: "launcher" });
        ctx.postWelcome();
        return;
      }
    }
  }
  return { handle };
}
