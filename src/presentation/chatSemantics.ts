import type { ConnectionIdentity } from "../domain/connectionIdentity.js";
import type { TurnIdentity, TurnState } from "../domain/turn.js";
import type { QueuedPromptProjection } from "../chat/promptQueue.js";
import type { AuthAccountView, BackgroundItemView, ChatHeaderView, QuotaView, UsageView } from "../wire/protocol.js";
import { ownerInScope, type AnsweredElicitation, type AnsweredPermission, type PendingInteraction } from "../wire/interactionTypes.js";
import type { UsageInfo } from "../timeline/types.js";
import type { SlashCommandView, SessionOptionsView } from "../domain/acpProjection.js";
import { backgroundFactOf } from "./backgroundText.js";
import { projectPendingInteractions, projectSettledPermissions, projectSettledElicitations } from "../wire/interactionPresenter.js";
import { hideSessionOptions, prefillSessionOptions } from "./sessionOptions.js";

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

export type TurnFacts = {
  turn: { phase: TurnState["phase"] };
  lifecycle: { phase: string };
  turnIdentity?: TurnIdentity;
  sendNowOffered?: boolean;
  sendNowDefault?: boolean;
  forkOffered?: boolean;
} & AccountFacts;

export type TurnProjectionOptions = {
  /** The chat's reported background work; carried only once it ever reported any. */
  background?: readonly BackgroundItemView[];
  hadBackground?: boolean;
  /** Live send-now reads used when the state carries no explicit fact. */
  sendNow?: { sendNowOffered(): boolean | undefined; sendNowDefault(): boolean | undefined };
};

export function projectTurn(
  chatId: string,
  state: TurnFacts,
  stateWord: string | null,
  options?: TurnProjectionOptions,
) {
  // The captured-cancel identity rides the turn facts —
  // the renderer captures it at action construction, never re-derives it.
  const identity = state.turnIdentity?.status === "active"
    ? { generation: state.turnIdentity.generation, turnToken: state.turnIdentity.turnToken }
    : null;
  const background = options === undefined ? undefined : backgroundFactOf(options.background);
  const backgroundFacts = background !== undefined && (background.backgroundText.length > 0 || options?.hadBackground === true)
    ? background
    : {};
  return {
    t: "turn" as const,
    chatId,
    phase: state.turn.phase,
    ready: state.lifecycle.phase === "ready",
    stateWord,
    ...backgroundFacts,
    identity,
    ...sendNowFactsOf(options?.sendNow, state),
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


/** The chat reads the presentation projections need — the chat aggregate satisfies it structurally. */
type ChatPresentationSource = {
  pendingInteractions(): PendingInteraction[];
  answeredPermissions(): AnsweredPermission[];
  answeredElicitations(): AnsweredElicitation[];
  autoApprove(): boolean;
  connectionIdentity(): ConnectionIdentity | undefined;
  sessionOptions(): SessionOptionsView | undefined;
  availableCommands(): SlashCommandView[] | undefined;
  latestUsage(): UsageInfo | undefined;
};

export function projectChatInteractions(chatId: string, chat: ChatPresentationSource | undefined, childId?: string) {
  const permissions = chat?.answeredPermissions();
  const elicitations = chat?.answeredElicitations();
  return {
    t: "interactions" as const,
    chatId,
    interactions: projectPendingInteractions(chat?.pendingInteractions(), childId === undefined ? {} : { childId }),
    settled: projectSettledPermissions(permissions?.filter((c) => ownerInScope(c, childId))),
    settledElicitations: projectSettledElicitations(elicitations?.filter((c) => ownerInScope(c, childId))),
    autoApprove: childId === undefined ? chat?.autoApprove() ?? false : false,
    // The owning connection generation of the pending root cards —
    // the standalone answer authority compares the echoed generation against
    // it (original-owner rule; root cards live on the current generation).
    generation: chat?.connectionIdentity()?.generation ?? 0,
  };
}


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


/** The complete session meta every presentation tail carries.
 * The same values ride `view show-chat`; this frame lets an in-place install
 * (no re-mount) receive them without a second presentation path. */
export type SessionMetaFacts = {
  bannerTitle: string;
  usage: UsageView | null;
  availableCommands: SlashCommandView[] | null;
  sessionOptions: SessionOptionsView | null;
  autoApprove: boolean;
  header: ChatHeaderView | null;
};

export function sessionMetaFactsOf(
  chat: ChatPresentationSource | undefined,
  displayTitle: string,
  header: ChatHeaderView | null,
  cachedOptions?: SessionOptionsView,
  cachedCommands?: SlashCommandView[],
  hiddenOptions?: readonly string[],
): SessionMetaFacts {
  return {
    usage: (chat?.latestUsage() as UsageView | undefined) ?? null,
    bannerTitle: displayTitle,
    header,
    autoApprove: chat?.autoApprove() ?? false,
    availableCommands: projectChatCommands(chat, cachedCommands),
    sessionOptions: projectChatOptions(chat, cachedOptions, hiddenOptions),
  };
}

export function sessionMetaFrame(chatId: string, facts: SessionMetaFacts) {
  return {
    t: "session-meta" as const,
    chatId,
    bannerTitle: facts.bannerTitle,
    usage: facts.usage,
    availableCommands: facts.availableCommands,
    sessionOptions: facts.sessionOptions,
    autoApprove: facts.autoApprove,
    header: facts.header,
  };
}

export type ProjectSessionMetaOptions = {
  chatId: string;
  chat: ChatPresentationSource | undefined;
  displayTitle: string;
  header: ChatHeaderView | null;
  cachedOptions?: SessionOptionsView;
  cachedCommands?: SlashCommandView[];
  hiddenOptions?: readonly string[];
};

export function projectSessionMeta(options: ProjectSessionMetaOptions) {
  const { chatId, chat, displayTitle, header, cachedOptions, cachedCommands, hiddenOptions } = options;
  return sessionMetaFrame(chatId, sessionMetaFactsOf(chat, displayTitle, header, cachedOptions, cachedCommands, hiddenOptions));
}
