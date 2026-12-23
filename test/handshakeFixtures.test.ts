// D-11 handshake fixtures (04-01 Task 1): deterministic traces pinning the
// snapshot/revision races between the host panel, the chat-op router, and the
// real compiled webview renderer. These pin CURRENT behavior — they become
// regression gates for the tab work that follows.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { client, methods, type ClientConnection } from "@agentclientprotocol/sdk/unstable";
import {
  initializeConnection,
  MalformedInitializeResponseError,
  ProtocolVersionMismatchError,
} from "../src/connection/connection.js";
import type { AuthMethodView } from "../src/connection/initializeTypes.js";
import { browserClientProfile } from "../src/server/standalonePorts.js";
import { buildAuthCard } from "../src/server/authCard.js";
import { createStandaloneAuthFlow, type StandaloneAuthHandle } from "../src/server/standaloneAuth.js";
import { validatePanelIntent, type PanelHostState } from "../src/wire/intentValidator.js";
import { ADVERSARIAL_TERMINAL_METHODS, MIXED_ADVERSARIAL_METHODS, createMockAgent } from "./mocks/agent.js";
import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import { createChatOpRouter, type ChatRegistry } from "../src/chat/chatRegistry.js";
import type { TimelineItem } from "../src/timeline/types.js";
import {
  flushTwice,
  loadHostPanel,
  startChat,
  startChatted,
  type HostHarness,
  activateChat,
  requestClose,
  permitOnPrompt,
} from "./support/panelHostHarness.js";
import { renderer, serializeTree, type Element } from "./support/fakeDom.js";
import { waitFor } from "./support/waitFor.js";
import { tick } from "./support/ticks.js";
import { noopLog } from "../src/util/log.js";


describe("connection host profiles", () => {
  it("sends the profile supplied to each connection", async () => {
    const a = createMockAgent();
    const b = createMockAgent();
    const ca = client({ name: "a" }).connect(a.app);
    const cb = client({ name: "b" }).connect(b.app);
    try {
      await Promise.all([
        initializeConnection(ca, { logLine() {} }, "native", { clientInfo: { name: "host-a", version: "1" }, clientCapabilities: { subagents: {} } }),
        initializeConnection(cb, { logLine() {} }, "native", { clientInfo: { name: "host-b", version: "2" }, clientCapabilities: {} }),
      ]);
      assert.equal(a.received.initialize[0].clientInfo?.name, "host-a");
      assert.equal(b.received.initialize[0].clientInfo?.name, "host-b");
      assert.deepEqual(a.received.initialize[0].clientCapabilities?.subagents, {});
      assert.equal(b.received.initialize[0].clientCapabilities?.subagents, undefined);
    } finally { ca.close(); cb.close(); }
  });

  it("serialized browser initialize fixture: truthful identity, delivered capabilities only (AM-03)", async () => {
    const a = createMockAgent();
    const conn = client({ name: "web" }).connect(a.app);
    try {
      await initializeConnection(conn, { logLine() {} }, "9.9.9", browserClientProfile("9.9.9"));
      const params = a.received.initialize[0];
      // exact serialized identity — the standalone name and packaged version
      assert.deepEqual(JSON.parse(JSON.stringify(params.clientInfo)), { name: "schaltpult-standalone-webapp", version: "9.9.9" });
      // 43-06: both delivered elicitation modes are advertised together; the
      // SDK materializes explicit false defaults for everything else.
      assert.deepEqual(params.clientCapabilities?.elicitation, { form: {}, url: {} });
      assert.deepEqual(params.clientCapabilities?.subagents, {});
      assert.equal(params.clientCapabilities?.auth?.terminal, false);
      assert.equal(params.clientCapabilities?.fs?.readTextFile, false);
      assert.equal(params.clientCapabilities?.fs?.writeTextFile, false);
      assert.equal(params.clientCapabilities?.terminal, false);
    } finally { conn.close(); }
  });

  it("serialized native initialize fixture: VSIX profile unchanged", async () => {
    const a = createMockAgent();
    const conn = client({ name: "native" }).connect(a.app);
    try {
      await initializeConnection(conn, { logLine() {} }, "1.2.3");
      const params = a.received.initialize[0];
      assert.equal(params.clientInfo?.name, "vscode-schaltpult");
      assert.equal(params.clientInfo?.version, "1.2.3");
      assert.deepEqual(params.clientCapabilities?.auth, { terminal: true });
      assert.deepEqual(params.clientCapabilities?.elicitation, { form: {}, url: {} });
      assert.deepEqual(params.clientCapabilities?.subagents, {});
    } finally { conn.close(); }
  });

  it("malformed initialize response closes with an explicit error", async () => {
    const a = createMockAgent({ initialize: { protocolVersion: "1", agentInfo: { name: "mock", version: "0" } } as unknown as import("@agentclientprotocol/sdk/unstable").InitializeResponse });
    const conn = client({ name: "web" }).connect(a.app);
    await assert.rejects(initializeConnection(conn, { logLine() {} }, "9.9.9", browserClientProfile("9.9.9")), MalformedInitializeResponseError);
  });

  it("protocol version mismatch closes without negotiation", async () => {
    const a = createMockAgent({ initialize: { protocolVersion: 2, agentCapabilities: {}, agentInfo: { name: "mock", version: "0" }, authMethods: [] } });
    const conn = client({ name: "web" }).connect(a.app);
    await assert.rejects(initializeConnection(conn, { logLine() {} }, "9.9.9", browserClientProfile("9.9.9")), (error: unknown) => error instanceof ProtocolVersionMismatchError);
  });
});

