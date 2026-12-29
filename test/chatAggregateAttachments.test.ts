// CHAT-07: ChatAggregate composition — spawn → transport → initialize →
// chatId-routed updates with sessionId validation, pre-session/new buffering
// drained on id match, honest cancellation, full teardown.

import { cancelCapturedTurn } from "./support/capturedCancel.js";
import { settle, until } from "./support/ticks.js";
import assert from "node:assert";
import {
  RequestError,
  type NewSessionRequest,
  type NewSessionResponse,
  type PromptResponse,
  type SessionUpdate,
} from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import { LaunchAgentDefinitionMissing } from "../src/chat/chatLifecycle.js";
import type { ChatAggregate, OutEnvelope } from "../src/chat/chatTypes.js";
import { PromptAbandonedError } from "../src/chat/promptDelivery.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import type { AttachmentDraft } from "../src/attachments/attachmentDraft.js";
import { AttachmentSendError } from "../src/attachments/blockBuilder.js";
import { isAuthIntent, isAuthRequired } from "../src/util/errors.js";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";
import { connectMockAgent } from "./support/agentFixtures.js";
import { manualPresentationPorts } from "./support/manualPresentationPorts.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import type { TurnHealth } from "../src/host/turnWatchdog.js";
import { createChatViewPresenter, createSnapshotDelivery } from "../src/presentation/chatViewPresenter.js";
import { inertWatchdog } from "./support/watchdogFixture.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { createRecordingLog, type RecordingLog } from "./support/recordingLog.js";
import { recordingOwner, type SettlementRecords } from "./support/submissionOwner.js";
import { PNG_1X1 as PNG_A } from "./support/png.js";
import { agentDefinition, chunk, makeFixture } from "./support/chatAggregateFixture.js";

