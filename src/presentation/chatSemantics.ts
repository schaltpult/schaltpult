export type ReplaySteps = {
  auth(): void;
  interactions(): void;
  queue(): void;
  attachments(): void;
  attention(): void;
  recovery(): void;
  restart(): void;
  health(): void;
};

export function replayChatSemantics(steps: ReplaySteps): void {
  steps.auth();
  steps.interactions();
  steps.queue();
  steps.attachments();
  steps.attention();
  steps.recovery();
  steps.restart();
  steps.health();
}

export function projectSnapshot<T>(
  chatId: string,
  snapshot: { rev: number; items: T },
  firstUnseenItemId: string | null,
  childId?: string,
  viewport?: { anchorItemId?: string; pinned?: boolean },
) {
  return {
    t: "snapshot" as const,
    chatId,
    ...(childId === undefined ? {} : { childId }),
    rev: snapshot.rev,
    items: snapshot.items,
    firstUnseenItemId,
    ...(viewport?.anchorItemId === undefined ? {} : { anchorItemId: viewport.anchorItemId }),
    ...(viewport?.pinned === undefined ? {} : { pinned: viewport.pinned }),
  };
}

export type SendNowFacts = { sendNowOffered: boolean; sendNowDefault: boolean };

/** The one Send now fact projection: absent/false reads false; an explicit
 * host state fact outranks the live chat read. */
export function sendNowFactsOf(
  chat: { sendNowOffered(): boolean | undefined; sendNowDefault(): boolean | undefined } | undefined,
  state?: { sendNowOffered?: boolean; sendNowDefault?: boolean },
): SendNowFacts {
  return {
    sendNowOffered: (state?.sendNowOffered ?? chat?.sendNowOffered()) === true,
    sendNowDefault: (state?.sendNowDefault ?? chat?.sendNowDefault()) === true,
  };
}

/** The fork offer as frames carry it: absent while the agent never supported it. */
export function forkFactOf(state: { forkOffered?: boolean } | undefined): { forkOffered?: boolean } {
  return state?.forkOffered === undefined ? {} : { forkOffered: state.forkOffered };
}

type AccountFacts = { account?: AuthAccountView | null; quota?: QuotaView | null };

/** The agent's account and its usage limits as frames carry them: absent while nothing was ever reported. */
export function accountFactsOf(state: AccountFacts | undefined): AccountFacts {
  return {
    ...(state?.account === undefined ? {} : { account: state.account }),
    ...(state?.quota === undefined ? {} : { quota: state.quota }),
  };
}

export function projectTurn(chatId: string, state: { turn: { phase: TurnState["phase"] }; lifecycle: { phase: string }; turnIdentity?: TurnIdentity; sendNowOffered?: boolean; sendNowDefault?: boolean; forkOffered?: boolean } & AccountFacts, stateWord: string | null) {
  // The captured-cancel identity rides the turn facts —
  // the renderer captures it at action construction, never re-derives it.
  const identity = state.turnIdentity?.status === "active"
    ? { generation: state.turnIdentity.generation, turnToken: state.turnIdentity.turnToken }
    : null;
  return {
    t: "turn" as const,
    chatId,
    phase: state.turn.phase,
    ready: state.lifecycle.phase === "ready",
    stateWord,
    identity,
    ...sendNowFactsOf(undefined, state),
    ...forkFactOf(state),
    ...accountFactsOf(state),
  };
}

export function projectQueuedPrompts(
  chatId: string,
  queue: QueuedPromptProjection,
  facts: SendNowFacts,
  live?: true,
) {
  return {
    t: "queued-prompts" as const,
    chatId,
    count: queue.count,
    items: queue.items,
    ...(queue.lastDelta !== undefined ? { lastDelta: queue.lastDelta } : {}),
    ...(queue.paused === true ? { paused: true as const } : {}),
    ...(queue.limit !== undefined ? { limit: queue.limit } : {}),
    ...(queue.autoContinue !== undefined ? { autoContinue: queue.autoContinue } : {}),
    sendNowOffered: facts.sendNowOffered,
    sendNowDefault: facts.sendNowDefault,
    ...(live === true ? { live: true as const } : {}),
  };
}

