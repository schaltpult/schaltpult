// 28-07 (FIX-16, T-28-09): host-side recovery authority over chat/send.
//
// The renderer's recovery projection is presentation, never authorization: a
// valid-shape send for a chat whose CURRENT host binding names a non-none
// recovery is refused before the draft clear, attachment resolution,
// telemetry, queue insertion or prompt submission. The refusal preserves the
// text draft and the attachment chips, and posts no prompt-error.
//
// Harness discipline: the real compiled panel + real registry/aggregates over
// per-chat mock ACP agents (panelHostHarness). Every fixture closes the chats
// it started and resolves its deferred turns in cleanup — a pending turn must
// never outlive the test.

import assert from "node:assert/strict";
import { RequestError, type InitializeResponse } from "@agentclientprotocol/sdk/unstable";
import {
  activateChat,
  loadHostPanel,
  startChat,
  waitFor,
  type HostHarness,
} from "./support/panelHostHarness.js";
import { DEFAULT_INITIALIZE_RESPONSE, type MockAgentOverrides } from "./mocks/agent.js";

type ViewPost = { t: "view"; view: string; chatId: string; draft: string | null };
type AttachmentsPost = {
  t: "chat-attachments";
  chatId: string;
  attachments: { id: string; name: string }[];
  notices?: { id: string }[];
};
type PromptErrorPost = { t: "prompt-error"; chatId: string };
type RecoveryPost = {
  t: "recovery";
  chatId: string;
  kind: string;
  retryable?: boolean;
  offersNewSession?: boolean;
  agentDisplayName?: string;
  cwd?: string;
};
type QueuedPost = { t: "queued-prompts"; chatId: string; count: number; items: { preview: string }[] };

const LOAD_CAPS: InitializeResponse = {
  ...DEFAULT_INITIALIZE_RESPONSE,
  agentCapabilities: { loadSession: true },
};

/** The host's recovery projection as the renderer last received it. */
function recoveryKind(h: HostHarness, chatId: string): string {
  return lastRecovery(h, chatId)?.kind ?? "none";
}

function lastRecovery(h: HostHarness, chatId: string): RecoveryPost | undefined {
  const posts = h.posts.filter(
    (p): p is RecoveryPost => p.t === "recovery" && (p as RecoveryPost).chatId === chatId,
  );
  return posts[posts.length - 1];
}

/** The host's own draft/chip facts, read through the production presentation
 * path (presentChat) — never through a test-only accessor. */
async function presented(
  h: HostHarness,
  chatId: string,
): Promise<{ draft: string | null; chips: string[] }> {
  await activateChat(h, chatId);
  const view = [...h.posts]
    .reverse()
    .find((p): p is ViewPost => p.t === "view" && p.view === "show-chat" && (p as ViewPost).chatId === chatId)!;
  const att = [...h.posts]
    .reverse()
    .find((p): p is AttachmentsPost => p.t === "chat-attachments" && (p as AttachmentsPost).chatId === chatId)!;
  assert.ok(view, "the chat view is the production read of the draft");
  assert.ok(att, "the attachments push is the production read of the chips");
  return { draft: view.draft, chips: att.attachments.map((a) => a.id) };
}

/** Downstream-effect counters: every one of them must stay unchanged across a
 * recovery-blocked send. */
function effects(h: HostHarness, chatId: string, telemetry: string[]) {
  return {
    prompts: h.toolsFor(chatId).mock.received.prompt.length,
    rpc: h.rpcCount(),
    queued: h.registry.get(chatId)!.chat.queuedProjection().count,
    promptErrors: h.posts.filter(
      (p): p is PromptErrorPost => p.t === "prompt-error" && (p as PromptErrorPost).chatId === chatId,
    ).length,
    attachmentPushes: h.posts.filter(
      (p): p is AttachmentsPost => p.t === "chat-attachments" && (p as AttachmentsPost).chatId === chatId,
    ).length,
    telemetry: telemetry.length,
  };
}

type Fixture = {
  h: HostHarness;
  chatId: string;
  telemetry: string[];
};