// 09.1-02 (ATT-01-PI): pasted-image lifecycle parity + timeline echo at the
// aggregate layer — image blocks on the owning frame, sanitized names in the
// echo, withdrawal with the text on failure, zero cross-chat delivery.
describe("ChatAggregate pasted-image matrix (09.1-02)", () => {
  const imageDraft = (id: string, name: string, bytes: Buffer): AttachmentDraft => ({
    id,
    name,
    size: bytes.length,
    kind: "image",
    mimeType: "image/png",
    bytes: new Uint8Array(bytes),
  });
  const imageMock = (prompt?: () => Promise<PromptResponse>) =>
    createMockAgent({
      ...(prompt !== undefined ? { prompt } : {}),
      initialize: {
        ...DEFAULT_INITIALIZE_RESPONSE,
        agentCapabilities: { promptCapabilities: { image: true } },
      },
    });

  it("the echo row's attachment summary lists the pasted-image name; a definite failure withdraws it (T-9.1-09)", async () => {
    // Accepted send: the echo carries the sanitized display name only.
    const f1 = makeFixture(imageMock());
    try {
      await f1.chat.start();
      await f1.chat.prompt("see this", [imageDraft("att-i1", "pasted-image-1.png", PNG_A)]);
      const user = f1.chat.snapshot().items.find((i) => i.type === "user") as
        { text: string; attachments?: { name: string; kind: string; image?: unknown; preview?: { src: string } }[] } | undefined;
      assert.ok(user, "echo row present");
      // 16-05 (G-16-1): an image echo carries the host-validated preview —
      // base64 appears ONLY inside the validated data: URI, never as a raw
      // bytes field, and the input entry is never persisted.
      const entry = user!.attachments?.[0]!;
      assert.equal(entry.name, "pasted-image-1.png");
      assert.equal(entry.kind, "image");
      assert.equal(entry.image, undefined, "raw base64 input never persisted");
      assert.equal(entry.preview?.src, `data:image/png;base64,${PNG_A.toString("base64")}`);
      const echoText = JSON.stringify(f1.envelopes);
      assert.ok(echoText.includes("pasted-image-1.png"), "echo envelope carries the pasted name");
      assert.ok(!echoText.includes('"image":{"data"'), "no raw image-input field in the echo");
    } finally {
      await f1.chat.close();
    }

    // Definite failure: the echo (text + attachment labels) is withdrawn.
    const f2 = makeFixture(imageMock(async () => { throw new RequestError(-32602, "agent refused the prompt"); }));
    try {
      await f2.chat.start();
      await assert.rejects(f2.chat.prompt("never", [imageDraft("att-i1", "pasted-image-2.png", PNG_A)]));
      assert.ok(!f2.chat.snapshot().items.some((i) => i.type === "user"), "no user row survives");
      assert.ok(
        f2.envelopes.some((e) => e.op.kind === "remove" && e.op.id.startsWith("user-")),
        "withdrawal removes the echo including its attachment summary",
      );
    } finally {
      await f2.chat.close();
    }
  });

  it("16-05: image drafts echo a validated preview; non-image client drafts stay label-only (G-16-1)", async () => {
    const clientImage: AttachmentDraft = {
      id: "att-c1", name: "picked.png", size: PNG_A.length, kind: "image",
      bytes: new Uint8Array(PNG_A), mimeType: "image/png",
    };
    const clientFile: AttachmentDraft = {
      id: "att-c2", name: "notes.txt", size: 4, kind: "file",
      bytes: new Uint8Array([0x61, 0x62, 0x63, 0x64]),
    };
    const f = makeFixture(createMockAgent({
      initialize: {
        ...DEFAULT_INITIALIZE_RESPONSE,
        agentCapabilities: { promptCapabilities: { embeddedContext: true, image: true } },
      },
    }));
    try {
      await f.chat.start();
      await f.chat.prompt("mixed", [clientImage, clientFile]);
      const user = f.chat.snapshot().items.find((i) => i.type === "user") as
        { attachments?: { name: string; kind: string; preview?: { src: string } }[] } | undefined;
      assert.ok(user, "echo row present");
      assert.equal(user!.attachments?.[0]?.name, "picked.png");
      assert.equal(user!.attachments?.[0]?.preview?.src, `data:image/png;base64,${PNG_A.toString("base64")}`);
      assert.deepEqual(user!.attachments?.[1], { name: "notes.txt", kind: "file" }, "file draft stays label-only");
    } finally {
      await f.chat.close();
    }
  });

  // 42-02 (CONF-03): every establishment resolves the current effective
  // agent definition through the seam; a missing answer never spawns.
  describe("current agent definition resolution", () => {
    it("establish consults the resolver and agentDefinition() reports the launched agent definition, not the captured one", async () => {
      const next: AgentDefinition = { command: "edited", args: ["--new"] };
      const f = makeFixture(createMockAgent(), { resolveLaunchAgentDefinition: () => ({ kind: "available", agentDefinition: next }) });
      try {
        await f.chat.start();
        assert.deepEqual(f.spawns, [next], "the resolved agentDefinition reached spawnAgent");
        assert.deepEqual(f.chat.agentDefinition(), next, "agentDefinition() reports the running agentDefinition");
        assert.equal(f.chat.state().lifecycle.phase, "ready");
      } finally {
        await f.chat.dispose();
      }
    });

    it("a missing resolution refuses establishment with LaunchAgentDefinitionMissing and spawns nothing", async () => {
      const f = makeFixture(createMockAgent(), {
        resolveLaunchAgentDefinition: () => ({ kind: "missing", reason: 'agentDefinition "demo-agent" was removed' }),
      });
      try {
        await assert.rejects(f.chat.start(), (error: unknown) =>
          error instanceof LaunchAgentDefinitionMissing && /demo-agent/.test(error.reason));
        assert.deepEqual(f.spawns, [], "zero spawns");
        assert.deepEqual(f.chat.agentDefinition(), agentDefinition, "no running agentDefinition is claimed");
      } finally {
        await f.chat.dispose();
      }
    });

    it("no resolver keeps the captured agent definition (existing behaviour)", async () => {
      const f = makeFixture();
      try {
        await f.chat.start();
        assert.deepEqual(f.spawns, [agentDefinition]);
        assert.deepEqual(f.chat.agentDefinition(), agentDefinition);
      } finally {
        await f.chat.dispose();
      }
    });
  });
});