// --- 46-02 (AM-04 / AM-03 extension): terminal auth eligibility ------------
//
// Deterministic fixtures only. No real-agent observation is claimed here.

const ADVERSARIAL_AGENT_DEFINITION = {
  command: "/opt/agent/bin/agent",
  args: ["serve"],
  env: { SHARED: "recipe" },
};


async function initializeAdversarial(a: ReturnType<typeof createMockAgent>, profile: "browser" | "native") {
  const conn = client({ name: profile }).connect(a.app);
  const init = await (profile === "browser"
    ? initializeConnection(conn, { logLine() {} }, "9.9.9", browserClientProfile("9.9.9"))
    : initializeConnection(conn, { logLine() {} }, "9.9.9"));
  return { conn, init };
}

function flowFor(conn: ClientConnection, methodsAdvertised: AuthMethodView[]) {
  const flow = createStandaloneAuthFlow({ isAuthIntent: () => true, log: noopLog });
  const handle: StandaloneAuthHandle = {
    chatId: "chat-1",
    agentDefinition: ADVERSARIAL_AGENT_DEFINITION,
    cwd: "/ws",
    authMethods: methodsAdvertised,
    applyAuthEvent: () => {},
    authenticate: (methodId) =>
      conn.agent.request(methods.agent.authenticate, { methodId }).then(() => undefined),
    retryEstablishment: async () => {},
    retainedEstablishment: () => false,
  };
  return { flow, handle };
}

describe("46-02 — terminal auth eligibility and non-advertisement (AM-04 / AM-03)", () => {
  it("serialized initialize requests keep browser and native capability parity for an adversarial terminal advertisement", async () => {
    for (const advertised of [ADVERSARIAL_TERMINAL_METHODS, MIXED_ADVERSARIAL_METHODS]) {
      const browserMock = createMockAgent({ auth: { methods: advertised, gated: [] } });
      const nativeMock = createMockAgent({ auth: { methods: advertised, gated: [] } });
      const browser = await initializeAdversarial(browserMock, "browser");
      const native = await initializeAdversarial(nativeMock, "native");
      try {
        const browserParams = browserMock.received.initialize[0];
        const nativeParams = nativeMock.received.initialize[0];
        // The same advertisement reaches both hosts…
        assert.deepEqual(browser.init.authMethods.map((m) => m.id), advertised.map((m) => m.id));
        assert.deepEqual(native.init.authMethods.map((m) => m.id), advertised.map((m) => m.id));
        // …but only the native host claims terminal auth.
        assert.equal(browserParams.clientCapabilities?.auth?.terminal, false, "the browser never advertises terminal auth");
        assert.notDeepEqual(browserParams.clientCapabilities?.auth, { terminal: true });
        assert.equal(browserParams.clientCapabilities?.terminal, false, "no generic terminal capability either");
        assert.deepEqual(nativeParams.clientCapabilities?.auth, { terminal: true }, "the native VSIX profile keeps terminal true");
      } finally {
        browser.conn.close();
        native.conn.close();
      }
    }
  });

  it("a terminal-only advertisement projects manual-waiting with zero authenticate frames", async () => {
    const a = createMockAgent({ auth: { methods: ADVERSARIAL_TERMINAL_METHODS, gated: [] } });
    const { conn, init } = await initializeAdversarial(a, "browser");
    try {
      assert.deepEqual(init.authMethods.map((m) => m.id), ["terminal-login"], "the agent advertised it to the browser");
      const { flow, handle } = flowFor(conn, init.authMethods);
      flow.notifyRpcError(handle, new Error("Authentication required"));

      const described = flow.describe("chat-1")!;
      assert.equal(described.state, "manual-waiting");
      assert.deepEqual(described.methodIds, [], "no terminal id is selectable");
      assert.deepEqual(described.methods, [], "no executable method");
      assert.deepEqual(described.terminalMethods.map((m) => m.id), ["terminal-login"]);
      assert.equal(flow.pick("chat-1", "terminal-login"), false, "a terminal pick is refused");

      const card = buildAuthCard("chat-1", described, { agentDefinition: () => ADVERSARIAL_AGENT_DEFINITION, cwd: "/ws" });
      assert.deepEqual(card.methods, []);
      assert.equal(card.manualMethods?.[0]?.executable, "/opt/agent/bin/agent");
      assert.deepEqual(card.manualMethods?.[0]?.args, ["serve", "--login", "--device"], "literal method args appended");
      assert.deepEqual(card.manualMethods?.[0]?.env, [
        { name: "SHARED", value: "recipe", source: "agentDefinition" },
        { name: "AGENT_LOGIN", value: "1", source: "method" },
      ]);

      await tick();
      assert.equal(a.received.authenticate.length, 0, "MUST NOT authenticate a terminal method");
    } finally {
      conn.close();
    }
  });

  it("a mixed advertisement auto-starts only the agent method; the terminal method stays manual", async () => {
    const a = createMockAgent({ auth: { methods: MIXED_ADVERSARIAL_METHODS, gated: [] } });
    const { conn, init } = await initializeAdversarial(a, "browser");
    try {
      const { flow, handle } = flowFor(conn, init.authMethods);
      flow.notifyRpcError(handle, new Error("Authentication required"));
      const described = flow.describe("chat-1")!;
      assert.equal(described.state, "agent-running", "the single agent method auto-starts");
      assert.deepEqual(described.methodIds, ["agent-login"], "the flow never exposes the terminal id");
      assert.deepEqual(described.terminalMethods.map((m) => m.id), ["terminal-login"]);

      await tick();
      assert.deepEqual(a.received.authenticate.map((r) => r.methodId), ["agent-login"], "only the agent method authenticates");

      const card = buildAuthCard("chat-1", described, { agentDefinition: () => ADVERSARIAL_AGENT_DEFINITION, cwd: "/ws" });
      assert.deepEqual(card.methods.map((m) => m.id), ["agent-login"]);
      assert.deepEqual(card.manualMethods?.map((m) => m.id), ["terminal-login"], "agent selection and manual blocks coexist");
    } finally {
      conn.close();
    }
  });

  it("static pins: an advertisement can never become an executable browser capability", () => {
    const srcRoot = resolve(process.cwd(), "src");
    const flowSource = readFileSync(join(srcRoot, "server/standaloneAuth.ts"), "utf8");
    const coreSource = readFileSync(join(srcRoot, "connection/authFlow.ts"), "utf8");
    assert.match(
      coreSource,
      /manualGuidance \? flow\.methods\.filter\(\(method\) => method\.type === "agent"\)/,
      "flow.pick refuses non-agent methods (the core's selectable set under manual guidance)",
    );
    assert.match(flowSource, /method\.type === "terminal"/, "terminal methods are only projected as manual guidance");
    const validatorSource = readFileSync(join(srcRoot, "wire/intentRules/chat.ts"), "utf8");
    assert.match(
      validatorSource,
      /flow\.methodIds\.includes\(raw\.methodId\)/,
      "chat/auth-pick validates the id against the host-captured (agent-only) list",
    );
    const cardSource = readFileSync(join(srcRoot, "server/authCard.ts"), "utf8");
    assert.match(cardSource, /flow\.terminalMethods\.map/, "terminal methods enter only the manual block");

    const hostState: PanelHostState = {
      view: "show-chat",
      chatId: "chat-1",
      live: true,
      crashed: false,
      openChatIds: ["chat-1"],
      pendingCloseChatId: undefined,
      pendingForm: undefined,
      pendingRemoveAgent: undefined,
      authFlow: { chatId: "chat-1", state: "waiting-pick", methodIds: ["agent-login"] },
      pendingInteractions: [],
    };
    assert.equal(
      validatePanelIntent({ command: "chat/auth-pick", chatId: "chat-1", methodId: "terminal-login" }, hostState).accepted,
      false,
      "the shared intent validator refuses a terminal id as a pick",
    );
    assert.equal(
      validatePanelIntent({ command: "chat/auth-pick", chatId: "chat-1", methodId: "agent-login" }, hostState).accepted,
      true,
      "the agent id remains pickable",
    );
  });
});

