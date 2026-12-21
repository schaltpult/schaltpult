// Messages refactor 3A, VS Code host: a message raised on the panel's
// MessageCenter reaches the compiled renderer's bar, the dismissal comes back
// as message/dismiss, the host saves it in workspaceState and a restarted host
// does not show the dismissed (key, episode) again. The host is the real
// compiled panel on panelHostHarness; the renderer is the compiled webview
// bundle on the shared fake DOM.
import assert from "node:assert/strict";
import { renderer } from "./support/fakeDom.js";
import { barLine, messageBar } from "./support/messageBarDom.js";
import { loadHostPanel } from "./support/panelHostHarness.js";
import { MESSAGE_DISMISSALS_STORAGE_KEY } from "../src/messages/workspaceDismissals.js";

type Host = ReturnType<typeof loadHostPanel>;

function workspaceState() {
  const values = new Map<string, unknown>();
  return {
    values,
    get: (key: string) => values.get(key),
    update: (key: string, value: unknown) => { values.set(key, structuredClone(value)); },
  };
}

const STALLED = { secondsSinceProgress: 450, thresholdSeconds: 300 };
const SENTENCE = "No agent activity for 450s (inactivity warning after 300s). The agent may still be working — this is not proof of a problem.";
const CHAT = { kind: "chat", chatId: "c" } as const;

const isMessageFrame = (m: Record<string, unknown>): boolean =>
  m.t === "message/set" || m.t === "message/clear" || m.t === "messages";

/** Host posts of the message family go to the renderer; its message intents go back to the host. */
function wire(h: Host, r: ReturnType<typeof renderer>): { pump(): Promise<void> } {
  let delivered = 0;
  let returned = 0;
  return {
    async pump() {
      for (let guard = 0; guard < 5; guard += 1) {
        const frames = h.posts.slice(delivered).filter(isMessageFrame);
        delivered = h.posts.length;
        for (const frame of frames) r.receive(frame);
        const intents = r.sent.slice(returned).filter((m) => typeof m.command === "string" && (m.command as string).startsWith("message/"));
        returned = r.sent.length;
        for (const intent of intents) await h.receive(intent);
        if (frames.length === 0 && intents.length === 0) return;
      }
    },
  };
}

describe("MessageCenter on the VS Code panel host (3A)", () => {
  it("shows a raised message in the renderer bar, saves its dismissal and keeps it away after a host restart", async () => {
    const ws = workspaceState();
    const first = loadHostPanel(undefined, undefined, { workspaceState: ws });
    try {
      const r = renderer(false);
      r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "demo-agent", usage: null });
      const link = wire(first, r);
      await link.pump();
      assert.ok(first.posts.some((m) => m.t === "messages" && Array.isArray(m.list) && m.list.length === 0), "the view is presented with an empty snapshot");
      assert.equal(barLine(r.root), undefined);

      first.panel.messages.raise("turn.stalled", CHAT, STALLED, { episode: 1 });
      await link.pump();
      assert.equal(barLine(r.root)?.text, SENTENCE, "the raised message reaches the bar");

      // The bar's own ✕ sends message/dismiss; the host saves it and withdraws the message.
      const key = "turn.stalled:chat:c";
      const dismiss = messageBar(r.root)!.find((e) => e.dataset.fid === `line:${key}:dismiss`)!;
      dismiss.click();
      await link.pump();
      assert.equal(JSON.stringify(r.sent.filter((m) => m.command === "message/dismiss")), JSON.stringify([{ command: "message/dismiss", key, episode: 1 }]));
      assert.deepEqual(first.panel.messages.snapshot({}), []);
      assert.ok(first.posts.some((m) => m.t === "message/clear" && m.key === key));
      assert.equal(barLine(r.root), undefined);

      await first.panel.flushMessageDismissals();
      const saved = ws.values.get(MESSAGE_DISMISSALS_STORAGE_KEY) as { version: number; dismissals: { key: string; episode: number }[] };
      assert.equal(saved.version, 1);
      assert.deepEqual(saved.dismissals.map((d) => [d.key, d.episode]), [[key, 1]]);
    } finally {
      first.dispose();
    }

    // A restarted host over the same workspaceState.
    const second = loadHostPanel(undefined, undefined, { workspaceState: ws });
    try {
      assert.equal(second.panel.messages.raise("turn.stalled", CHAT, STALLED, { episode: 1 }), undefined, "a dismissed episode stays dismissed");
      assert.equal(second.posts.filter((m) => m.t === "message/set").length, 0);
      assert.ok(second.panel.messages.raise("turn.stalled", CHAT, STALLED, { episode: 2 }), "a new episode shows");
    } finally {
      second.dispose();
    }
  });

  it("sends the snapshot again when the renderer announces itself, so a reload shows what is true", async () => {
    const h = loadHostPanel();
    try {
      h.panel.messages.raise("connection.reconnecting", { kind: "app" });
      h.posts.length = 0;
      await h.receive({ command: "webview/ready" });
      const snapshot = h.posts.filter((m) => m.t === "messages").at(-1) as { list: { key: string; owner: string }[] };
      assert.deepEqual(snapshot.list.map((m) => [m.key, m.owner]), [["connection.reconnecting:app", "host"]]);

      const r = renderer(false);
      r.receive({ t: "view", view: "welcome", catalog: [{ name: "a", displayName: "A" }] });
      for (const post of h.posts.filter(isMessageFrame)) r.receive(post);
      assert.equal(barLine(r.root)?.text, "Reconnecting…");
    } finally {
      h.dispose();
    }
  });

  it("message/action for an unknown message and message/dismiss for a forged key change nothing", async () => {
    const h = loadHostPanel();
    try {
      h.panel.messages.raise("connection.reconnecting", { kind: "app" });
      const before = h.posts.length;
      await h.receive({ command: "message/dismiss", key: "forged" });
      await h.receive({ command: "message/dismiss", key: "connection.reconnecting:app" });
      await h.receive({ command: "message/action", key: "connection.reconnecting:app", actionId: "details" });
      assert.equal(h.panel.messages.snapshot({}).length, 1, "not dismissible, no details to open");
      assert.equal(h.posts.length, before);
    } finally {
      h.dispose();
    }
  });
});

describe("Chat view badge follows current error and warning messages (round 3)", () => {
  it("sets the sidebar view badge from the host message center and clears it at zero", () => {
    const h = loadHostPanel();
    try {
      assert.equal(h.sidebar.badge, undefined, "no badge while quiet");
      h.panel.messages.raise("connection.reconnecting", { kind: "app" });
      assert.equal(h.sidebar.badge, undefined, "an info message does not badge the view");
      const warning = h.panel.messages.raise("turn.stalled", CHAT, STALLED, { episode: 1 });
      assert.ok(warning);
      assert.deepEqual(h.sidebar.badge, { value: 1, tooltip: "Messages: 1 warning" });
      const error = h.panel.messages.raise("agent.crashed", CHAT);
      assert.ok(error);
      assert.deepEqual(h.sidebar.badge, { value: 2, tooltip: "Messages: 1 error, 1 warning" });
      h.panel.messages.clear(error!.key);
      assert.deepEqual(h.sidebar.badge, { value: 1, tooltip: "Messages: 1 warning" });
      h.panel.messages.dismiss(warning!.key, 1);
      assert.equal(h.sidebar.badge, undefined, "0 error + warning clears the badge");
    } finally {
      h.dispose();
    }
  });
});