function createFixture(overrides: () => MockAgentOverrides = () => ({})): Fixture {
  const telemetry: string[] = [];
  const h = loadHostPanel(overrides, undefined, {
    pickAttachments: async () => [{ fsPath: "/w/kept.txt" }],
    telemetry: {
      event: (name) => telemetry.push(name),
      error: () => telemetry.push("error"),
    },
  });
  return { h, chatId: "", telemetry };
}

/** Seeds the drafts a blocked send must preserve: a text draft that is NOT
 * the forced intent's text (so a consumed draft is observable) plus one chip. */
async function seedDrafts(f: Fixture, draft: string): Promise<string> {
  await f.h.receive({ command: "chat/draft", chatId: f.chatId, text: draft });
  await f.h.receive({ command: "chat/attach", chatId: f.chatId });
  const att = [...f.h.posts]
    .reverse()
    .find((p): p is AttachmentsPost => p.t === "chat-attachments" && (p as AttachmentsPost).chatId === f.chatId)!;
  assert.ok(att, "the picker produced an attachments push");
  assert.equal(att.attachments.length, 1, "one seeded chip");
  return att.attachments[0]!.id;
}

/** Closes every chat the fixture started before dropping the subscriptions. */
async function disposeFixture(h: HostHarness, chatIds: readonly string[]): Promise<void> {
  for (const chatId of chatIds) {
    if (h.registry.get(chatId) === undefined) continue;
    await h.registry.close(chatId);
  }
  h.dispose();
}

async function establish(f: Fixture): Promise<void> {
  await f.h.receive({ command: "chat/send", chatId: f.chatId, text: "turn one" });
  await waitFor(() => f.h.toolsFor(f.chatId).mock.received.prompt.at(-1));
}

const reconnect = async (f: Fixture): Promise<void> => {
  await establish(f);
  await f.h.registry.get(f.chatId)!.chat.reconnect();
};

/** Every current recovery kind, driven through its production path. */
type Variant = {
  name: string;
  kind: string;
  overrides: () => MockAgentOverrides;
  trigger: (f: Fixture) => Promise<void>;
};

const VARIANTS: Variant[] = [
  {
    name: "unsupported (no restore capability on the new connection)",
    kind: "unsupported",
    overrides: () => ({}),
    trigger: reconnect,
  },
  {
    name: "gone (session/load answers -32002 for the previous session)",
    kind: "gone",
    overrides: () => ({
      initialize: LOAD_CAPS,
      loadSession: () => {
        throw new RequestError(-32002, "Resource not found", { sessionId: "s1" });
      },
    }),
    trigger: reconnect,
  },
  {
    name: "restore-failed (session/load fails with an ordinary error)",
    kind: "restore-failed",
    overrides: () => ({
      initialize: LOAD_CAPS,
      loadSession: () => {
        throw new Error("first restore attempt failed");
      },
    }),
    trigger: reconnect,
  },
  {
    name: "open-failed (the first-send session creation fails)",
    kind: "open-failed",
    overrides: () => ({
      newSession: () => {
        throw new Error("session creation exploded");
      },
    }),
    trigger: async (f) => {
      await f.h.receive({ command: "chat/send", chatId: f.chatId, text: "turn one" });
    },
  },
];