const chunk = (
  kind: "agent_message_chunk" | "agent_thought_chunk" | "user_message_chunk",
  text: string,
  id?: string,
): SessionUpdate =>
  ({ sessionUpdate: kind, ...(id === undefined ? {} : { messageId: id }), content: { type: "text", text } });

function lastViewShowChat(posts: Record<string, unknown>[]): string | undefined {
  for (let i = posts.length - 1; i >= 0; i--) {
    const p = posts[i];
    if (p.t === "view" && p.view === "show-chat") return p.chatId as string;
  }
  return undefined;
}

/** Switch the focused chat through the host activation entry (06.3-09). */
async function switchFocus(h: HostHarness, chatId: string): Promise<void> {
  await activateChat(h, chatId);
}

/** Unread flag of one chat in the coordinator's overview snapshot. */
function unreadOf(h: HostHarness, chatId: string): boolean {
  return h.panel.overview.snapshot().cards.find((c) => c.chatId === chatId)!.unread;
}

/** Feeds the full host trace into a fresh real renderer; returns timeline rows. */
function rowsFromPosts(posts: Record<string, unknown>[]): Element[] {
  const dom = renderer(false);
  for (const p of posts) dom.receive(p);
  return dom.rows().filter(row => !row.className.includes("chat-unseen-marker"));
}

const serialize = serializeTree;

function assertRendererMatchesSnapshot(rows: Element[], items: TimelineItem[], label = ""): void {
  assert.equal(rows.length, items.length, `${label}row count ${rows.length} != snapshot items ${items.length}`);
  items.forEach((item, i) => {
    assert.equal(rows[i].dataset.id, item.id, `${label}row ${i} id`);
    if (item.type === "agent") assert.equal(rows[i].innerHTML, item.html, `${label}row ${i} html`);
    else if (item.type === "placeholder") assert.equal(rows[i].textContent, item.label, `${label}row ${i} label`);
    else if ("text" in item) assert.equal(rows[i].textContent, item.text, `${label}row ${i} text`);
  });
}

