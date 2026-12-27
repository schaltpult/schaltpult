import { testV1Connection } from "../support/testInitialize.js";
import assert from "node:assert/strict";
import { makeTreeFixture, waitFor } from "../support/sessionTreeHarness.js";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE } from "../mocks/agent.js";
import { client } from "@agentclientprotocol/sdk/unstable";
import { registerAgentRequestHandlers } from "../../src/connection/connection.js";
import { registerSessionUpdateListener } from "../../src/protocol/sessionUpdateListener.js";
import { memoryStreamPair, type MemoryStreamPair } from "../mocks/streams.js";
import { matchesRequestOnlyOwner } from "../../src/subagents/requestOnlyIdentity.js";

describe("request-only restore", () => {
  it("refuses reconciliation without a bound root owner", () => {
    const context = { generation: 1, rootSessionId: "root", ancestorChain: ["root", "child"], requestIds: [1] };
    assert.equal(matchesRequestOnlyOwner(context, 1, undefined), false);
    assert.equal(matchesRequestOnlyOwner(context, 1, "root"), true);
    assert.equal(matchesRequestOnlyOwner(context, 2, "root"), false);
    assert.equal(matchesRequestOnlyOwner(context, 1, "other"), false);
  });
  it("keeps equal numeric and string wire IDs distinct through rollback and response", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const mock = createMockAgent({
      initialize: { ...DEFAULT_INITIALIZE_RESPONSE, agentCapabilities: { loadSession: true } },
      auth: { methods: [{ id: "login", name: "Login" }], gated: ["session/load"] },
      loadSession: async () => { await gate; throw new Error("failed"); },
    });
    let pair!: MemoryStreamPair;
    const f = makeTreeFixture(mock, "raw-ids", {
      createConnection: (_child, hooks) => {
        pair = memoryStreamPair();
        mock.app.connect(pair.agentStream);
        const conn = registerAgentRequestHandlers(registerSessionUpdateListener(client({ name: "raw-ids" }), hooks), hooks).connect(pair.clientStream);
        return testV1Connection(conn);
      },
    });
    try {
      await f.chat.start(); await f.chat.prompt("root turn"); await f.chat.reconnect();
      await f.chat.authenticate("login");
      const retry = assert.rejects(f.chat.retryEstablishment());
      await waitFor(() => mock.received.load.length === 2, "restore in flight");
      mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(() => f.chat.childNodes().length === 1, "child");
      for (const id of [42, "42"]) {
        await pair.sendAgentFrame({ jsonrpc: "2.0", id, method: "session/request_permission", params: { sessionId: "child-1", toolCall: { toolCallId: `tool-${typeof id}`, title: "Permission" }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] } });
      }
      await waitFor(() => f.chat.pendingInteractions().length === 2, "distinct raw requests");
      release(); await retry;
      const node = f.chat.childNodes()[0]!;
      assert.deepEqual(node.requestOnly()?.requestIds, [42, "42"]);
      for (const card of [...f.chat.pendingInteractions()]) {
        assert.equal(f.chat.resolveInteraction(card.interactionId, { outcome: { outcome: "selected", optionId: "allow" } }), true);
      }
      await waitFor(() => pair.clientToAgentLines().map((line) => JSON.parse(line)).filter((frame) => frame.id === 42 || frame.id === "42").length === 2, "raw responses");
      const responses = pair.clientToAgentLines().map((line) => JSON.parse(line)).filter((frame) => (frame.id === 42 || frame.id === "42") && frame.result);
      assert.deepEqual(responses.map((frame) => frame.id), [42, "42"]);
      assert.equal(node.requestOnly(), undefined);
    } finally { release(); await f.dispose(); }
  });
  for (const mode of ["load", "resume"] as const) {
    it(`preserves an ID-less tool frame after ${mode === "load" ? "successful load" : "failed resume"}`, async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const mock = createMockAgent({
        initialize: { ...DEFAULT_INITIALIZE_RESPONSE, agentCapabilities: mode === "load" ? { loadSession: true } : { sessionCapabilities: { resume: {} } } },
        auth: { methods: [{ id: "mock-login", name: "Mock login" }], gated: [mode === "load" ? "session/load" : "session/resume"] },
        loadSession: async () => { await gate; return {}; },
        resumeSession: async () => { await gate; throw new Error("resume failed"); },
      });
      const f = makeTreeFixture(mock, `tool-boundary-${mode}`);
      try {
        await f.chat.start();
        await f.chat.prompt("root turn");
        await f.chat.reconnect();
        await f.chat.authenticate("mock-login");
        const retry = mode === "load" ? f.chat.retryEstablishment() : assert.rejects(f.chat.retryEstablishment());
        await waitFor(() => (mode === "load" ? mock.received.load : mock.received.resume).length === 2, "restore in flight");
        mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
        await waitFor(() => f.chat.childNodes().some((node) => node.childSessionId === "child-1"), "child announced");
        const response = mock.requestPermission({ sessionId: "child-1", toolCall: { toolCallId: "permission", title: "Permission" }, options: [] });
        await waitFor(() => f.chat.pendingInteractions().length === 1, "request pending");
        mock.sendChildUpdate("child-1", { sessionUpdate: "tool_call", toolCallId: "tool-boundary", title: "Tool" });
        await waitFor(() => f.chat.childNodes()[0]!.snapshot().items.some((item) => item.type === "tool" && item.toolCallId === "tool-boundary"), "tool staged");
        release();
        await retry;
        const tools = f.chat.childNodes()[0]!.snapshot().items.filter((item) => item.type === "tool" && item.toolCallId === "tool-boundary");
        assert.equal(tools.length, 1);
        await f.chat.close();
        await response;
      } finally {
        release();
        await f.dispose();
      }
    });
  }

  for (const mode of ["load", "resume"] as const) {
    for (const success of [true, false]) {
      it(`${success ? "commits" : "rolls back"} ${mode} on existing ancestry with interleaved content and a request`, async () => {
        let release!: () => void;
        const gate = new Promise<void>((resolve) => { release = resolve; });
        const restore = async () => { await gate; if (!success) throw new Error("restore failed"); return {}; };
        const mock = createMockAgent({
          initialize: { ...DEFAULT_INITIALIZE_RESPONSE, agentCapabilities: mode === "load" ? { loadSession: true } : { sessionCapabilities: { resume: {} } } },
          auth: { methods: [{ id: "mock-login", name: "Mock login" }], gated: [mode === "load" ? "session/load" : "session/resume"] },
          loadSession: restore, resumeSession: restore,
        });
        const f = makeTreeFixture(mock, `existing-${mode}-${success}`);
        try {
          await f.chat.start();
          await f.chat.prompt("root turn");
          mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
          await waitFor(() => f.chat.childNodes().length === 1, "historical child");
          const child = f.chat.childNodes()[0]!;
          mock.sendChildUpdate("child-1", { sessionUpdate: "tool_call", toolCallId: "history", title: "History" });
          mock.sendChildUpdate("child-1", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "historical text" } });
          await waitFor(() => child.snapshot().items.some((i) => i.type === "tool"), "historical tool");
          await f.chat.reconnect();
          await f.chat.authenticate("mock-login");
          const retry = success ? f.chat.retryEstablishment() : assert.rejects(f.chat.retryEstablishment());
          await waitFor(() => (mode === "load" ? mock.received.load : mock.received.resume).length === 2, "restore in flight");
          mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
          await waitFor(() => f.chat.subagentTree().groups.some((g) => [...g.rows, ...(g.idleRows ?? [])].some((r) => r.sessionId === "child-1")), "restored child");
          mock.sendChildUpdate("child-1", { sessionUpdate: "tool_call", toolCallId: "history", title: "History" });
          if (mode === "load") mock.sendChildUpdate("child-1", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "historical text" } });
          mock.sendChildUpdate("child-1", { sessionUpdate: "agent_message_chunk", messageId: "fresh", content: { type: "text", text: "fresh content" } });
          const response = mock.requestPermission({ sessionId: "child-1", toolCall: { toolCallId: "p", title: "Permission" }, options: [] });
          await waitFor(() => f.chat.pendingInteractions().length === 1, "live request");
          release();
          await retry;
          assert.equal(child.snapshot().items.filter((i) => i.type === "tool" && i.toolCallId === "history").length, 1);
          assert.equal(child.snapshot().items.filter((i) => i.type === "agent").map((i) => i.type === "agent" ? i.text : "").join("").split("historical text").length - 1, 1, "historical ID-less text is not duplicated");
          assert.equal(child.snapshot().items.filter((i) => i.type === "agent" && i.text.includes("fresh content")).length, 1);
          const card = f.chat.pendingInteractions()[0]!;
          assert.equal(f.chat.cancelInteraction(card.interactionId), true);
          assert.deepEqual(await response, { outcome: { outcome: "cancelled" } });
          assert.equal(f.chat.cancelInteraction(card.interactionId), false);
        } finally {
          release();
          await f.dispose();
        }
      });
    }
  }

  for (const mismatch of ["root", "chain"] as const) {
    it(`does not reconcile a retained request with mismatched ${mismatch}`, async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      let attempt = 0;
      const mock = createMockAgent({
        initialize: { ...DEFAULT_INITIALIZE_RESPONSE, agentCapabilities: { loadSession: true } },
        auth: { methods: [{ id: "mock-login", name: "Mock login" }], gated: ["session/load"] },
        loadSession: async () => { if (++attempt === 1) { await gate; throw new Error("failed"); } return {}; },
      });
      const f = makeTreeFixture(mock, `identity-${mismatch}`);
      try {
        await f.chat.start(); await f.chat.prompt("root turn"); await f.chat.reconnect();
        await f.chat.authenticate("mock-login");
        const retry = assert.rejects(f.chat.retryEstablishment());
        await waitFor(() => mock.received.load.length === 2, "restore in flight");
        mock.announceSubagent("s1", "parent", { state: { state: "running" } });
        await waitFor(() => f.chat.childNodes().length === 1, "parent");
        mock.announceSubagent("parent", "child-1", { state: { state: "running" } });
        await waitFor(() => f.chat.childNodes().length === 2, "child");
        const response = mock.requestPermission({ sessionId: "child-1", toolCall: { toolCallId: "p", title: "Permission" }, options: [] });
        await waitFor(() => f.chat.pendingInteractions().length === 1, "request");
        release(); await retry;
        const child = f.chat.childNodes().find((n) => n.childSessionId === "child-1")!;
        const original = child.requestOnly()!;
        assert.ok(original);
        child.setRequestOnly({ ...original, ...(mismatch === "root" ? { rootSessionId: "foreign-root" } : { ancestorChain: ["s1", "other-parent", "child-1"] }) });
        await f.chat.retryEstablishment();
        assert.ok(child.requestOnly(), "foreign identity remains pinned");
        await f.chat.close();
        assert.deepEqual(await response, { outcome: { outcome: "cancelled" } });
      } finally { release(); await f.dispose(); }
    });
  }

  it("keeps coincident child requests isolated across root transports", async () => {
    const fixtures = ["root-a", "root-b"].map((root) => makeTreeFixture(createMockAgent({ newSession: () => ({ sessionId: root }) }), root));
    try {
      for (const f of fixtures) {
        await f.chat.start();
        await f.chat.prompt("root turn");
        f.mock.announceSubagent(f === fixtures[0] ? "root-a" : "root-b", "child-1", { state: { state: "running" } });
        await waitFor(() => f.chat.childNodes().length === 1, "child");
      }
      const responses = fixtures.map((f) => f.mock.requestPermission({ sessionId: "child-1", toolCall: { toolCallId: "same", title: "Permission" }, options: [] }));
      await waitFor(() => fixtures.every((f) => f.chat.pendingInteractions().length === 1), "both requests");
      const [a, b] = fixtures;
      assert.equal(a!.chat.cancelInteraction(a!.chat.pendingInteractions()[0]!.interactionId), true);
      assert.deepEqual(await responses[0], { outcome: { outcome: "cancelled" } });
      assert.equal(b!.chat.pendingInteractions().length, 1);
      assert.equal(b!.chat.cancelInteraction(b!.chat.pendingInteractions()[0]!.interactionId), true);
      assert.deepEqual(await responses[1], { outcome: { outcome: "cancelled" } });
    } finally {
      await Promise.all(fixtures.map((f) => f.dispose()));
    }
  });

  it("retires a pending child request while load is in flight", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const mock = createMockAgent({
      initialize: { ...DEFAULT_INITIALIZE_RESPONSE, agentCapabilities: { loadSession: true } },
      auth: { methods: [{ id: "mock-login", name: "Mock login" }], gated: ["session/load"] },
      loadSession: async () => { await gate; return {}; },
    });
    const f = makeTreeFixture(mock, "request-only-inflight-retirement");
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      await f.chat.reconnect();
      await f.chat.authenticate("mock-login");
      const retry = f.chat.retryEstablishment();
      await waitFor(() => mock.received.load.length === 2, "load in flight");
      mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(() => f.chat.childNodes().length === 1, "child");
      const response = mock.requestPermission({ sessionId: "child-1", toolCall: { toolCallId: "t", title: "Sandbox" }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] });
      await waitFor(() => f.chat.pendingInteractions().length === 1, "request");
      const card = f.chat.pendingInteractions()[0]!;
      await f.chat.close();
      assert.deepEqual(await response, { outcome: { outcome: "cancelled" } });
      assert.equal(f.chat.pendingInteractions().length, 0);
      assert.equal(f.chat.resolveInteraction(card.interactionId, { outcome: { outcome: "selected", optionId: "allow" } }), false);
      release();
      await retry;
      assert.equal(f.chat.pendingInteractions().length, 0);
    } finally {
      release();
      await f.dispose();
    }
  });

  it("retains and settles a live request after a local load abort", async () => {
    let aborted = false;
    const mock = createMockAgent({
      initialize: { ...DEFAULT_INITIALIZE_RESPONSE, agentCapabilities: { loadSession: true } },
      auth: { methods: [{ id: "mock-login", name: "Mock login" }], gated: ["session/load"] },
      loadSession: (_params, signal) => new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => { aborted = true; reject(Object.assign(new Error("cancelled"), { code: -32800 })); });
      }),
    });
    const f = makeTreeFixture(mock, "request-only-local-abort");
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      await f.chat.reconnect();
      await f.chat.authenticate("mock-login");
      const retry = f.chat.retryEstablishment();
      await waitFor(() => mock.received.load.length === 2, "load in flight");
      mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(() => f.chat.childNodes().length === 1, "child");
      const response = mock.requestPermission({ sessionId: "child-1", toolCall: { toolCallId: "t", title: "Sandbox" }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] });
      await waitFor(() => f.chat.pendingInteractions().length === 1, "request");
      f.chat.cancelLoad();
      await retry;
      await waitFor(() => aborted, "agent cancellation signal");
      assert.ok(f.chat.childNodes()[0]!.requestOnly());
      const card = f.chat.pendingInteractions()[0]!;
      assert.equal(f.chat.resolveInteraction(card.interactionId, { outcome: { outcome: "selected", optionId: "allow" } }), true);
      assert.deepEqual(await response, { outcome: { outcome: "selected", optionId: "allow" } });
    } finally {
      await f.dispose();
    }
  });

  it("keeps a nested request navigable and answerable after failed load", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const mock = createMockAgent({
      initialize: { ...DEFAULT_INITIALIZE_RESPONSE, agentCapabilities: { loadSession: true } },
      auth: { methods: [{ id: "mock-login", name: "Mock login" }], gated: ["session/load"] },
      loadSession: async () => { await gate; throw new Error("load failed"); },
    });
    const f = makeTreeFixture(mock, "request-only-nested");
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      await f.chat.reconnect();
      await waitFor(() => f.chat.state().binding.state === "auth-required", "auth gate");
      await f.chat.authenticate("mock-login");
      const retry = assert.rejects(f.chat.retryEstablishment());
      await waitFor(() => mock.received.load.length === 2, "load in flight");
      mock.announceSubagent("s1", "parent", { state: { state: "running" } });
      await waitFor(() => f.chat.childNodes().some((n) => n.childSessionId === "parent"), "parent");
      mock.announceSubagent("parent", "child-1", { state: { state: "running" }, capabilities: { cancel: {} } });
      await waitFor(() => f.chat.childNodes().some((n) => n.childSessionId === "child-1"), "child");
      mock.sendChildUpdate("child-1", { sessionUpdate: "tool_call", toolCallId: "ambiguous", title: "ambiguous" });
      mock.sendChildUpdate("child-1", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "no-id content" } });
      mock.sendChildUpdate("child-1", { sessionUpdate: "agent_message_chunk", messageId: "live", content: { type: "text", text: "identified content" } });
      mock.announceSubagent("s1", "unrelated", { state: { state: "running" } });
      await waitFor(() => f.chat.childNodes().some((n) => n.childSessionId === "unrelated"), "unrelated child");
      const response = mock.requestPermission({ sessionId: "child-1", toolCall: { toolCallId: "t1", title: "Sandbox" }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] });
      const secondResponse = mock.requestPermission({ sessionId: "child-1", toolCall: { toolCallId: "t2", title: "Second" }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] });
      await waitFor(() => f.chat.pendingInteractions().length === 2, "requests");
      release();
      await retry;
      const rows = f.chat.subagentTree().groups.flatMap((g) => [...g.rows, ...(g.idleRows ?? [])]);
      assert.ok(rows.some((r) => r.sessionId === "parent"), "ancestor remains navigable");
      assert.ok(rows.some((r) => r.sessionId === "child-1"), "request owner remains navigable");
      assert.ok(!f.chat.childNodes().some((n) => n.childSessionId === "unrelated"), "unrelated restore node is removed");
      await assert.rejects(mock.requestPermission({ sessionId: "unrelated", toolCall: { toolCallId: "orphan", title: "Orphan" }, options: [] }));
      assert.equal(f.chat.pendingInteractions().length, 2, "removed routing cannot register another request");
      const child = f.chat.childNodes().find((n) => n.childSessionId === "child-1")!;
      assert.equal(child.snapshot().items.some((item) => item.type === "tool" && item.toolCallId === "ambiguous"), false);
      assert.equal(child.snapshot().items.some((item) => item.type === "agent" && item.text.includes("no-id content")), false, "ambiguous live text may be dropped on failed load");
      assert.ok(child.snapshot().items.some((item) => item.type === "agent" && item.text.includes("identified content")));
      assert.deepEqual(child.requestOnly()?.requestIds, f.chat.pendingInteractions().map((pending) => pending.wireRequestId));
      assert.ok(child.requestOnly()!.requestIds.every((id) => typeof id === "number"), "wire numeric IDs retain their type");
      assert.equal(f.chat.cancelChildWork(child.childId).kind, "refused");
      const card = f.chat.pendingInteractions()[0]!;
      assert.equal(f.chat.resolveInteraction(card.interactionId, { outcome: { outcome: "selected", optionId: "allow" } }), true);
      assert.deepEqual(await response, { outcome: { outcome: "selected", optionId: "allow" } });
      assert.equal(f.chat.resolveInteraction(card.interactionId, { outcome: { outcome: "selected", optionId: "allow" } }), false);
      assert.ok(child.requestOnly(), "the remaining request retains its context");
      const secondCard = f.chat.pendingInteractions()[0]!;
      assert.equal(f.chat.resolveInteraction(secondCard.interactionId, { outcome: { outcome: "selected", optionId: "allow" } }), true);
      assert.deepEqual(await secondResponse, { outcome: { outcome: "selected", optionId: "allow" } });
      assert.equal(child.requestOnly(), undefined, "the final settlement clears the context");
    } finally {
      release();
      await f.dispose();
    }
  });

  it("retains a request after a cancelled load and settles it on retirement", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const mock = createMockAgent({
      initialize: { ...DEFAULT_INITIALIZE_RESPONSE, agentCapabilities: { loadSession: true } },
      auth: { methods: [{ id: "mock-login", name: "Mock login" }], gated: ["session/load"] },
      loadSession: async () => { await gate; throw Object.assign(new Error("cancelled"), { code: -32800 }); },
    });
    const f = makeTreeFixture(mock, "request-only-cancelled");
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      await f.chat.reconnect();
      await waitFor(() => f.chat.state().binding.state === "auth-required", "auth gate");
      await f.chat.authenticate("mock-login");
      const retry = assert.rejects(f.chat.retryEstablishment());
      await waitFor(() => mock.received.load.length === 2, "load in flight");
      mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(() => f.chat.childNodes().some((node) => node.childSessionId === "child-1"), "child");
      const response = mock.requestPermission({ sessionId: "child-1", toolCall: { toolCallId: "t", title: "Sandbox" }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] });
      await waitFor(() => f.chat.pendingInteractions().length === 1, "request");
      release();
      await retry;
      const node = f.chat.childNodes().find((child) => child.childSessionId === "child-1")!;
      assert.ok(node.requestOnly());
      const card = f.chat.pendingInteractions()[0]!;
      await f.chat.close();
      assert.deepEqual(await response, { outcome: { outcome: "cancelled" } });
      assert.equal(f.chat.pendingInteractions().length, 0);
      assert.equal(f.chat.resolveInteraction(card.interactionId, { outcome: { outcome: "selected", optionId: "allow" } }), false);
      assert.equal(node.requestOnly(), undefined);
    } finally {
      release();
      await f.dispose();
    }
  });
});