describe("28-07 (FIX-16) host recovery gate on chat/send", () => {
  for (const variant of VARIANTS) {
    it(`a forced send while the host binding names ${variant.name} is inert and keeps drafts`, async () => {
      const f = createFixture(variant.overrides);
      try {
        f.chatId = await startChat(f.h);
        await variant.trigger(f);
        await waitFor(() => (recoveryKind(f.h, f.chatId) === variant.kind ? true : undefined));
        assert.equal(
          f.h.registry.get(f.chatId)!.chat.state().binding.state,
          "failed-open",
          "the host binding — not the renderer — is the recovery truth",
        );

        const chipId = await seedDrafts(f, "kept draft");
        const beforeDrafts = await presented(f.h, f.chatId);
        const cardBefore = lastRecovery(f.h, f.chatId);
        assert.ok(cardBefore, "the recovery card is current");
        assert.equal(cardBefore.cwd, "/w", "the card keeps the host's explanation context");
        const before = effects(f.h, f.chatId, f.telemetry);

        // Forced valid-shape send: the renderer's projection is irrelevant.
        await f.h.receive({
          command: "chat/send",
          chatId: f.chatId,
          text: "forced send",
          attachmentIds: [chipId],
        });

        assert.deepEqual(effects(f.h, f.chatId, f.telemetry), before,
          "no prompt, RPC, queue item, prompt-error, attachment push or telemetry event");
        assert.deepEqual(await presented(f.h, f.chatId), beforeDrafts,
          "text draft and attachment chips are byte-identical after the refused send");
        assert.deepEqual(lastRecovery(f.h, f.chatId), cardBefore,
          "the recovery card, its explanation and its explicit choices stay intact");
      } finally {
        await disposeFixture(f.h, [f.chatId]);
      }
    });
  }

  it("a stale renderer's pre-send draft clear cannot consume the host draft while recovery is active", async () => {
    const f = createFixture();
    try {
      f.chatId = await startChat(f.h);
      await reconnect(f);
      await waitFor(() => (recoveryKind(f.h, f.chatId) === "unsupported" ? true : undefined));
      const chipId = await seedDrafts(f, "kept draft");
      const beforeDrafts = await presented(f.h, f.chatId);
      const before = effects(f.h, f.chatId, f.telemetry);

      // The stale composer has not applied recoveryBlocked yet: its send()
      // clears the host draft, then the host refuses the forced send. The
      // host must retain the draft rather than letting the clear consume it.
      await f.h.receive({ command: "chat/draft", chatId: f.chatId, text: "" });
      await f.h.receive({
        command: "chat/send",
        chatId: f.chatId,
        text: "forced send",
        attachmentIds: [chipId],
      });

      assert.deepEqual(effects(f.h, f.chatId, f.telemetry), before,
        "no prompt, RPC, queue item, prompt-error, attachment push or telemetry event");
      assert.deepEqual(await presented(f.h, f.chatId), beforeDrafts,
        "the host draft and chips survive the stale clear plus refused send");
    } finally {
      await disposeFixture(f.h, [f.chatId]);
    }
  });

  it("an attachments-only forced send never reaches attachment resolution", async () => {
    const f = createFixture();
    try {
      f.chatId = await startChat(f.h);
      await reconnect(f);
      await waitFor(() => (recoveryKind(f.h, f.chatId) === "unsupported" ? true : undefined));
      const chipId = await seedDrafts(f, "kept draft");
      const before = effects(f.h, f.chatId, f.telemetry);

      // Resolving a forged id would set an "unknown attachment" notice; a
      // vanished id with empty text would take the draft-restore prompt-error
      // corner. Neither may run.
      await f.h.receive({
        command: "chat/send",
        chatId: f.chatId,
        text: "",
        attachmentIds: ["att-forged"],
      });
      assert.deepEqual(effects(f.h, f.chatId, f.telemetry), before,
        "no attachment notice, push, prompt-error or telemetry");
      const att = [...f.h.posts]
        .reverse()
        .find((p): p is AttachmentsPost => p.t === "chat-attachments" && (p as AttachmentsPost).chatId === f.chatId)!;
      assert.equal(att.attachments[0]!.id, chipId, "the real chip is untouched");
      assert.equal(att.notices, undefined, "no resolution notice was produced");
    } finally {
      await disposeFixture(f.h, [f.chatId]);
    }
  });

  it("a recovery-blocked hidden chat cannot be sent to, and never blocks the shown chat", async () => {
    const f = createFixture();
    try {
      const blocked = await startChat(f.h);
      f.chatId = blocked;
      await reconnect(f);
      await waitFor(() => (recoveryKind(f.h, blocked) === "unsupported" ? true : undefined));

      const shown = await startChat(f.h); // a second chat takes the view; `blocked` is hidden
      assert.notEqual(shown, blocked);
      const before = effects(f.h, blocked, f.telemetry);
      // A forged/replayed intent naming the hidden recovery chat is refused
      // before any panel dispatch (the view gate owns the current target) …
      await f.h.receive({ command: "chat/send", chatId: blocked, text: "forced hidden send" });
      assert.deepEqual(effects(f.h, blocked, f.telemetry), before,
        "a hidden chat's recovery still has zero downstream effects");
      assert.ok(
        f.h.log.some((l) => l.includes("rejected webview intent")),
        "the hidden target is a validation reject, never a recovery bypass",
      );

      // … while the shown, recovery-free chat sends normally.
      await f.h.receive({ command: "chat/send", chatId: shown, text: "shown chat send" });
      await waitFor(() => f.h.toolsFor(shown).mock.received.prompt.at(-1));
      assert.equal(f.h.toolsFor(shown).mock.received.prompt.at(-1)!.prompt[0]!.type, "text");
    } finally {
      await disposeFixture(f.h, [f.chatId]);
    }
  });

  it("an explicit retry clears the recovery; the untouched draft and chip then send and queue normally", async () => {
    let loadAttempts = 0;
    let resolveTurn: (() => void) | undefined;
    let promptCalls = 0;
    const f = createFixture(() => ({
      initialize: LOAD_CAPS,
      loadSession: () => {
        loadAttempts += 1;
        if (loadAttempts === 1) throw new Error("first restore attempt failed");
        return {};
      },
      prompt: () => {
        promptCalls += 1;
        if (promptCalls === 1 || promptCalls >= 3) return { stopReason: "end_turn" };
        return new Promise((res) => {
          resolveTurn = () => res({ stopReason: "end_turn" } as never);
        });
      },
    }));
    try {
      f.chatId = await startChat(f.h);
      await reconnect(f);
      await waitFor(() => (recoveryKind(f.h, f.chatId) === "restore-failed" ? true : undefined));
      const chipId = await seedDrafts(f, "kept draft");
      const drafts = await presented(f.h, f.chatId);

      // The renderer's last projection (restore-failed) authorizes nothing;
      // only the host binding does.
      await f.h.receive({
        command: "chat/send",
        chatId: f.chatId,
        text: "forced before retry",
        attachmentIds: [chipId],
      });
      assert.deepEqual(await presented(f.h, f.chatId), drafts, "still refused before the retry");

      // The existing explicit choice: Retry re-runs the SAME restoration.
      await f.h.receive({ command: "recovery/retry", chatId: f.chatId });
      await waitFor(() => (recoveryKind(f.h, f.chatId) === "none" ? true : undefined));
      assert.equal(f.h.registry.get(f.chatId)!.chat.state().binding.state, "established");

      // The untouched draft + chip now send through the normal path.
      await f.h.receive({
        command: "chat/send",
        chatId: f.chatId,
        text: "kept draft",
        attachmentIds: [chipId],
      });
      await waitFor(() => f.h.toolsFor(f.chatId).mock.received.prompt[1]);
      assert.deepEqual(f.h.toolsFor(f.chatId).mock.received.prompt[1]!.prompt, [
        { type: "text", text: "kept draft" },
        { type: "resource_link", uri: "file:///w/kept.txt", name: "kept.txt" },
      ]);

      // Busy-turn queueing is unchanged: a second send enqueues, mints no
      // prompt, and delivers exactly once when the turn settles.
      assert.ok(resolveTurn !== undefined, "the first post-retry prompt is still in flight");
      await f.h.receive({ command: "chat/send", chatId: f.chatId, text: "queued after retry" });
      const queued = [...f.h.posts]
        .reverse()
        .find((p): p is QueuedPost => p.t === "queued-prompts" && (p as QueuedPost).chatId === f.chatId)!;
      assert.equal(queued.count, 1, "the busy send enqueued");
      assert.equal(queued.items[0]!.preview, "queued after retry");
      assert.equal(f.h.toolsFor(f.chatId).mock.received.prompt.length, 2, "no second prompt while busy");
      resolveTurn!();
      await waitFor(() => f.h.toolsFor(f.chatId).mock.received.prompt[2]);
      assert.equal(
        f.h.toolsFor(f.chatId).mock.received.prompt[2]!.prompt[0]!.type,
        "text",
        "the queued item delivered as one session/prompt after the settle",
      );
    } finally {
      resolveTurn?.();
      await disposeFixture(f.h, [f.chatId]);
    }
  });
});
