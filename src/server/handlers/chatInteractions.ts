// 8E2: the answer, form, auto-approve and sign-in handlers out of
// attachView. The moved bodies are the pre-extraction text; only closure
// access became `ctx.*`. `dropOwnPartialForm` and `publishAnswered` move with
// their only callers; every other helper is reached through ctx. No
// module-scope mutable state.

import { answerElicitation, answerPermission, resolveUrlCard, saveAnsweredRule, setChatAutoApprove, signOutChat } from "../../application/chatCommands.js";
import type { AuthorizedOf } from "../authority/types.js";
import type { ProjectTabOriginEvent } from "../projectEvents.js";
import { liveChat } from "../liveChat.js";
import type { StandaloneAuthFlow } from "../standaloneAuth.js";
import type { ViewChannelDeps, ViewPort } from "../channelDeps.js";
import { ownerInScope } from "../../wire/interactionTypes.js";

export const CHAT_INTERACTIONS_COMMANDS = [
  "chat/permission-answer",
  "chat/elicitation-answer",
  "chat/url-open-result",
  "chat/partial-form",
  "chat/auto-approve-toggle",
  "chat/auth-pick",
  "chat/auth-cancel",
  "chat/auth-retry",
  "chat/auth-dismiss",
  "chat/auth-open",
  "chat/auth-sign-in",
  "chat/auth-sign-out",
] as const;

type ChatInteractionsCommand = (typeof CHAT_INTERACTIONS_COMMANDS)[number];
type ChatInteractionsAuthorized = AuthorizedOf<ChatInteractionsCommand>;

/** The connection facts this family reads. The reassigned connection facts are the shared
 * `state` record (N-2), so a read is always the live value. */
export type ChatInteractionsHandlersCtx = {
  readonly deps: Pick<ViewChannelDeps, "projects" | "permissionRules">;
  readonly state: Pick<ViewPort["state"], "viewContext">;
} & Pick<
  ViewPort,
  | "projectEvents" | "tabId" | "send" | "log" | "postChildStaleNotice"
  | "postInteractions" | "postAuthCard" | "runSafely" | "authorizedRuntime"
>;

export type ChatInteractionsHandlers = {
  handle(authorized: ChatInteractionsAuthorized): void;
};

