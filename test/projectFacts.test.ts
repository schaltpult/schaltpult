import { strict as assert } from "node:assert";
import { createProjectFacts } from "../src/application/projectFacts.js";
import type { ChatService } from "../src/application/chatService.js";
import type { ChatRegistry, ChatRegistryEntry } from "../src/chat/chatRegistry.js";
import type { SubagentTreeRow, SubagentTreeView } from "../src/agentOverview/treeProjection.js";
import type { PendingInteraction } from "../src/wire/interactionTypes.js";
import { fakeChat } from "./support/fakeChat.js";
import { elicitationCard } from "./support/interactionCards.js";

const treeRow = (childId: string): SubagentTreeRow => ({
  childId,
  sessionId: childId,
  title: childId,
  errorTag: false,
  workStateTag: "",
  depth: 1,
  ancestorTitles: [],
  unread: false,
  needsInput: false,
  cancelPermitted: false,
});

describe("project facts", () => {
  it("records a queue change once without subscribers and keeps subscriptions independent", () => {
    let attachment: Parameters<ChatService["attach"]>[0] | undefined;
    let detachCount = 0;
    const facts = createProjectFacts({ attach(value) { attachment = value; return () => { detachCount++; }; } });
    assert.ok(attachment);
    const view = attachment.makeView("one", "agent", "/work");
    view.onInteractionsChange();
    assert.equal(facts.chat("one")?.revision, 1);
    let first = 0;
    let second = 0;
    const unsubscribe = facts.subscribe(() => { first++; });
    facts.subscribe(() => { second++; });
    view.onInteractionsChange();
    unsubscribe();
    view.onInteractionsChange();
    assert.equal(first, 1);
    assert.equal(second, 2);
    assert.equal(facts.chat("one")?.revision, 3);
    facts.dispose();
    assert.equal(detachCount, 1);
  });
});

describe("project facts forwarding", () => {
  it("preserves typed seam payloads and timeline revisions without subscribers", () => {
    let attachment!: Parameters<ChatService["attach"]>[0];
    const facts = createProjectFacts({ attach(value) { attachment = value; return () => {}; } });
    const view = attachment.makeView("one", "agent", "/work");
    const env = { chatId: "one", rev: 42, op: { kind: "remove", id: "item" } } as Parameters<typeof view.emit>[0];
    view.emit(env);
    assert.equal(facts.chat("one")?.timelineRevision, 42);
    const events: import("../src/application/projectFacts.js").ProjectFactEvent[] = [];
    facts.subscribe((event) => events.push(event));
    view.onOptionError?.("model", "unavailable");
    assert.deepEqual(events[0], { type: "aggregate", chatId: "one", seam: "onOptionError", args: ["model", "unavailable"] });
    facts.dispose();
    view.emit(env);
    assert.equal(facts.chat("one")?.revision, 2);
  });
});

describe("project membership and projections", () => {
  it("tracks membership, ordinal, title, requests and child revisions without a subscriber", () => {
    let attachment!: Parameters<ChatService["attach"]>[0];
    let listener!: Parameters<ChatRegistry["onChatsChange"]>[0];
    let title = "first";
    let requests: PendingInteraction[] = [];
    const entries: ChatRegistryEntry[] = [];
    const registry: Pick<ChatRegistry, "all" | "get" | "onChatsChange"> = {
      all: () => [...entries],
      get: (id: string) => entries.find((entry) => entry.chatId === id),
      onChatsChange: (cb: typeof listener) => { listener = cb; return () => {}; },
    };
    const facts = createProjectFacts({ attach(value) { attachment = value; return () => {}; } }, registry);
    const view = attachment.makeView("one", "agent", "/work");
    entries.push({ chatId: "one", agentName: "agent", cwd: "/work", chat: fakeChat({
      sessionTitle: () => title, pendingInteractions: () => requests, subagentTree: () => ({ rootChatId: "one", groups: [] }),
    }) });
    listener({ entries, focusedId: undefined });
    assert.equal(facts.all()[0].ordinal, 1);
    title = "updated";
    requests = [elicitationCard({ interactionId: "r", requestId: "r" })];
    view.onSessionInfo({ title });
    view.onInteractionsChange();
    view.onChildOp?.({ rootChatId: "one", childId: "child", rev: 17, op: { kind: "remove", id: "x" } });
    assert.equal(facts.chat("one")?.sessionTitle, "updated");
    assert.equal(facts.chat("one")?.pendingInteractions?.[0].interactionId, "r");
    assert.equal(facts.chat("one")?.childRevisions.child, 17);
    entries.length = 0;
    listener({ entries, focusedId: undefined });
    assert.equal(facts.chat("one"), undefined);
    assert.deepEqual(facts.all(), []);
    facts.dispose();
  });
});

describe("project facts synchronization", () => {
  it("returns a snapshot at the revision emitted by a synchronous flush", () => {
    let attachment!: Parameters<ChatService["attach"]>[0];
    let view!: ReturnType<typeof attachment.makeView>;
    const entry: ChatRegistryEntry = { chatId: "root", agentName: "agent", cwd: "/work", chat: fakeChat({
      sessionTitle: () => undefined, pendingInteractions: () => [], subagentTree: () => ({ rootChatId: "root", groups: [] }),
      snapshot: () => {
        view.emit({ chatId: "root", rev: 7, op: { kind: "remove", id: "item" } } as Parameters<typeof view.emit>[0]);
        return { rev: 7, items: [] };
      },
    }) };
    const facts = createProjectFacts({ attach(value) { attachment = value; return () => {}; } }, {
      all: () => [entry], get: (id) => id === "root" ? entry : undefined, onChatsChange: () => () => {},
    });
    view = attachment.makeView("root", "agent", "/work");
    assert.equal(facts.snapshot("root")?.rev, 7);
    assert.equal(facts.chat("root")?.timelineRevision, 7);
    facts.dispose();
  });

  it("publishes membership after projections are installed and refreshes a child tree before a delayed change", () => {
    let attachment!: Parameters<ChatService["attach"]>[0];
    let listener!: Parameters<ChatRegistry["onChatsChange"]>[0];
    let tree: SubagentTreeView = { rootChatId: "root", groups: [] };
    const entries: ChatRegistryEntry[] = [];
    const registry: Pick<ChatRegistry, "all" | "get" | "onChatsChange"> = {
      all: () => [...entries],
      get: (id: string) => entries.find((entry) => entry.chatId === id),
      onChatsChange: (cb: typeof listener) => { listener = cb; return () => {}; },
    };
    const facts = createProjectFacts({ attach(value) { attachment = value; return () => {}; } }, registry);
    const view = attachment.makeView("root", "agent", "/work");
    const observed: string[][] = [];
    facts.subscribe((event) => {
      if (event.type === "membership") observed.push(facts.all().map((chat) => chat.chatId));
    });
    entries.push({ chatId: "root", agentName: "agent", cwd: "/work", chat: fakeChat({
      sessionTitle: () => undefined, pendingInteractions: () => [], subagentTree: () => tree,
    }) });
    listener({ entries, focusedId: undefined });
    assert.deepEqual(observed, [["root"]]);
    tree = { rootChatId: "root", groups: [{ parentSessionId: "s", rows: [treeRow("child")] }] };
    facts.refresh("root");
    assert.equal(facts.chat("root")?.children?.groups[0].rows[0].childId, "child");
    view.onSubagentsChange?.({ rootChatId: "root", childId: "child" });
    entries.length = 0;
    listener({ entries, focusedId: undefined });
    assert.deepEqual(observed, [["root"], []]);
    facts.dispose();
  });
});
