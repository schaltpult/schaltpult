// Compiled-panel host tests: catalog invalidation and auth-return navigation.
import assert from "node:assert/strict";
import { noopLog } from "../src/util/log.js";
import { createChatRegistry } from "../src/chat/chatRegistry.js";
import { fixturePanelService } from "./support/chatServiceFixture.js";
import { flushTwice } from "./support/panelHostHarness.js";
import { hostDepsStub, registryStub } from "./support/panelStubs.js";
import { createVscodeApi, withCompiledPanelModule } from "./support/vscodeStub.js";

// --- Compiled-panel harness for the D-12 catalog invalidation cases (AGT-06).
// Compiled-panel harness for the D-12 catalog invalidation cases: the shared
// panel loader with a mutable catalog and the returned panel handle.
function loadPanelWithMutableCatalog(): {
  posts: Record<string, unknown>[];
  setCatalog(names: string[]): void;
  onAgentsConfigChanged(): void;
  receive(msg: Record<string, unknown>): Promise<void>;
} {
  const posts: Record<string, unknown>[] = [];
  let entries: {
    name: string;
    agentDefinition: { command: string; args?: string[] };
  }[] = [{ name: "demo-agent", agentDefinition: { command: "demo-agent", args: ["--acp"] } }];
  let receive: (raw: unknown) => void = () => {};
  const webview = {
    options: undefined,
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
  };
  const providers = new Map<string, { resolveWebviewView(v: unknown): void }>();
  const vscodeApi = createVscodeApi({
    Uri: { joinPath: () => ({ toString: () => "" }) },
    window: {
      registerWebviewViewProvider: (
        id: string,
        p: { resolveWebviewView(v: unknown): void },
      ) => {
        providers.set(id, p);
        return { dispose: () => undefined };
      },
    },
  });
  const context = {
    subscriptions: [] as unknown[],
    extensionUri: {},
    workspaceState: new Map(),
  };
  const handle = withCompiledPanelModule<{ onAgentsConfigChanged(): void }>({ api: vscodeApi }, (panelModule) =>
    panelModule.createPanel(context, {
        registry: registryStub(),
        ...fixturePanelService({
          registry: registryStub(),
          catalog: () => entries,
          consent: { has: () => true, grant: () => {}, revoke: () => {}, flush: () => Promise.resolve() },
          resolveCwd: async () => ({ dir: "/w" }),
          createHostDeps: () => hostDepsStub(),
          log: noopLog,
        }),
        catalog: () => entries,
        consent: { has: () => true, grant: () => {}, revoke: () => {}, flush: () => Promise.resolve() },
        setTurnInProgress: () => {},
        confirm: { confirm: async () => false },
        log: noopLog,
      }) as { onAgentsConfigChanged(): void },
  );
  const provider = providers.get("schaltpult.chat.view")!;
  provider.resolveWebviewView({
    webview,
    onDidDispose: () => ({ dispose: () => undefined }),
    onDidChangeVisibility: () => ({ dispose: () => undefined }),
  });
  return {
    posts,
    setCatalog: (names) => {
      entries = names.map((n) => ({
        name: n,
        agentDefinition: { command: n, args: [] },
      }));
    },
    onAgentsConfigChanged: () => handle?.onAgentsConfigChanged(),
    receive: async (msg) => {
      receive(msg);
      await flushTwice();
    },
  };
}

describe("panel", () => {
  describe("catalog invalidation on schaltpult.agents change (AGT-06, D-12)", () => {

    it("the tracked welcome snapshot is refreshed: a later webview reload replays the new catalog, not the stale one", async () => {
      const h = loadPanelWithMutableCatalog();
      await h.receive({ command: "webview/ready" });
      const stale = h.posts.filter((p) => p.t !== "messages").at(-1) as { catalog?: { name: string }[] };
      assert.deepEqual(
        stale.catalog!.map((e) => e.name),
        ["demo-agent"],
        "pre-change replay shows the old catalog",
      );
      h.setCatalog(["demo-agent", "hand-added"]);
      h.onAgentsConfigChanged();
      await h.receive({ command: "webview/ready" });
      const replayed = h.posts.filter((p) => p.t !== "messages").at(-1) as {
        t?: string;
        view?: string;
        catalog?: { name: string }[];
      };
      assert.equal(replayed.t, "view");
      assert.equal(replayed.view, "welcome");
      assert.deepEqual(
        replayed.catalog!.map((e) => e.name),
        ["demo-agent", "hand-added"],
        "reload after the push shows the fresh catalog — no staleness window",
      );
    });
  });
});