/** Starts two chats through the real welcome flow; returns [first, second]. */
async function twoChats(h: HostHarness): Promise<[string, string]> {
  const a = await startChatted(h);
  const b = await startChatted(h);
  return [a, b];
}

async function disposeAll(h: HostHarness): Promise<void> {
  await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
}

const PERMIT_OPTIONS = [
  { optionId: "allow", name: "Allow", kind: "allow_once" as const },
  { optionId: "deny", name: "Deny", kind: "reject_once" as const },
];

type InteractionsPost = {
  chatId?: string;
  interactions?: { kind?: string; interactionId?: string }[];
  settled?: { interactionId: string; chosenOptionId: string; autoPicked: boolean }[];
  autoApprove?: boolean;
};

function lastInteractionsPost(posts: Record<string, unknown>[]): InteractionsPost | undefined {
  const list = posts.filter((p) => p.t === "interactions");
  return list[list.length - 1] as InteractionsPost | undefined;
}

describe("handshake fixtures (D-11)", () => {
  describe("R1 — op/switch interleavings: focused-chat gate + rev > snapshotRev gate", () => {
    it("delivers only focused-chat ops, each newer than that chat's last snapshot rev", async () => {
      const h = loadHostPanel();
      try {
        const [a, b] = await twoChats(h); // b focused (newest)
        const ta = h.toolsFor(a);

        // Ops for the unfocused chat A never reach the webview.
        const opsBefore = h.posts.filter((p) => p.t === "op").length;
        ta.deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "background", "m1") });
        await h.receive({ command: "chat/draft", chatId: b, text: "" }); // tick the loop
        assert.equal(h.posts.filter((p) => p.t === "op").length, opsBefore,
          "unfocused chat op stays host-side (D-02)");

        // Focus A: snapshot at rev R; every subsequent op post has rev > R and chatId a.
        await switchFocus(h, a);
        const snapA = h.posts.filter((p) => p.t === "snapshot" && p.chatId === a).at(-1) as { rev: number };
        assert.ok(snapA, "focus posts a snapshot for a");
        const afterSwitch = h.posts.length;
        ta.deliver({ sessionId: "s1", update: chunk("agent_message_chunk", " live", "m1") });
        await h.receive({ command: "chat/draft", chatId: a, text: "" });
        const opPosts = h.posts.slice(afterSwitch).filter((p) => p.t === "op") as { chatId: string; rev: number }[];
        assert.ok(opPosts.length > 0, "focused ops are delivered");
        for (const op of opPosts) {
          assert.equal(op.chatId, lastViewShowChat(h.posts), "op chatId is the focused chat");
          const lastSnap = h.posts
            .slice(0, h.posts.indexOf(op))
            .filter((p) => p.t === "snapshot" && p.chatId === op.chatId)
            .at(-1) as { rev: number } | undefined;
          assert.ok(lastSnap, "an op post always follows its chat's snapshot");
          assert.ok(op.rev > lastSnap.rev, `op rev ${op.rev} > snapshot rev ${lastSnap.rev}`);
        }
      } finally { await disposeAll(h); }
    });

    it("createChatOpRouter matrix: rev == snapshotRev is dropped, rev+1 delivered, foreign chat dropped", () => {
      // D-11 / D-02 delivery rule pinned at the pure seam.
      const router = createChatOpRouter(() => "a");
      router.snapshotted("a", 5);
      assert.equal(router.deliver({ chatId: "a", rev: 5, op: { kind: "append" } as never }), false,
        "rev == snapshotRev was already rendered by the snapshot");
      assert.equal(router.deliver({ chatId: "a", rev: 6, op: { kind: "append" } as never }), true);
      assert.equal(router.deliver({ chatId: "b", rev: 99, op: { kind: "append" } as never }), false,
        "ops for a non-focused chat never reach the webview");
    });
  });

  describe("R2 — focusChat trace contiguity under concurrent aggregate emission", () => {
    it("no interleaved foreign op posts between the switch's first and last message", async () => {
      const h = loadHostPanel();
      try {
        const [a, b] = await twoChats(h); // b focused
        const tb = h.toolsFor(b);
        tb.deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "stream", "m1") });
        await h.receive({ command: "chat/draft", chatId: b, text: "" });

        const postsBefore = h.posts.length;
        await switchFocus(h, a);
        // Emission racing the switch: B updates arrive right after the switch intent.
        tb.deliver({ sessionId: "s1", update: chunk("agent_message_chunk", " racing", "m1") });
        await h.receive({ command: "chat/draft", chatId: a, text: "" });

        const trace = h.posts.slice(postsBefore);
        const first = trace.findIndex((p) => p.t === "view" && p.view === "show-chat" && p.chatId === a);
        assert.ok(first >= 0, "switch posts the target view");
        const last = trace.map((p) => p.t === "turn").lastIndexOf(true);
        assert.ok(last > first, "switch posts the turn tail");
        for (const p of trace.slice(first, last + 1)) {
          if (p.t === "op") assert.equal(p.chatId, a, "no foreign op interleaves the focusChat trace");
        }
      } finally { await disposeAll(h); }
    });
  });

  describe("R3 — switch-during-close with a deferred teardown seam", () => {
    it("asserts the epoch guard: a switch landing mid-close keeps the newer focus and posts nothing stale", async () => {
      // Deferred close: the registry teardown blocks on a manual gate so the
      // switch intent lands mid-close. doClose's epoch re-check (04-02/T-4-04)
      // must drop the stale continuation instead of re-focusing a survivor.
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      const h = loadHostPanel(() => ({}), (real) => ({
        ...real,
        async close(chatId: string) {
          await gate;
          return real.close(chatId);
        },
      }));
      try {
        const [a, b] = await twoChats(h); // b focused
        await switchFocus(h, a); // a focused, idle

        const postsBefore = h.posts.length;
        await requestClose(h, a); // idle → immediate doClose, gated
        await switchFocus(h, b); // switch lands while a's close is in flight
        release();
        await h.receive({ command: "chat/draft", chatId: b, text: "" }); // let doClose settle

        // Guarded behavior: the switch's own view for b is the ONLY one; the
        // closed chat never re-enters the view/snapshot/op stream.
        const viewsForB = h.posts.slice(postsBefore)
          .filter((p) => p.t === "view" && p.view === "show-chat" && p.chatId === b);
        assert.equal(viewsForB.length, 1, "exactly one show-chat view for the newer focus");
        assert.equal(lastViewShowChat(h.posts), b, "the newer chat remains focused after the close settles");
        const settleStart = h.posts.indexOf(viewsForB[0]);
        assert.ok(!h.posts.slice(settleStart).some((p) => p.chatId === a && p.t !== "strip"),
          "no stale view/snapshot/op/turn post references the closed chat post-teardown");
      } finally { release(); await disposeAll(h); }
    });
  });

  describe("R4 — webview/ready at adversarial points reconstructs renderer state", () => {
    it("mid-streaming and mid-switch ready replays a full tail equal to the reducer snapshot", async () => {
      const h = loadHostPanel();
      try {
        const [a, b] = await twoChats(h); // b focused
        const tb = h.toolsFor(b);
        tb.deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "hello ", "m1") });
        tb.deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "world", "m1") });
        await h.receive({ command: "chat/draft", chatId: b, text: "" });

        for (const point of ["mid-streaming", "mid-switch"] as const) {
          if (point === "mid-switch") await switchFocus(h, a);
          const before = h.posts.length;
          await h.receive({ command: "webview/ready" });
          assert.ok(h.posts.slice(before).some((p) => p.t === "snapshot"), `${point}: ready replays the snapshot`);
          const focused = lastViewShowChat(h.posts)!;
          assertRendererMatchesSnapshot(rowsFromPosts(h.posts), h.registry.get(focused)!.chat.snapshot().items, point);
        }
      } finally { await disposeAll(h); }
    });

    it("mid-streaming ready converges with unread flags preserved, zero RPC, and switching after reload stays zero-RPC", async () => {
      const h = loadHostPanel();
      try {
        const [a, b] = await twoChats(h); // b focused
        const ta = h.toolsFor(a);
        const tb = h.toolsFor(b);
        tb.deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "hello ", "m1") });
        ta.deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "background", "m1") });
        await h.receive({ command: "chat/draft", chatId: b, text: "" });

        const rpcBefore = h.rpcCount();
        await h.receive({ command: "webview/ready" });
        assert.equal(h.rpcCount(), rpcBefore, "reload replay issues zero JSON-RPC (TABS-03)");
        const rows = rowsFromPosts(h.posts);
        assertRendererMatchesSnapshot(rows, h.registry.get(b)!.chat.snapshot().items, "mid-streaming: ");
        const replayView = h.posts.filter((p) => p.t === "view" && p.view === "show-chat").at(-1) as
          { draft?: string | null; usage?: unknown };
        assert.ok("draft" in replayView && "usage" in replayView, "extras slots present on the replayed view message");
        const replaySnap = h.posts.filter((p) => p.t === "snapshot").at(-1) as { firstUnseenItemId?: string | null };
        assert.ok("firstUnseenItemId" in replaySnap, "anchor slot present on the replayed snapshot");
        assert.ok(unreadOf(h, a), "host overview state still flags a after the replay");

        // Switch after the reload: snapshot-replay switch, still zero RPC.
        await switchFocus(h, a);
        assert.equal(h.rpcCount(), rpcBefore, "post-reload switch issues zero JSON-RPC");
        assertRendererMatchesSnapshot(rowsFromPosts(h.posts), h.registry.get(a)!.chat.snapshot().items, "post-reload switch: ");
      } finally { await disposeAll(h); }
    });
  });

  describe("R5 — double ready and ready-mid-switch converge to identical renderer DOM", () => {
    it("ready, switch away and back, ready again: identical renderer trees (idempotence)", async () => {
      const h = loadHostPanel();
      try {
        const [a, b] = await twoChats(h); // b focused
        const tb = h.toolsFor(b);
        tb.deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "state", "m1") });
        await h.receive({ command: "chat/draft", chatId: b, text: "" });

        await h.receive({ command: "webview/ready" });
        const first = serialize(rowsFromPosts(h.posts)[0].parent!);
        await switchFocus(h, a);
        await switchFocus(h, b);
        await h.receive({ command: "webview/ready" });
        const rows = rowsFromPosts(h.posts);
        assert.equal(serialize(rows[0].parent!), first, "double ready + round-trip switch converge identically");
        assertRendererMatchesSnapshot(rows, h.registry.get(b)!.chat.snapshot().items);
      } finally { await disposeAll(h); }
    });
  });

  describe("R5b — ready racing a switch converges (deep DOM equality)", () => {
    it("a ready ping landing mid round-trip switch converges to the identical DOM as one before it", async () => {
      const h = loadHostPanel();
      try {
        const [a, b] = await twoChats(h); // b focused
        const tb = h.toolsFor(b);
        tb.deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "state", "m1") });
        await h.receive({ command: "chat/draft", chatId: b, text: "" });

        // Variant A: ready before the a→b round trip.
        await h.receive({ command: "webview/ready" });
        await switchFocus(h, a);
        await switchFocus(h, b);
        const domA = renderer(false);
        for (const p of h.posts) domA.receive(p);
        const settled = serializeTree(domA.root).replace(/composer-(help|reason)-\d+/g, "composer-$1-instance");

        // Variant B: the same round trip with the ready ping between the legs.
        await switchFocus(h, a);
        await h.receive({ command: "webview/ready" });
        await switchFocus(h, b);
        const domB = renderer(false);
        for (const p of h.posts) domB.receive(p);
        assert.equal(serializeTree(domB.root).replace(/composer-(help|reason)-\d+/g, "composer-$1-instance"), settled, "ready-mid-switch converges to the identical DOM");
      } finally { await disposeAll(h); }
    });
  });

  describe("R6 — rev boundary matrix around a switch", () => {
    it("an op for the other chat emitted during the switch is never delivered", async () => {
      const h = loadHostPanel();
      try {
        const [a, b] = await twoChats(h); // b focused
        const ta = h.toolsFor(a);
        const tb = h.toolsFor(b);
        await switchFocus(h, a);
        const afterSwitch = h.posts.length;
        tb.deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "foreign", "m1") });
        ta.deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "own", "m1") });
        await h.receive({ command: "chat/draft", chatId: a, text: "" });
        const ops = h.posts.slice(afterSwitch).filter((p) => p.t === "op") as { chatId: string }[];
        assert.ok(ops.length > 0);
        assert.ok(ops.every((op) => op.chatId === a), "only the focused chat's ops cross the bridge");
        assert.ok(unreadOf(h, b), "the other chat's op flags its card unread (D-08)");
      } finally { await disposeAll(h); }
    });

    it("an unfocused op flags unread and posts NO op; focusing clears via the snapshot sequence and a later op never re-flags", async () => {
      const h = loadHostPanel();
      try {
        const [a, b] = await twoChats(h); // b focused
        const ta = h.toolsFor(a);
        const opsBefore = h.posts.filter((p) => p.t === "op").length;

        // Unfocused mutation: strip push with unread=true, zero op posts.
        ta.deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "background", "m1") });
        await h.receive({ command: "chat/draft", chatId: b, text: "" });
        assert.equal(h.posts.filter((p) => p.t === "op").length, opsBefore, "unfocused op stays host-side");
        assert.ok(unreadOf(h, a), "a is flagged unread");
        assert.ok(unreadOf(h, b) === false, "the focused chat is not flagged");

        // Activation: snapshot sequence + unread=false strip push.
        const before = h.posts.length;
        await switchFocus(h, a);
        const tail = h.posts.slice(before);
        const seq = tail.filter((p) => ["view", "snapshot", "turn"].includes(String(p.t))).map((p) => p.t);
        assert.deepEqual(seq, ["view", "snapshot", "turn"], "activation replays the snapshot sequence");
        const snap = tail.find((p) => p.t === "snapshot") as { chatId: string; rev: number; firstUnseenItemId: string | null };
        assert.equal(snap.chatId, a);
        assert.equal(typeof snap.firstUnseenItemId, "string", "the pre-clear first unseen item id rides the snapshot");
        assert.ok(unreadOf(h, a) === false, "activation clears the flag");

        // R6: op rev == snapshotRev + 1 posts normally and never re-flags.
        const snapshotRev = snap.rev;
        ta.deliver({ sessionId: "s1", update: chunk("agent_message_chunk", " post", "m1") });
        await h.receive({ command: "chat/draft", chatId: a, text: "" });
        const liveOp = h.posts.filter((p) => p.t === "op").at(-1) as { chatId: string; rev: number };
        assert.ok(liveOp && liveOp.chatId === a && liveOp.rev === snapshotRev + 1, "rev == snapshotRev+1 delivers");
        assert.ok(unreadOf(h, a) === false, "a live op never re-flags the focused chat");
      } finally { await disposeAll(h); }
    });

    it("a hidden panel flags even the focused chat (D-09) and unflags nothing else", async () => {
      const h = loadHostPanel();
      try {
        const [a, b] = await twoChats(h); // b focused
        const tb = h.toolsFor(b);
        const opsBefore = h.posts.filter((p) => p.t === "op").length;
        h.setViewVisible(false);
        tb.deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "hidden", "m1") });
        await h.receive({ command: "chat/draft", chatId: b, text: "" });
        assert.equal(h.posts.filter((p) => p.t === "op").length, opsBefore, "nothing delivers while hidden");
        assert.ok(unreadOf(h, b), "the focused chat flags while the panel is hidden");
        assert.ok(unreadOf(h, a) === false, "other chats stay unflagged without mutations");
        h.setViewVisible(true);
      } finally { await disposeAll(h); }
    });
  });

  describe("UI-10 — rapid focus bursts end on the finally focused chat's state", () => {
    it("A→B→A interleaved with an unfocused turn completion converges; neither turn is disturbed", async () => {
      // Both chats run hung prompts; B's resolver settles mid-burst while B
      // is unfocused — a turn-state change that must NOT touch the key.
      const resolvers: Array<(r: { stopReason: "end_turn" }) => void> = [];
      const h = loadHostPanel(() => ({
        prompt: () => new Promise<{ stopReason: "end_turn" }>((resolve) => { resolvers.push(resolve); }),
      }));
      try {
        const a = await startChatted(h); // prompt 0 hung — a running
        const b = await startChatted(h); // prompt 1 hung — b running
        const resolveB = resolvers[1]!;
        h.turnKeys.length = 0;
        const postsBefore = h.posts.length;

        await switchFocus(h, a); // key true (a running)
        assert.equal(h.turnKeys[h.turnKeys.length - 1], true);
        await switchFocus(h, b); // key true (b running)
        await switchFocus(h, a); // key true
        resolveB({ stopReason: "end_turn" }); // b completes while unfocused
        await flushTwice();
        await switchFocus(h, a); // still true — a keeps running, undisturbed
        assert.equal(h.turnKeys[h.turnKeys.length - 1], true);
        await switchFocus(h, b); // b idle now — key false, matching the focused chat
        assert.equal(h.turnKeys[h.turnKeys.length - 1], false);

        const burst = h.posts.slice(postsBefore).map((p) => p.t);
        assert.ok(!burst.includes("chat/stop") && !burst.includes("close/confirm"),
          `no cancel/close side posts during the burst, got: ${burst.join(",")}`);
        // Neither turn was disturbed: a is still running, b settled end_turn.
        assert.equal(h.registry.get(a)!.chat.state().turn.phase, "running");
        assert.equal(h.registry.get(b)!.chat.state().turn.phase, "idle");
        assert.equal(h.toolsFor(a).mock.received.cancel.length, 0, "no session/cancel for the running turn");
      } finally { await disposeAll(h); }
    });
  });

  // --- 05-02 Task 2: §5 gate-3 replay + session-meta ops ---------------------

  describe("interaction replay", () => {
    it("a pending permission card survives webview/ready replay byte-identical to the live push; the request is NOT cancelled (§5 gate 3, PERM-5)", async () => {
      const script = permitOnPrompt(PERMIT_OPTIONS);
      const h = loadHostPanel((getMock) => script.overrides(getMock as never));
      try {
        const chatId = await startChatted(h);
        await waitFor(() => (lastInteractionsPost(h.posts)?.interactions ?? []).length === 1, "live card push");
        const live = lastInteractionsPost(h.posts);
        const liveJson = JSON.stringify(live);
        assert.equal(script.answers.length, 0, "request still pending");

        const before = h.posts.length;
        await h.receive({ command: "webview/ready" });
        const tail = h.posts.slice(before);
        const replayed = lastInteractionsPost(tail) ?? lastInteractionsPost(h.posts);
        assert.ok(tail.some((p) => p.t === "interactions"), "ready replay re-pushes the card set");
        assert.equal(JSON.stringify(replayed), liveJson, "replayed push is byte-identical to the live push");
        assert.equal(script.answers.length, 0, "the reload never cancels the request");
        assert.equal(replayed!.settled!.length, 0, "nothing settled behind the reload");
        const turn = h.posts.filter((p) => p.t === "turn").at(-1) as { phase: string };
        assert.equal(turn.phase, "waiting", "the turn is still waiting on the agent request");
      } finally { await disposeAll(h); }
    });

    it("switch away and back replays the pending card AND frozen answered cards identically (frozen outcome in host state, not DOM)", async () => {
      const script = permitOnPrompt(PERMIT_OPTIONS);
      const h = loadHostPanel((getMock) => script.overrides(getMock as never));
      try {
        const a = await startChatted(h); // chat a, prompt 1 permission pending
        await waitFor(() => (lastInteractionsPost(h.posts)?.interactions ?? []).length === 1, "first card");
        await h.receive({
          command: "chat/permission-answer",
          chatId: a,
          interactionId: lastInteractionsPost(h.posts)!.interactions![0]!.interactionId!,
          optionId: "deny",
        });
        await waitFor(() => script.answers.length === 1, "explicit answer settles");

        await h.receive({ command: "chat/send", chatId: a, text: "two" }); // prompt 2 → new pending card
        await waitFor(() => (lastInteractionsPost(h.posts)?.interactions ?? []).length === 1, "second card pending");
        const settledLive = lastInteractionsPost(h.posts)!.settled!;
        assert.equal(settledLive.length, 1, "frozen answered card retained");
        assert.equal(settledLive[0]!.autoPicked, false);
        assert.equal(settledLive[0]!.chosenOptionId, "deny");

        const b = await startChatted(h); // b focused now
        await switchFocus(h, a);
        const replayed = lastInteractionsPost(h.posts);
        assert.ok(replayed, "switch-back replays the interactions push");
        assert.equal(replayed!.interactions!.length, 1, "pending card replays");
        assert.deepEqual(replayed!.settled, settledLive, "frozen answered card replays with the same outcome — not a re-open card");
        assert.equal(script.answers.length, 1, "replay never re-settles anything");
      } finally { await disposeAll(h); }
    });
  });

  describe("session meta", () => {
    it("available_commands_update before session/new rides pendingUpdates; a late update replaces the whole list; never a timeline row", async () => {
      const h = loadHostPanel();
      try {
        const chatId = await startChat(h); // no session yet
        const ta = h.toolsFor(chatId);

        ta.deliver({
          sessionId: "s1",
          update: { sessionUpdate: "available_commands_update", availableCommands: [{ name: "build", description: "Build it" }] },
        });
        await h.receive({ command: "chat/send", chatId, text: "hi" }); // session/new resolves → drainPending
        await waitFor(
          () => h.posts.some((p) => p.t === "session-meta" && (p as { availableCommands?: unknown }).availableCommands !== undefined),
          "buffered commands to cross the meta boundary",
        );
        const meta = h.posts.filter((p) => p.t === "session-meta").at(-1) as { availableCommands?: { name: string }[] };
        assert.deepEqual(meta.availableCommands, [{ name: "build", description: "Build it" }]);

        // Late update: full-list replacement semantics.
        const opsBefore = h.posts.filter((p) => p.t === "op").length;
        ta.deliver({
          sessionId: "s1",
          update: { sessionUpdate: "available_commands_update", availableCommands: [{ name: "test", description: "Run tests" }] },
        });
        await waitFor(
          () => (h.posts.filter((p) => p.t === "session-meta").at(-1) as { availableCommands?: { name: string }[] }).availableCommands?.[0]?.name === "test",
          "late update to replace the list",
        );
        const replaced = h.posts.filter((p) => p.t === "session-meta").at(-1) as { availableCommands?: { name: string }[] };
        assert.equal(replaced.availableCommands!.length, 1, "replacement, not a merge");

        assert.equal(h.posts.filter((p) => p.t === "op").length, opsBefore, "commands updates never become timeline ops");
        const snapItems = h.registry.get(chatId)!.chat.snapshot().items;
        assert.ok(!snapItems.some((it) => "text" in it && /build|test/.test(it.text ?? "")), "no timeline row for commands");
      } finally { await disposeAll(h); }
    });

    it("configOptions from session/new win over modes (never-both); config_option_update replaces state; unknown current_mode_update ignored; never rows", async () => {
      const h = loadHostPanel(() => ({
        newSession: () => ({
          sessionId: "s1",
          configOptions: [
            { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "a",
              options: [{ value: "a", name: "A" }, { value: "b", name: "B" }] },
            { id: "flag", name: "Flag", type: "boolean", currentValue: true }, // boolean dropped (spec)
          ],
          modes: { currentModeId: "m1", availableModes: [{ id: "m1", name: "M1" }] },
        }),
      }));
      try {
        const chatId = await startChatted(h);
        // Never-both capture rides the show-chat tail (fresh after a ready replay).
        await h.receive({ command: "webview/ready" });
        const view = h.posts.filter((p) => p.t === "view" && p.view === "show-chat").at(-1) as
          { sessionOptions?: { source?: string; options?: { id: string; currentValue: string }[] } };
        assert.equal(view.sessionOptions?.source, "configOptions", "configOptions with a non-empty select wins");
        assert.deepEqual(
          view.sessionOptions!.options!.map((o) => [o.id, o.currentValue]),
          [["mode", "a"]],
          "boolean options dropped; modes ignored",
        );

        const ta = h.toolsFor(chatId);
        // Complete-state replacement via config_option_update.
        const opsBefore = h.posts.filter((p) => p.t === "op").length;
        ta.deliver({
          sessionId: "s1",
          update: { sessionUpdate: "config_option_update", configOptions: [
            { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "b",
              options: [{ value: "a", name: "A" }, { value: "b", name: "B" }] },
          ] },
        });
        await waitFor(
          () => (h.posts.filter((p) => p.t === "session-meta").at(-1) as { sessionOptions?: { options?: { currentValue: string }[] } })
            ?.sessionOptions?.options?.[0]?.currentValue === "b",
          "config_option_update to replace the state",
        );

        // current_mode_update while configOptions are active: ignored gracefully.
        const metaBefore = h.posts.filter((p) => p.t === "session-meta").at(-1);
        ta.deliver({ sessionId: "s1", update: { sessionUpdate: "current_mode_update", currentModeId: "m2" } });
        await flushTwice();
        assert.equal(
          h.posts.filter((p) => p.t === "session-meta").at(-1),
          metaBefore,
          "legacy mode update changes nothing while configOptions are active",
        );
        assert.ok(h.log.some((l) => l.includes("current_mode_update") && l.includes("ignored")), "the ignored update is logged");

        assert.equal(h.posts.filter((p) => p.t === "op").length, opsBefore, "option/mode updates never become timeline ops");
        const snapItems = h.registry.get(chatId)!.chat.snapshot().items;
        assert.ok(!snapItems.some((it) => "text" in it && /mode|config/i.test(it.text ?? "")), "no timeline row for options");
      } finally { await disposeAll(h); }
    });
  });
});
