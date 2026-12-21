// The one projection of the PanelHostState both hosts hand to the shared
// validator. Every gate in `validatePanelIntent` / `validateCommandAuthority`
// reads this object, so the two hosts must not build it separately. A host
// gathers facts into a HostStateInput; the rules live here once (see
// docs/CHAT-COMMANDS-DRIFT.md for the decisions that unified them).
//
// Pure: no vscode, no server/ modules, no node built-ins. The readers in the
// input are synchronous and side-effect free.

import type { ChatAggregate } from "../chat/chatTypes.js";
import type { ChildNode, ChildSnapshot } from "../subagents/childNode.js";
import type { SessionBinding } from "../connection/sessionBinding.js";
import type { SessionOptionsView } from "../domain/acpProjection.js";
import { flattenSubagentRows } from "../agentOverview/treeProjection.js";
import { recoveryGate } from "../host/recoveryProjection.js";
import { projectChatOptions } from "../presentation/chatSemantics.js";
import type { TimelineItem, ToolItem } from "../timeline/types.js";
import { projectInteractionGates, projectSettledPermissionGates, projectToolItemGates } from "../wire/interactionPresenter.js";
import type { PanelHostState, PanelViewName } from "../wire/intentValidator.js";
import type { AnsweredPermission, PendingInteraction } from "../wire/interactionTypes.js";

/** The parts of a child node the projection reads. */
export type HostStateChildNode = Pick<ChildNode, "childId" | "requestOnly"> & {
  snapshot(): Pick<ChildSnapshot, "items" | "historical">;
};

/** The parts of a chat aggregate the projection reads. */
export type HostStateChat = {
  pendingInteractions(): readonly PendingInteraction[];
  answeredPermissions?(): readonly AnsweredPermission[] | undefined;
  childNodes(): readonly HostStateChildNode[];
  snapshot(): { items: readonly TimelineItem[] };
  sessionOptions(): SessionOptionsView | undefined;
};

/** The lifecycle facts of one chat the projection reads. */
export type HostStateChatState = {
  lifecycle: { phase: string };
  binding: SessionBinding | undefined;
};

/** The auth flow the host describes for one chat. */
export type HostStateAuthFlow = {
  state: NonNullable<PanelHostState["authFlow"]>["state"];
  methodIds: readonly string[];
};

/** Facts both hosts have. Readers are called at most once per projection and never mutate. */
export type HostStateInput = {
  view: PanelViewName;
  /** The chat the visible view addresses: the consent chat, the shown chat, the root of a shown child; "" elsewhere. */
  viewChatId: string;
  /** The host's selected chat id regardless of view ("" when none); the lifecycle facts follow it. */
  selectedChatId: string;
  /** The child shown in the child view, if any. */
  displayedChildId: string | undefined;
  /** Chat ids open in the registry. */
  openChatIds: readonly string[];
  chatOf(chatId: string): HostStateChat | undefined;
  /** Lifecycle phase and binding of a chat; undefined when the host has no state for it. */
  stateOf(chatId: string): HostStateChatState | undefined;
  /** The host's cached options for the chat's agent (used until the chat captured its own). */
  cachedOptionsOf(chatId: string): SessionOptionsView | undefined;
  /** The chat agent's configured hidden session-option ids (display-only filter). */
  hiddenOptionsOf(chatId: string): readonly string[] | undefined;
  describeAuth(chatId: string): HostStateAuthFlow | undefined;
  /** Announced child ids per open root: real rows only, never the synthesized `ig:` group ids (`rowChildIdsByChat`). */
  childIdsByChat(): Record<string, readonly string[]>;
  pendingCloseChatId: string | undefined;
  /** The chat whose load overlay is up. */
  isLoading(chatId: string): boolean;
  restartOffered(chatId: string): boolean;
  /** The chat with an armed restart confirmation. */
  pendingRestartChatId: string | undefined;
  /** The chat with an armed new-session confirmation. */
  armedNewSessionChatId: string | undefined;
  /** Host-only (management forms): absent on a host that has none. */
  pendingForm?: PanelHostState["pendingForm"];
  pendingRemoveAgent?: string | undefined;
  /** Host-only: the unified launcher open on the welcome view. */
  launcher?: PanelHostState["launcher"];
};

/** A child card is actionable only while its node is current, or while a
 * request-only pin keeps it answerable. Historical cards never reach the
 * answer gates or the posted actionable set. */
