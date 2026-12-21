// P-1: the shared PanelHostState projection. Pure: facts in, state out. One rule
// per field, no per-host options: every decided difference is pinned here.

import assert from "node:assert/strict";
import {
  actionableChildPending,
  projectPanelHostState,
  rowChildIdsByChat,
  type HostStateChat,
  type HostStateChildNode,
  type HostStateInput,
} from "../src/application/panelHostState.js";
import type { SessionBinding } from "../src/connection/sessionBinding.js";
import type { SubagentTreeView } from "../src/agentOverview/treeProjection.js";
import type { SessionOptionsView } from "../src/domain/acpProjection.js";
import type { TimelineItem, ToolItem } from "../src/timeline/types.js";
import type { AnsweredPermission, PendingInteraction } from "../src/wire/interactionTypes.js";

const rootCard: PendingInteraction = {
  kind: "permission",
  requestId: "r1",
  title: "",
  toolKind: "",
  rawInput: "",
  locations: [],
  options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
  interactionId: "root-card",
};
const ownedBy = (childId: string): NonNullable<PendingInteraction["child"]> => ({ childId, childSessionId: `${childId}-session`, idKind: "string" as const, label: childId, rootChatId: "a", rootSessionId: "root", generation: 1 });
const childCard: PendingInteraction = { ...rootCard, requestId: "r2", interactionId: "child-card", child: ownedBy("kid") };
const settledCard = (interactionId: string, childId?: string, locationCount = 1): AnsweredPermission => ({
  interactionId,
  title: "",
  locations: Array.from({ length: locationCount }, (_, index) => ({ path: `/w/${interactionId}-${index}`, line: index + 1 })),
  options: [],
  chosenOptionId: "allow",
  autoPicked: false,
  outcome: "answered",
  ...(childId !== undefined ? { child: ownedBy(childId) } : {}),
});

function toolItem(toolCallId: string): ToolItem {
  return { type: "tool", id: `row-${toolCallId}`, toolCallId, title: "", kind: "other", status: "done", content: "", html: "", locations: [{ path: `/w/${toolCallId}`, line: 1 }] };
}

function node(childId: string, state: { historical: boolean; requestOnly?: boolean; items?: TimelineItem[] }): HostStateChildNode {
  return {
    childId,
    snapshot: () => ({ items: state.items ?? [], historical: state.historical }),
    requestOnly: () => (state.requestOnly === true ? { generation: 1, rootSessionId: "s", ancestorChain: [], requestIds: [] } : undefined),
  };
}

function chat(parts: Partial<{ cards: PendingInteraction[]; answered: AnsweredPermission[]; rootItems: TimelineItem[]; nodes: HostStateChildNode[]; options: SessionOptionsView }> = {}): HostStateChat {
  return {
    pendingInteractions: () => parts.cards ?? [],
    answeredPermissions: () => parts.answered ?? [],
    childNodes: () => parts.nodes ?? [],
    snapshot: () => ({ items: parts.rootItems ?? [] }),
    sessionOptions: () => parts.options,
  };
}

const binding: SessionBinding = { state: "failed-open", reason: "error", intent: { kind: "reconnect-restore" } };

type InputOverrides = Partial<HostStateInput> & { chats?: Record<string, HostStateChat>; phases?: Record<string, string>; flows?: Record<string, { state: "waiting-pick"; methodIds: string[] }> };

/** A connection with one chat "a" in the given view; every optional fact absent. */
function input(view: HostStateInput["view"], overrides: InputOverrides = {}): HostStateInput {
  const { chats = { a: chat() }, phases = { a: "ready" }, flows = {}, ...rest } = overrides;
  return {
    view,
    viewChatId: view === "show-chat" || view === "show-child" ? "a" : "",
    selectedChatId: "a",
    displayedChildId: undefined,
    openChatIds: Object.keys(chats),
    chatOf: id => chats[id],
    stateOf: id => (phases[id] === undefined ? undefined : { lifecycle: { phase: phases[id] }, binding: id === "a" ? binding : undefined }),
    cachedOptionsOf: () => undefined,
    hiddenOptionsOf: () => undefined,
    describeAuth: id => flows[id],
    childIdsByChat: () => ({ a: ["kid"] }),
    pendingCloseChatId: undefined,
    isLoading: () => false,
    restartOffered: () => false,
    pendingRestartChatId: undefined,
    armedNewSessionChatId: undefined,
    ...rest,
  };
}