export function createChatInteractionsHandlers(ctx: ChatInteractionsHandlersCtx): ChatInteractionsHandlers {
  /** This connection settled the card, so its own values are
   * stale-but-explained — dropped without a cross-tab notice. */
  function dropOwnPartialForm(chatId: string, childId: string | undefined, interactionId: string): void {
    ctx.state.viewContext.clearPartialForm({ chatId, ...(childId !== undefined ? { childId } : {}), interactionId });
  }

  /** Only a committed user settlement is other-tab news.
   * Agent-initiated cancels/dismissals and retirement never publish it. */
  function publishAnswered(projectId: string, chatId: string, form?: ProjectTabOriginEvent["form"]): void {
    ctx.projectEvents.publish(projectId, {
      t: "tab/origin",
      projectId,
      kind: "answered",
      chatId,
      originTabId: ctx.tabId,
      ...(form !== undefined ? { form } : {}),
    });
  }

  /** The shared tail of the live sign-in flow commands: resolve the project's
   * flow, warn when there is none, run the action under `runSafely` and
   * re-post the card. */
  function runAuthAction(
    command: ChatInteractionsCommand,
    target: { readonly projectId: string; readonly chatId: string },
    action: (auth: StandaloneAuthFlow, chatId: string) => void,
  ): void {
    const runtime = ctx.authorizedRuntime(target.projectId);
    const auth = runtime.auth();
    if (auth === undefined) { ctx.log.warn(`channel: ${command} for a chat with no live sign-in flow`); return; }
    const chatId = target.chatId;
    ctx.runSafely(command, (async () => {
      action(auth, chatId);
      ctx.postAuthCard(chatId, auth.describe(chatId));
    })());
  }

  function handle(authorized: ChatInteractionsAuthorized): void {
    switch (authorized.command) {
      case "chat/permission-answer": {
        // Parity: resolve strictly through the owning aggregate's
        // exactly-once tracker; a raced/duplicate intent settles at most once.
        // The card lookup is filtered by the typed child
        // owner, so a root card and a child card never alias.
        const runtime = ctx.authorizedRuntime(authorized.target.projectId);
        const chat = runtime.application()?.registry.get(authorized.target.chatId)?.chat;
        if (!chat) { ctx.log.warn("channel: chat/permission-answer for an unknown chat"); return; }
        const targetChildId = authorized.target.childId;
        const answered = answerPermission(chat, authorized.intent, { childId: targetChildId });
        if (!answered.settled) {
          ctx.log.warn(`channel: permission answer ignored — interaction ${authorized.intent.interactionId} (${answered.reason})`);
          ctx.postChildStaleNotice(authorized.target.chatId, targetChildId);
          return;
        }
        publishAnswered(runtime.projectId, authorized.target.chatId);
        if (answered.rule === undefined) return;
        const { projectId } = runtime;
        const rules = ctx.deps.permissionRules;
        ctx.runSafely("chat/permission-answer", saveAnsweredRule(
          rules === undefined ? undefined : async rule => {
            const answer = await rules.add(projectId, rule);
            // An open settings page shows the new rule.
            ctx.send({ t: "permission-rules", projectId, ...answer });
            return answer;
          }, answered.rule, authorized.target.chatId,
        ).then(notice => { if (notice !== undefined) ctx.send(notice); }));
        return;
      }
      case "chat/elicitation-answer": {
        // Re-validate against the captured schema host-side.
        // Invalid or unsupported-required accepts settle the card cancelled
        // exactly once and re-push; they never reach the agent as a partial answer.
        const runtime = ctx.authorizedRuntime(authorized.target.projectId);
        const chat = runtime.application()?.registry.get(authorized.target.chatId)?.chat;
        if (!chat) { ctx.log.warn("channel: chat/elicitation-answer for an unknown chat"); return; }
        const intent = authorized.intent;
        const targetChildId = authorized.target.childId;
        const answeredForm = { interactionId: intent.interactionId, ...(targetChildId !== undefined ? { childId: targetChildId } : {}) };
        const answered = answerElicitation(chat, intent, { childId: targetChildId }, {
          onRejected: ({ unsupportedRequired }) => ctx.log.warn(`channel: elicitation answer rejected by re-validation${unsupportedRequired ? " (unsupported required fields)" : ""}`),
        });
        switch (answered.kind) {
          case "no-pending-card":
          case "not-pending":
            ctx.log.warn(`channel: elicitation answer ignored — interaction ${intent.interactionId} is not pending`);
            ctx.postChildStaleNotice(authorized.target.chatId, targetChildId);
            return;
          case "not-a-form":
            // The URL path is chat/url-open-result; an accept here is inert.
            ctx.log.warn(`channel: elicitation accept ignored — interaction ${intent.interactionId} is not a form`);
            return;
          case "cancelled-unconstructable":
          case "cancelled-invalid":
            // No accept path exists for a malformed/no-renderable card, and an invalid or
            // unsupported-required accept never reaches the agent as a partial answer:
            // the card settled cancelled exactly once and re-pushes.
            if (answered.cancelled) {
              dropOwnPartialForm(authorized.target.chatId, targetChildId, intent.interactionId);
              publishAnswered(runtime.projectId, authorized.target.chatId, answeredForm);
            }
            ctx.postInteractions(authorized.target.chatId, targetChildId);
            return;
          case "settled":
            dropOwnPartialForm(authorized.target.chatId, targetChildId, intent.interactionId);
            publishAnswered(runtime.projectId, authorized.target.chatId, answeredForm);
            return;
        }
      }
      case "chat/url-open-result": {
        // The browser reports its own open attempt. Only a
        // pending root URL card with a re-parsed, openable http(s) URL may be
        // accepted, and only on `opened`. blocked/failed log only — the card
        // stays pending; the initiating tab already shows the local failure.
        const runtime = ctx.authorizedRuntime(authorized.target.projectId);
        const chat = runtime.application()?.registry.get(authorized.target.chatId)?.chat;
        if (!chat) { ctx.log.warn("channel: chat/url-open-result for an unknown chat"); return; }
        const { interactionId } = authorized.target;
        const targetChildId = authorized.target.childId;
        const resolved = resolveUrlCard(chat, interactionId, targetChildId);
        if (resolved.kind === "no-card") {
          ctx.log.warn(`channel: url-open-result ignored — interaction ${interactionId} is not a pending url card`);
          ctx.postChildStaleNotice(authorized.target.chatId, targetChildId);
          return;
        }
        if (resolved.kind === "not-openable") {
          ctx.log.warn(`channel: url-open-result ignored — interaction ${interactionId} has a non-openable url`);
          return;
        }
        const payload = authorized.payload;
        if (payload.outcome !== "opened") {
          const detail = `channel: url open ${payload.outcome}${payload.reason === undefined ? "" : ` (${payload.reason})`} — card ${interactionId} stays pending`;
          switch (payload.outcome) {
            case "failed":
              ctx.log.error(detail);
              return;
            case "blocked":
              ctx.log.warn(detail);
              return;
          }
        }
        const settled = chat.resolveInteraction(interactionId, { action: "accept" });
        if (!settled) {
          ctx.log.warn(`channel: url-open-result ignored — interaction ${interactionId} is not pending`);
          ctx.postChildStaleNotice(authorized.target.chatId, targetChildId);
        } else publishAnswered(runtime.projectId, authorized.target.chatId);
        return;
      }
      case "chat/partial-form": {
        // Tab-local values live only in this connection's
        // ViewContext; the card must still be a pending root form.
        const runtime = ctx.authorizedRuntime(authorized.target.projectId);
        const chat = runtime.application()?.registry.get(authorized.target.chatId)?.chat;
        if (!chat) { ctx.log.warn("channel: chat/partial-form for an unknown chat"); return; }
        const { interactionId, values, childId } = authorized.payload;
        const card = chat.pendingInteractions().find(
          c => c.interactionId === interactionId && c.kind === "elicitation"
            && ownerInScope(c, childId) && c.mode === "form",
        );
        if (card === undefined) {
          ctx.log.warn(`channel: partial-form ignored — interaction ${interactionId} is not a pending form`);
          return;
        }
        // The value lives in THIS connection's context under
        // the full {chat, child, interaction} owner and is never projected to
        // another tab.
        ctx.state.viewContext.setPartialForm({
          kind: "present",
          chatId: authorized.target.chatId,
          ...(childId !== undefined ? { childId } : {}),
          interactionId,
          values,
        });
        return;
      }
      case "chat/auto-approve-toggle": {
        // The temporary override lives once on the owning
        // root chat aggregate — shared by its tabs, inherited by children —
        // and is never persisted or mirrored per tab.
        const chat = liveChat(ctx.deps.projects, authorized.target.projectId, authorized.target.chatId);
        if (!chat) { ctx.log.warn("channel: chat/auto-approve-toggle for an unknown chat"); return; }
        setChatAutoApprove(chat, authorized.payload.enabled);
        ctx.send({ t: "chat/auto-approve", chatId: authorized.target.chatId, enabled: authorized.payload.enabled });
        return;
      }
      case "chat/auth-sign-in":
      case "chat/auth-sign-out": {
        const { projectId, chatId } = authorized.target;
        const chat = liveChat(ctx.deps.projects, projectId, chatId);
        if (!chat) { ctx.log.warn(`channel: ${authorized.command} for an unknown chat`); return; }
        // The card reaches every tab through the flow subscription.
        if (authorized.command === "chat/auth-sign-in") { chat.requestSignIn(); return; }
        ctx.runSafely(authorized.command, signOutChat(chat, chatId).then((notice) => ctx.send(notice)));
        return;
      }
      case "chat/auth-pick": {
        // The flow re-checks ownership, state and the agent
        // method allowlist; a raced/losing pick is an inert logged no-op.
        runAuthAction(authorized.command, authorized.target, (auth, chatId) => {
          if (!auth.pick(chatId, authorized.intent.methodId)) {
            ctx.log.warn("channel: auth pick ignored — not a selectable agent method on this flow");
          }
        });
        return;
      }
      case "chat/auth-cancel": {
        // Aborts only the attempt; the flow, chat and transcript survive.
        runAuthAction(authorized.command, authorized.target, (auth, chatId) => {
          auth.cancel(chatId);
        });
        return;
      }
      case "chat/auth-retry": {
        // One explicit read-only establishment attempt; the
        // authority already refused anything without a retained establishment.
        runAuthAction(authorized.command, authorized.target, (auth, chatId) => {
          const outcome = auth.retry(chatId);
          if (outcome !== "retried") ctx.log.warn(`channel: chat/auth-retry refused (${outcome})`);
        });
        return;
      }
      case "chat/auth-dismiss":
      case "chat/auth-open": {
        // Presentation-only — the flow record and its retained facts
        // stay; every tab re-renders the same chat-local status.
        runAuthAction(authorized.command, authorized.target, (auth, chatId) => {
          if (authorized.command === "chat/auth-dismiss") auth.dismiss(chatId);
          else auth.open(chatId);
        });
        return;
      }
    }
  }
  return { handle };
}
