// Extracted from ./backgroundVisibility.e2e.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 07-01 Task 1 (PHASE TRACER): the covered-background path on the PRODUCTION
// host composition — loadHostPanel (real panel controller, real registry,
// real aggregates, mock ACP pairs) plus the real overview provider wired the
// way extension.ts wires it (panel.overview port + activateChat). Every case
// asserts transcript content, unread transitions and rpcCount around an
// activation: covered A becomes unread, reopening installs complete A with
// ZERO ACP calls, and overview lifetime transitions never close agents.

import assert from "node:assert/strict";
import { loadHostPanel, startChatted, activateChat, flushTwice, type HostHarness } from "./support/panelHostHarness.js";
import type { OverviewSnapshot } from "../src/agentOverview/contract.js";

const chunk = (kind: "agent_message_chunk", text: string, id: string) => ({
  sessionUpdate: kind,
  messageId: id,
  content: { type: "text" as const, text },
});

// --- real overview provider over the real panel (extension.ts shape) -------

type ProviderModule = typeof import("../src/agentOverview/provider.js");

function loadProviderModule(): ProviderModule {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const Module = require("node:module") as {
    _load: (this: unknown, request: string, ...rest: unknown[]) => unknown;
  };
  const origLoad = Module._load;
  Module._load = function (this: unknown, request: string, ...rest: unknown[]) {
    if (request === "vscode") {
      return { Uri: { joinPath: () => ({ toString: () => "" }) } };
    }
    return origLoad.apply(this, [request, ...rest] as never);
  } as typeof Module._load;
  try {
    const path = require.resolve("../src/agentOverview/provider.js");
    delete require.cache[path as keyof typeof require.cache];
    return require(path) as ProviderModule;
  } finally {
    Module._load = origLoad;
  }
}

/** One fake WebviewView with ITS OWN listener sets — the recreation case
 * needs two live documents at once (old + replacement). */
function fakeView() {
  const posts: Record<string, unknown>[] = [];
  const disposeCbs: Array<() => void> = [];
  const visibilityCbs: Array<() => void> = [];
  let receive: (raw: unknown) => void = () => {};
  const view = {
    webview: {
      options: undefined as unknown,
      html: "",
      asWebviewUri: () => ({ toString: () => "" }),
      postMessage: async (m: Record<string, unknown>) => {
        posts.push(m);
        return true;
      },
      onDidReceiveMessage: (cb: (raw: unknown) => void) => {
        receive = cb;
        return { dispose: () => undefined };
      },
    },
    visible: true,
    description: "",
    onDidDispose: (cb: () => void) => {
      disposeCbs.push(cb);
      return { dispose: () => undefined };
    },
    onDidChangeVisibility: (cb: () => void) => {
      visibilityCbs.push(cb);
      return { dispose: () => undefined };
    },
  };
  return {
    view,
    posts,
    receive: (raw: unknown) => receive(raw),
    fireDispose: () => {
      for (const cb of [...disposeCbs]) cb();
    },
    setVisible: (visible: boolean) => {
      view.visible = visible;
      for (const cb of [...visibilityCbs]) cb();
    },
  };
}

const token = () =>
  ({ isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => undefined }) }) as never;

function wireOverview(h: HostHarness) {
  const localUi: boolean[] = [];
  const handle = loadProviderModule().createOverviewProvider({
    extensionUri: { toString: () => "file:///ext" } as never,
    subscribe: (cb) => h.panel.overview.subscribe(cb),
    snapshot: () => h.panel.overview.snapshot(),
    openChatIds: () => h.panel.overview.openChatIds(),
    restartOfferedChatIds: () => h.panel.overview.restartOfferedChatIds(),
    activate: (chatId) => {
      h.panel.activateChat(chatId, "overview");
    },
    actions: {
      start: () => undefined,
      find: () => undefined,
      nextInput: () => undefined,
      rename: () => undefined,
      cancelTurn: () => undefined,
      restartRequest: () => undefined,
      closeRequest: () => undefined,
      closeConfirm: () => undefined,
      closeCancel: () => undefined,
    },
    setLocalUiOpen: (open) => localUi.push(open),
    log: () => undefined,
  });
  const fake = fakeView();
  handle.provider.resolveWebviewView(fake.view as never, { state: {} }, token());
  return { fake, localUi, handle };
}

const snapshotsOf = (fake: ReturnType<typeof fakeView>): OverviewSnapshot[] =>
  fake.posts.filter((p) => p.t === "overview").map((p) => p.snapshot as OverviewSnapshot);

const cardOf = (h: HostHarness, chatId: string) =>
  h.panel.overview.snapshot().cards.find((c) => c.chatId === chatId);

const timelineText = (h: HostHarness, chatId: string): string =>
  (h.registry.get(chatId)!.chat.snapshot().items as { text?: unknown }[])
    .map((i) => (typeof i.text === "string" ? i.text : ""))
    .join("\n");

describe("background visibility", () => {

  it("a consent overlay covering the selected conversation takes the same unread path (BGND-01)", async () => {
    let consented = true;
    const h = loadHostPanel(undefined, undefined, {
      consent: {
        has: () => consented,
        grant: () => {
          consented = true;
        },
        flush: () => Promise.resolve(),
      },
    });
    const chatId = await startChatted(h);
    const { fake } = wireOverview(h);

    consented = false;
    h.panel.requestConsent("nobs"); // beginChat → consent cover over the focused chat
    await flushTwice();
    const postsAtCover = h.posts.length;

    h.toolsFor(chatId).deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "under consent", "p7") });
    await flushTwice();

    assert.equal(h.posts.length, postsAtCover, "no live delivery under the cover");
    assert.equal(cardOf(h, chatId)!.unread, true);
    assert.ok(h.registry.get(chatId) !== undefined, "the covered agent was never closed");

    await activateChat(h, chatId);
    assert.match(timelineText(h, chatId), /under consent/);
    assert.equal(cardOf(h, chatId)!.unread, false);
    assert.ok(snapshotsOf(fake).length > 0);
  });
});