const project = (view: HostStateInput["view"], overrides: InputOverrides = {}) => projectPanelHostState(input(view, overrides));

describe("projectPanelHostState (P-1)", () => {
  describe("live: the view alone", () => {
    it("live exactly while the view is show-chat, whatever the phase or the chat's state", () => {
      for (const phase of ["initial", "connecting", "ready", "auth-required", "authenticating", "crashed", "error", "closed"]) {
        assert.equal(project("show-chat", { phases: { a: phase } }).live, true, phase);
      }
      assert.equal(project("show-chat", { phases: {} }).live, true);
      assert.equal(project("show-child").live, false);
      assert.equal(project("welcome").live, false);
      assert.equal(project("welcome", { phases: { a: "ready" } }).live, false);
    });
  });

  describe("lifecycle: the selected chat in every view", () => {
    it("the selected chat's phase counts in every view", () => {
      const crashed = { phases: { a: "crashed" } };
      assert.equal(project("welcome", crashed).crashed, true);
      assert.equal(project("show-child", crashed).crashed, true);
      assert.equal(project("show-chat", { phases: { a: "error" } }).crashed, true);
    });

    it("a chat without state is not crashed", () => {
      assert.equal(project("show-child", { phases: {} }).crashed, false);
    });
  });

  describe("authFlow: show-chat only", () => {
    const flows = { a: { state: "waiting-pick" as const, methodIds: ["m1"] } };

    it("described for the shown chat, pinned to that chat", () => {
      assert.deepEqual(project("show-chat", { flows }).authFlow, { chatId: "a", state: "waiting-pick", methodIds: ["m1"] });
    });

    it("not described in the child view, the welcome view, or for the empty chat id", () => {
      assert.equal(project("show-child", { flows }).authFlow, undefined);
      assert.equal(project("welcome", { flows }).authFlow, undefined);
      const asked: string[] = [];
      projectPanelHostState(input("show-chat", { viewChatId: "", describeAuth: id => { asked.push(id); return undefined; } }));
      projectPanelHostState(input("welcome", { describeAuth: id => { asked.push(id); return undefined; } }));
      assert.deepEqual(asked, []);
    });
  });

  describe("child cards: actionable only", () => {
    const child = (nodeState: { historical: boolean; requestOnly?: boolean } | undefined) => ({
      chats: { a: chat({ cards: [rootCard, childCard], nodes: nodeState === undefined ? [] : [node("kid", nodeState)] }) },
      displayedChildId: "kid",
    });
    const ids = (state: ReturnType<typeof project>) => state.pendingInteractions.map(entry => entry.interactionId);

    it("a current child's card is gated, and never the root's", () => {
      assert.deepEqual(ids(project("show-child", child({ historical: false }))), ["child-card"]);
    });

    it("a historical child's card is dropped unless the child is request-only", () => {
      assert.deepEqual(ids(project("show-child", child({ historical: true }))), []);
      assert.deepEqual(ids(project("show-child", child({ historical: true, requestOnly: true }))), ["child-card"]);
    });

    it("a card whose child node is gone is dropped", () => {
      assert.deepEqual(ids(project("show-child", child(undefined))), []);
    });

    it("the root view gates the root's cards only, the child view never gates them", () => {
      const rootAndChild = { chats: { a: chat({ cards: [rootCard, childCard] }) }, displayedChildId: "kid" };
      assert.deepEqual(ids(project("show-chat", rootAndChild)), ["root-card"]);
      assert.deepEqual(ids(project("welcome", rootAndChild)), []);
    });

    it("a child view with no displayed child gates nothing", () => {
      const state = project("show-child", { chats: { a: chat({ cards: [rootCard, childCard] }) } });
      assert.deepEqual(state.pendingInteractions, []);
      assert.deepEqual(state.toolItems, []);
    });
  });

  describe("new-session confirmation: focused chat view only", () => {
    it("only while show-chat shows the armed chat", () => {
      assert.equal(project("show-chat", { armedNewSessionChatId: "a" }).pendingNewSessionChatId, "a");
      assert.equal(project("show-chat", { armedNewSessionChatId: "other" }).pendingNewSessionChatId, undefined);
      assert.equal(project("welcome", { armedNewSessionChatId: "a" }).pendingNewSessionChatId, undefined);
      assert.equal(project("show-child", { armedNewSessionChatId: "a" }).pendingNewSessionChatId, undefined);
      assert.equal(project("show-chat", {}).pendingNewSessionChatId, undefined);
    });
  });

  describe("settled permission gates: displayed scope only, separate from pending", () => {
    const answered = [settledCard("settled-root", undefined, 2), settledCard("settled-kid", "kid", 1)];
    const ids = (view: HostStateInput["view"], overrides: InputOverrides = {}) =>
      (project(view, { chats: { a: chat({ answered }) }, ...overrides }).settledPermissions ?? []).map(gate => gate.interactionId);

    it("the root view gates root-owned settled cards only", () => {
      assert.deepEqual(ids("show-chat"), ["settled-root"]);
    });

    it("the child view gates the displayed child's settled cards only", () => {
      assert.deepEqual(ids("show-child", { displayedChildId: "kid" }), ["settled-kid"]);
      assert.deepEqual(ids("show-child", { displayedChildId: "other" }), []);
      assert.deepEqual(ids("show-child"), [], "no displayed child gates nothing");
    });

    it("other views gate no settled cards", () => {
      assert.deepEqual(ids("welcome"), []);
      assert.deepEqual(ids("consent"), []);
    });

    it("projects bounded gates: interactionId, owner childId and location count only", () => {
      const gates = project("show-chat", { chats: { a: chat({ answered }) } }).settledPermissions;
      assert.deepEqual(gates, [{ interactionId: "settled-root", locationCount: 2 }]);
      assert.equal("options" in gates![0]!, false, "settled gates carry no options/authority");
      assert.deepEqual(project("show-child", { chats: { a: chat({ answered }) }, displayedChildId: "kid" }).settledPermissions, [
        { interactionId: "settled-kid", childId: "kid", locationCount: 1 },
      ]);
    });

    it("never folds settled cards into the pending gates", () => {
      const state = project("show-chat", { chats: { a: chat({ cards: [rootCard], answered: [settledCard("settled-root")] }) } });
      assert.deepEqual(state.pendingInteractions.map(card => card.interactionId), ["root-card"]);
      assert.deepEqual(state.settledPermissions?.map(card => card.interactionId), ["settled-root"]);
    });

    it("a chat without an answeredPermissions reader gates no settled cards", () => {
      const bare: HostStateChat = { ...chat({ answered }), answeredPermissions: undefined };
      assert.deepEqual(project("show-chat", { chats: { a: bare } }).settledPermissions, []);
    });
  });

  describe("announced child ids: rows only", () => {
    it("the host's announced rows pass through", () => {
      assert.deepEqual(project("show-chat").childIdsByChat, { a: ["kid"] });
    });

    it("rowChildIdsByChat lists the announced rows per chat and never the group rows", () => {
      const tree: SubagentTreeView = {
        rootChatId: "a",
        groups: [{
          parentSessionId: "root",
          rows: [{ childId: "c1", sessionId: "s1", title: "One", errorTag: false, workStateTag: "", depth: 1, ancestorTitles: [], unread: false, needsInput: false, cancelPermitted: false }],
          idleRows: [{ childId: "c2", sessionId: "s2", title: "Two", errorTag: false, workStateTag: "", depth: 1, ancestorTitles: [], unread: false, needsInput: false, cancelPermitted: false }],
          idleGroup: { childIds: ["c2"], count: 1 },
        }],
      };
      const rows = rowChildIdsByChat([
        { chatId: "a", chat: { subagentTree: () => tree } },
        { chatId: "b", chat: { subagentTree: () => undefined as never } },
      ]);
      assert.deepEqual(rows, { a: ["c1", "c2"], b: [] });
    });
  });

  describe("scope-independent fields", () => {
    it("forwards the membership, the confirmations and the host-only parts untouched", () => {
      const form = { values: { name: "x", displayName: "X", command: "x", args: [] } };
      const state = projectPanelHostState(
        input("welcome", { pendingCloseChatId: "a", pendingForm: form, pendingRemoveAgent: "gone", launcher: { cwdDir: "/w", returnChatId: "a" } }),
            );
      assert.deepEqual(state.openChatIds, ["a"]);
      assert.equal(state.pendingCloseChatId, "a");
      assert.equal(state.pendingForm, form);
      assert.equal(state.pendingRemoveAgent, "gone");
      assert.deepEqual(state.launcher, { cwdDir: "/w", returnChatId: "a" });
    });

    it("a host without management forms or a launcher leaves those parts undefined", () => {
      const state = project("welcome");
      assert.equal(state.pendingForm, undefined);
      assert.equal(state.pendingRemoveAgent, undefined);
      assert.equal(state.launcher, undefined);
    });

    it("show-chat: load overlay, recovery gate, restart offer and restart confirmation are pinned to the shown chat", () => {
      const state = project("show-chat", {
        isLoading: id => id === "a",
        restartOffered: id => id === "a",
        pendingRestartChatId: "a",
      });
      assert.equal(state.loadInProgressChatId, "a");
      assert.deepEqual(state.recovery, { chatId: "a", retryable: true, offersNewSession: true });
      assert.equal(state.restartOfferedChatId, "a");
      assert.equal(state.pendingRestartChatId, "a");
    });

    it("other views carry none of the root-level confirmations", () => {
      for (const view of ["welcome", "consent", "show-child"] as const) {
        const state = project(view, { isLoading: () => true, restartOffered: () => true, pendingRestartChatId: "a", armedNewSessionChatId: undefined });
        assert.equal(state.loadInProgressChatId, undefined, view);
        assert.equal(state.recovery, undefined, view);
        assert.equal(state.restartOfferedChatId, undefined, view);
        assert.equal(state.pendingRestartChatId, undefined, view);
      }
    });

    it("a restart confirmation armed for another chat is not pinned to the shown one", () => {
      assert.equal(project("show-chat", { pendingRestartChatId: "other" }).pendingRestartChatId, undefined);
    });

    it("tool items follow the displayed scope: the root's in show-chat, the displayed child's in show-child", () => {
      const chats = { a: chat({ rootItems: [toolItem("root-call")], nodes: [node("kid", { historical: false, items: [toolItem("kid-call")] })] }) };
      const calls = (view: HostStateInput["view"]) => (project(view, { chats, displayedChildId: "kid" }).toolItems ?? []).map(item => item.toolCallId);
      assert.deepEqual(calls("show-chat"), ["root-call"]);
      assert.deepEqual(calls("show-child"), ["kid-call"]);
      assert.deepEqual(calls("welcome"), []);
    });

    it("session options: only in show-chat, from the chat, else the cached ones, else null", () => {
      const own: SessionOptionsView = { source: "modes", currentId: "ask", available: [{ id: "ask", name: "Ask" }] };
      const cached: SessionOptionsView = { source: "modes", currentId: "code", available: [{ id: "code", name: "Code" }] };
      assert.deepEqual(project("show-chat", { chats: { a: chat({ options: own }) }, cachedOptionsOf: () => cached }).sessionOptions, own);
      assert.deepEqual(project("show-chat", { cachedOptionsOf: () => cached }).sessionOptions, cached);
      assert.equal(project("show-chat").sessionOptions, null);
      assert.equal(project("show-child", { chats: { a: chat({ options: own }) } }).sessionOptions, null);
      assert.equal(project("show-chat", { chats: {}, cachedOptionsOf: () => cached }).sessionOptions, null);
    });

    it("the chat id is the one the host says the view addresses", () => {
      assert.equal(project("consent", { viewChatId: "pending" }).chatId, "pending");
      assert.equal(project("welcome").chatId, "");
    });
  });

  describe("actionableChildPending", () => {
    it("keeps only the named child's cards of a current node or a request-only pin", () => {
      const other: PendingInteraction = { ...rootCard, requestId: "r3", interactionId: "other-card", child: ownedBy("other") };
      const withNodes = (nodes: HostStateChildNode[]) => chat({ cards: [rootCard, childCard, other], nodes });
      const ids = (cards: PendingInteraction[]) => cards.map(card => card.interactionId);
      assert.deepEqual(ids(actionableChildPending(withNodes([node("kid", { historical: false }), node("other", { historical: false })]), "kid")), ["child-card"]);
      assert.deepEqual(ids(actionableChildPending(withNodes([node("kid", { historical: true })]), "kid")), []);
      assert.deepEqual(ids(actionableChildPending(withNodes([node("kid", { historical: true, requestOnly: true })]), "kid")), ["child-card"]);
      assert.deepEqual(ids(actionableChildPending(withNodes([]), "kid")), []);
    });
  });
});