// 09-03 (ATT-01): send-path gating at the single send site.
describe("ChatAggregate prompt attachments (09-03)", () => {
  const file: AttachmentDraft = { id: "att-1", name: "a.txt", size: 7, kind: "file", bytes: new TextEncoder().encode("content") };
  const fixtureWith = (embeddedContext: boolean) => makeFixture(createMockAgent({
    initialize: { ...DEFAULT_INITIALIZE_RESPONSE, agentCapabilities: { promptCapabilities: { embeddedContext } } },
  }));

  it("embeds a text file when embeddedContext is advertised", async () => {
    const f = fixtureWith(true);
    await f.chat.start();
    await f.chat.prompt("look", [file]);
    assert.deepEqual(f.mock.received.prompt.at(-1)!.prompt, [
      { type: "text", text: "look" },
      { type: "resource", resource: { uri: "attachment://att-1/a.txt", text: "content" } },
    ]);
  });

  it("a file the agent cannot take rejects with AttachmentSendError and sends no frame", async () => {
    const f = fixtureWith(false);
    await f.chat.start();
    await assert.rejects(
      f.chat.prompt("look", [file]),
      (error: unknown) =>
        error instanceof AttachmentSendError &&
        error.failures.length === 1 &&
        error.failures[0]!.name === "a.txt" &&
        /does not support file attachments/.test(error.failures[0]!.reason),
    );
    assert.equal(f.mock.received.sessionNew.length, 0, "no session/new frame for the aborted turn");
    assert.equal(f.mock.received.prompt.length, 0, "no prompt frame for the aborted turn");
    assert.equal(f.states.at(-1)!.turn, "idle", "no turn was started");
  });
});

// 09-04 Task 1 (CHAT-07): two-chat matrix — an attachment-bearing prompt in
// chat A while chat B holds its own session/turn produces zero
// cross-delivery; session-id checks route updates only to the owning chat.
describe("ChatAggregate two-chat attachment matrix (09-04)", () => {
  it("attachment prompts in A while B streams: zero cross-delivery, echoes and frames stay owned", async () => {
    let resolvePrompt!: (v: PromptResponse) => void;
    const pending = new Promise<PromptResponse>((res) => { resolvePrompt = res; });
    // Separate mock agents per chat: the mock routes notifications to its
    // single connected client, so two chats model two real agent processes.
    let resolvePromptB!: (v: PromptResponse) => void;
    const pendingB = new Promise<PromptResponse>((res) => { resolvePromptB = res; });
    const fa = makeFixture(createMockAgent({
      initialize: { ...DEFAULT_INITIALIZE_RESPONSE, agentCapabilities: { promptCapabilities: { embeddedContext: true } } },
      prompt: () => pending,
    }));
    const fb = makeFixture(createMockAgent({ prompt: () => pendingB }));
    try {
      await fa.chat.start();
      await fb.chat.start();

      const sendA = fa.chat.prompt("for a", [
        { id: "att-1", name: "a.txt", size: 1, kind: "file", bytes: new Uint8Array([0x61]) },
      ]);
      await settle();
      // B's turn runs (pending prompt) while A's attachment prompt is pending.
      const sendB = fb.chat.prompt("for b");
      await settle();
      // Each agent streams: its owning session's content, plus a wrong-session
      // chunk that the sessionId check must discard.
      fa.mock.emitSessionUpdate("s1", chunk("from a "));
      fa.mock.emitSessionUpdate("wrong-a", chunk("from b "));
      fb.mock.emitSessionUpdate("s1", chunk("from b "));
      fb.mock.emitSessionUpdate("wrong-b", chunk("from a "));
      await settle();
      resolvePrompt({ stopReason: "end_turn" });
      resolvePromptB({ stopReason: "end_turn" });
      await sendA;
      await sendB;

      const aText = JSON.stringify(fa.envelopes);
      const bText = JSON.stringify(fb.envelopes);
      assert.ok(aText.includes("from a "), "A receives its own stream");
      assert.ok(!aText.includes("from b "), "A never receives B's stream");
      assert.ok(bText.includes("from b "), "B receives its own stream");
      assert.ok(!bText.includes("from a "), "B never receives A's stream");
      assert.ok(aText.includes("a.txt"), "A's echo carries its attachment label");
      assert.ok(!bText.includes("a.txt"), "A's attachment echo never lands in B");

      assert.strictEqual(fa.mock.received.sessionNew.length, 1, "one session per chat");
      assert.strictEqual(fb.mock.received.sessionNew.length, 1, "one session per chat");
      const frame = fa.mock.received.prompt.find(
        (p) => Array.isArray(p.prompt) && p.prompt.some((b) => b.type === "resource"),
      )!;
      assert.ok(frame, "the attachment frame exists");
      assert.strictEqual((frame.prompt[0] as { text: string }).text, "for a");
      assert.strictEqual((frame.prompt.find((p) => p.type === "resource") as { resource: { uri: string } }).resource.uri, "attachment://att-1/a.txt");
    } finally {
      resolvePrompt({ stopReason: "cancelled" });
      resolvePromptB({ stopReason: "cancelled" });
      await fa.chat.dispose();
      await fb.chat.dispose();
    }
  });
});