import type { ConnectionIdentity } from "../domain/connectionIdentity.js";
import type { TurnIdentity, TurnState } from "../domain/turn.js";
import type { QueuedPromptProjection } from "../chat/promptQueue.js";
import type { AnsweredElicitation, AnsweredPermission, PendingInteraction } from "../wire/interactionTypes.js";
import type { UsageInfo } from "../timeline/types.js";

/** The chat reads the presentation projections need — the chat aggregate satisfies it structurally. */
export type ChatPresentationSource = {
  pendingInteractions(): PendingInteraction[];
  answeredPermissions(): AnsweredPermission[];
  answeredElicitations(): AnsweredElicitation[];
  autoApprove(): boolean;
  connectionIdentity(): ConnectionIdentity | undefined;
  sessionOptions(): SessionOptionsView | undefined;
  availableCommands(): SlashCommandView[] | undefined;
  latestUsage(): UsageInfo | undefined;
};
import { projectPendingInteractions, projectSettledPermissions, projectSettledElicitations } from "../wire/interactionPresenter.js";

export function projectChatInteractions(chatId: string, chat: ChatPresentationSource | undefined, childId?: string) {
  const permissions = chat?.answeredPermissions();
  const elicitations = chat?.answeredElicitations();
  return {
    t: "interactions" as const,
    chatId,
    interactions: projectPendingInteractions(chat?.pendingInteractions(), childId === undefined ? {} : { childId }),
    settled: projectSettledPermissions(childId === undefined ? permissions : permissions?.filter((c) => c.child?.childId === childId)),
    settledElicitations: projectSettledElicitations(childId === undefined ? elicitations : elicitations?.filter((c) => c.child?.childId === childId)),
    autoApprove: childId === undefined ? chat?.autoApprove() ?? false : false,
    // The owning connection generation of the pending root cards —
    // the standalone answer authority compares the echoed generation against
    // it (original-owner rule; root cards live on the current generation).
    generation: chat?.connectionIdentity()?.generation ?? 0,
  };
}

import { hideSessionOptions, prefillSessionOptions } from "./sessionOptions.js";
import type { SlashCommandView, SessionOptionsView } from "../domain/acpProjection.js";

export function projectChatOptions(
  chat: Pick<ChatPresentationSource, "sessionOptions"> | undefined,
  cached: SessionOptionsView | undefined,
  hidden?: readonly string[],
): SessionOptionsView | null {
  const view = chat?.sessionOptions() ?? prefillSessionOptions(null, cached);
  return view === null ? null : hideSessionOptions(view, hidden);
}

export function projectChatCommands(chat: ChatPresentationSource | undefined, cached: SlashCommandView[] | undefined): SlashCommandView[] | null {
  return chat?.availableCommands() ?? cached ?? null;
}

import type { AuthAccountView, ChatHeaderView, QuotaView, UsageView } from "../wire/protocol.js";

/** The complete session meta every presentation tail carries.
 * The same values ride `view show-chat`; this frame lets an in-place install
 * (no re-mount) receive them without a second presentation path. */
export function projectSessionMeta(
  chatId: string,
  chat: ChatPresentationSource | undefined,
  displayTitle: string,
  header: ChatHeaderView | null,
  cachedOptions?: SessionOptionsView,
  cachedCommands?: SlashCommandView[],
  hiddenOptions?: readonly string[],
) {
  return {
    t: "session-meta" as const,
    chatId,
    bannerTitle: displayTitle,
    usage: (chat?.latestUsage() as UsageView | undefined) ?? null,
    availableCommands: projectChatCommands(chat, cachedCommands),
    sessionOptions: projectChatOptions(chat, cachedOptions, hiddenOptions),
    autoApprove: chat?.autoApprove() ?? false,
    header,
  };
}