export function actionableChildPending(chat: Pick<HostStateChat, "pendingInteractions" | "childNodes">, childId: string): PendingInteraction[] {
  const nodes = new Map(chat.childNodes().map(node => [node.childId, node] as const));
  return chat.pendingInteractions().filter(card => {
    if (card.child?.childId !== childId) return false;
    const node = nodes.get(childId);
    if (node === undefined) return false;
    return !node.snapshot().historical || node.requestOnly() !== undefined;
  });
}

/** Announced real child ids per chat: `flattenSubagentRows`, never the synthesized idle-group rows. */
export function rowChildIdsByChat(chats: Iterable<{ chatId: string; chat: Pick<ChatAggregate, "subagentTree"> }>): Record<string, readonly string[]> {
  return Object.fromEntries([...chats].map(({ chatId, chat }) => {
    const tree = chat.subagentTree();
    return [chatId, tree === undefined ? [] : flattenSubagentRows(tree).map(row => row.childId)];
  }));
}

function toolItemsOf(items: readonly TimelineItem[]): ToolItem[] {
  return items.filter((item): item is ToolItem => item.type === "tool");
}

export function projectPanelHostState(input: HostStateInput): PanelHostState {
  const { view, viewChatId } = input;
  const inChatView = view === "show-chat";

  // `crashed` reads the selected chat's phase in every view; `live` is the view alone, whatever the phase.
  const phase = input.stateOf(input.selectedChatId)?.lifecycle.phase;
  const crashed = phase === "crashed" || phase === "error";

  // The sign-in flow is described only in show-chat, never for an empty chat id.
  const authFlow = inChatView && viewChatId !== ""
    ? input.describeAuth(viewChatId)
    : undefined;

  // The displayed scope: the child view gates the displayed child's cards and
  // its own snapshot items; the root view gates the root's; no other view gates any.
  const owner = view === "show-child" || inChatView ? input.chatOf(viewChatId) : undefined;
  let cards: readonly PendingInteraction[] = [];
  let settled: readonly AnsweredPermission[] = [];
  let items: readonly ToolItem[] = [];
  if (owner !== undefined && view === "show-child") {
    const childId = input.displayedChildId;
    if (childId !== undefined) {
      cards = actionableChildPending(owner, childId);
      settled = (owner.answeredPermissions?.() ?? []).filter(card => card.child?.childId === childId);
      items = toolItemsOf(owner.childNodes().find(node => node.childId === childId)?.snapshot().items ?? []);
    }
  } else if (owner !== undefined) {
    cards = owner.pendingInteractions().filter(card => card.child === undefined);
    settled = (owner.answeredPermissions?.() ?? []).filter(card => card.child === undefined);
    items = toolItemsOf(owner.snapshot().items);
  }

  // The armed new-session confirmation is visible only while show-chat shows the armed chat.
  const newSession = inChatView && input.armedNewSessionChatId === viewChatId ? viewChatId : undefined;

  return {
    view,
    chatId: viewChatId,
    live: inChatView,
    crashed,
    openChatIds: input.openChatIds,
    pendingCloseChatId: input.pendingCloseChatId,
    pendingForm: input.pendingForm,
    pendingRemoveAgent: input.pendingRemoveAgent,
    authFlow: authFlow === undefined ? undefined : { chatId: viewChatId, state: authFlow.state, methodIds: authFlow.methodIds },
    pendingInteractions: projectInteractionGates(cards),
    settledPermissions: projectSettledPermissionGates(settled),
    toolItems: projectToolItemGates(items),
    sessionOptions: inChatView && owner !== undefined
      ? projectChatOptions(owner, input.cachedOptionsOf(viewChatId), input.hiddenOptionsOf(viewChatId))
      : null,
    launcher: input.launcher,
    loadInProgressChatId: inChatView && input.isLoading(viewChatId) ? viewChatId : undefined,
    recovery: inChatView ? recoveryGate(input.stateOf(viewChatId)?.binding, viewChatId) : undefined,
    pendingNewSessionChatId: newSession,
    restartOfferedChatId: inChatView && input.restartOffered(viewChatId) ? viewChatId : undefined,
    pendingRestartChatId: inChatView && input.pendingRestartChatId === viewChatId ? viewChatId : undefined,
    childIdsByChat: input.childIdsByChat(),
  };
}