describe("panel auth-return navigation (U01)", () => {
  function loadPanelWithAuth() {
    const posts: Record<string, unknown>[] = [];
    const revealed: string[] = [];
    let receive: (raw: unknown) => void = () => {};
    const webview = {
      options: undefined,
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
    };
    const providers = new Map<string, { resolveWebviewView(v: unknown): void }>();
    const vscodeApi = createVscodeApi({
      Uri: { joinPath: () => ({ toString: () => "" }) },
      window: {
        registerWebviewViewProvider: (id: string, p: { resolveWebviewView(v: unknown): void }) => {
          providers.set(id, p);
          return { dispose: () => undefined };
        },
      },
    });
    // Real registry with provisional aggregates — the same inert pattern as
    // the auth retirement regression fixture (no process, no connection).
    const registry = createChatRegistry(() => undefined);
    const registerChat = (id: string) => {
      registry.register({
        chatId: id, agentName: "test", cwd: "/ws", agentDefinition: { command: "test" },
        deps: {
          emit: () => {}, onStateChange: () => {}, log: noopLog, isAuthIntent: () => true,
            isAuthRequired: () => true,
          spawnAgent: () => { throw new Error("unexpected spawn"); },
          createConnection: () => { throw new Error("unexpected connection"); },
          initialize: async () => { throw new Error("unexpected initialize"); },
        },
      });
    };
    registerChat("c");
    registerChat("d");
    const authStub = {
      notifyRpcError: () => {}, selectMethod: () => {}, cancel: () => {}, retire: () => {},
      state: () => "terminal-waiting" as const,
      describe: (id: string) => (id === "c" ? { state: "terminal-waiting" as const, methodIds: ["m1"] } : undefined),
    };
    const context = {
      subscriptions: [] as unknown[],
      extensionUri: { toString: () => "" },
      workspaceState: new Map(),
    };
    const panel = withCompiledPanelModule<{ activateChat(id: string, origin: string): void }>(
      { api: vscodeApi },
      (panelModule) => panelModule.createPanel(context, {
        registry,
        ...fixturePanelService({
          registry,
          catalog: () => [],
          consent: { has: () => true, grant: () => {}, revoke: () => {}, flush: () => Promise.resolve() },
          resolveCwd: async () => ({ dir: "/w" }),
          createHostDeps: () => hostDepsStub(),
          log: noopLog,
        }),
        catalog: () => [],
        consent: { has: () => true, grant: () => {}, revoke: () => {}, flush: () => Promise.resolve() },
        setTurnInProgress: () => {},
        confirm: { confirm: async () => false },
        log: noopLog,
        auth: authStub,
        revealPanel: () => revealed.push("panel"),
      }) as { activateChat(id: string, origin: string): void },
    );
    const provider = providers.get("schaltpult.chat.view")!;
    provider.resolveWebviewView({
      webview,
      onDidDispose: () => ({ dispose: () => undefined }),
      onDidChangeVisibility: () => ({ dispose: () => undefined }),
    });
    return {
      posts,
      revealed,
      panel,
      receive: async (msg: Record<string, unknown>) => {
        receive(msg);
        await flushTwice();
      },
    };
  }

  it("chat/auth-return focuses the owning chat and reveals the panel through the host seam", async () => {
    const h = loadPanelWithAuth();
    h.panel.activateChat("c", "panel"); // the auth card's owning chat is focused
    await flushTwice();
    await h.receive({ command: "chat/auth-return", chatId: "c" });
    assert.deepEqual(h.revealed, ["panel"], "existing panel-reveal path invoked");
    const views = h.posts.filter((p) => p.t === "view" && p.view === "show-chat");
    assert.equal(views[views.length - 1].chatId, "c", "return targets the owning conversation");
  });
});
