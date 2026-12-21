// 8E1: launch and consent handlers out of attachView. The moved bodies
// are the pre-extraction text; only closure access became `ctx.*`. The launch
// helpers (`showConsentCard`, `startGranted`, `consentIsDurable`,
// `consentPending`, `setSurface`, `postWelcome`) are read by other paths and
// stay in attachView, reached through ctx. No module-scope mutable state.

import { consentIdentityChangedNotice, decideLaunch, grantShownConsent, missingAgentDefinitionNotice } from "../../application/chatCommands.js";
import type { CatalogEntry } from "../../discovery/catalog.js";
import type { ProjectRuntime } from "../projectTypes.js";
import type { ConsentPurpose } from "../tabContext.js";
import type { AuthorizedCommand } from "../authority/types.js";
import type { ConnectionState } from "../connectionState.js";
import type { ConnectionAccess } from "../connectionAccess.js";
import type { ConsentLaunchTuple } from "../../storage/consentIdentity.js";

import type { Log } from "../../util/log.js";
export const LAUNCH_CONSENT_COMMANDS = [
  "welcome/click",
  "consent/accept",
  "consent/decline",
] as const;

export type LaunchConsentCommand = (typeof LAUNCH_CONSENT_COMMANDS)[number];
type LaunchConsentAuthorized = Extract<AuthorizedCommand, { command: LaunchConsentCommand }>;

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
  readonly deps: {
    readonly catalogFor: (projectId: string | undefined) => CatalogEntry[];
  };
  readonly send: (message: unknown) => void;
  readonly log: Log;
  consentPending(): ConsentPending | undefined;
  readonly state: Pick<ConnectionState, "view">;
  postWelcome(): void;
  showConsentCard(runtime: ProjectRuntime, entry: CatalogEntry, purpose: ConsentPurpose): void;
  startGranted(runtime: ProjectRuntime, entry: CatalogEntry, startId?: string): Promise<void>;
  consentIsDurable(runtime: ProjectRuntime): Promise<boolean>;
  /** Resolve the live reconnect consent continuation, if one awaits it. */
  answerConsent(consentChatId: string, granted: boolean): boolean;
  /** Restore the covered chat's view, or welcome when it is gone. */
  restoreChatView(runtime: ProjectRuntime, chatId: string): void;
  /** Reconnect a resumed tab's reconnect-purpose consent when no live
   * continuation awaits the answer. */
  reconnectChatAfterConsent(runtime: ProjectRuntime, chatId: string): void;
} & Pick<ConnectionAccess, "runSafely" | "authorizedRuntime" | "setSurface">;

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
              ctx.state.view = "welcome";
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
        ctx.setSurface({ kind: "launcher" });
        if (!pending || pending.chatId !== authorized.target.chatId || pending.projectId !== authorized.target.projectId) {
          ctx.log.warn("channel: consent/accept without a matching pending consent");
          ctx.state.view = "welcome";
          ctx.postWelcome();
          return;
        }
        const launchStartId = pending.purpose.kind === "launch" ? pending.purpose.startId : undefined;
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
            ctx.state.view = "welcome";
            ctx.postWelcome();
            return;
          }
          const current = granted.entry;
          // Never report a grant as durable before its write
          // settled. A failed flush refuses the launch explicitly; the
          // in-memory grant may survive but is never claimed durable.
          if (!await ctx.consentIsDurable(runtime)) {
            if (pending.purpose.kind === "reconnect") {
              ctx.answerConsent(pending.chatId, false);
              ctx.restoreChatView(runtime, pending.purpose.chatId);
            } else {
              ctx.state.view = "welcome";
              ctx.postWelcome();
            }
            return;
          }
          if (pending.purpose.kind === "reconnect") {
            const chatId = pending.purpose.chatId;
            ctx.restoreChatView(runtime, chatId);
            if (!ctx.answerConsent(pending.chatId, true)) ctx.reconnectChatAfterConsent(runtime, chatId);
            return;
          }
          await ctx.startGranted(runtime, current, launchStartId);
        })());
        return;
      }
      case "consent/decline": {
        const pending = ctx.consentPending();
        const matches = pending !== undefined
          && pending.chatId === authorized.target.chatId
          && pending.projectId === authorized.target.projectId;
        ctx.setSurface({ kind: "launcher" });
        if (matches && pending.purpose.kind === "reconnect") {
          const runtime = ctx.authorizedRuntime(authorized.target.projectId);
          ctx.answerConsent(pending.chatId, false);
          ctx.restoreChatView(runtime, pending.purpose.chatId);
          return;
        }
        ctx.state.view = "welcome";
        ctx.postWelcome();
        return;
      }
    }
  }
  return { handle };
}
