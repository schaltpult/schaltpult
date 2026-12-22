// The agent's account: `auth/status`, `auth/status_update` and logout on a chat, the
// sign-in card it offers in both hosts, the menu, the launch review and log redaction.

import assert from "node:assert/strict";
import { join } from "node:path";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregate, ChatHooks } from "../src/chat/chatTypes.js";
import { signOutChat } from "../src/application/chatCommands.js";
import { createAuthController, type AuthChatHandle } from "../src/connection/authController.js";
import type { AuthTerminal, TerminalLaunch } from "../src/connection/authFlow.js";
import { authAccountView, parseAuthStatus } from "../src/connection/authStatus.js";
import { mapPeerCapabilities } from "../src/connection/connection.js";
import type { AuthMethodView, PeerCapabilities } from "../src/connection/initializeTypes.js";
import { isRiskyEnvName, terminalLaunchReview } from "../src/connection/terminalLaunchReview.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { mapV2Capabilities, v2InitializeRequest } from "../src/protocol/v2/initialize.js";
import { createStandaloneAuthFlow } from "../src/server/standaloneAuth.js";
import { browserV2ClientProfile } from "../src/server/standalonePorts.js";
import { noopLog } from "../src/util/log.js";
import { renderTrafficLine } from "../src/util/logging.js";
import { loadWebviewModule, minimalContext, type Element } from "./support/fakeDom.js";
import { fakePeer } from "./support/fakePeer.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { createRecordingLog } from "./support/recordingLog.js";
import { DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";
import { loadHostPanel, startChatted, waitFor } from "./support/panelHostHarness.js";
import { settle } from "./support/ticks.js";

const LOGIN: AuthMethodView = { id: "login", name: "Log in", type: "agent" };
const TERMINAL: AuthMethodView = { id: "term", name: "Terminal", type: "terminal", args: ["--login"], env: { NODE_OPTIONS: "-r x" } };
const SIGNED_IN = { state: "authenticated", accounts: [{ label: "Max", active: true, email: "me@example.com" }] };
const settleAll = async (): Promise<void> => { for (let i = 0; i < 6; i++) await settle(); };

describe("agent account on a chat", () => {
  const open: ChatAggregate[] = [];
  const phases: string[] = [];
  afterEach(async () => { while (open.length > 0) await open.pop()!.dispose(); });

  async function chatWith(capabilities: Partial<PeerCapabilities>, peerCalls: Partial<AcpPeer> = {}, authMethods = [LOGIN], signInWithoutMethods = false) {
    let hooks!: ChatHooks;
    const offers: string[] = [];
    const log = createRecordingLog();
    const peer = fakePeer(1, peerCalls, capabilities);
    const chat = createChatAggregate({
      agentDefinition: { command: "fake", protocol: "v1" }, cwd: "/ws", chatId: "c1",
      deps: {
        spawnAgent: () => fakeSpawned(),
        createConnection: (_child, h) => { hooks = h; return { peer, close: () => {} }; },
        initialize: async (p) => ({ ...(await p.initialize()), authMethods }),
        isAuthIntent: () => false, isAuthRequired: () => false, log: log.log,
        emit: () => {}, onStateChange: (state) => { phases.push(state.lifecycle.phase); },
        signInWithoutMethods,
        onSignInOffer: () => offers.push("offer"),
        onSignInOfferWithdrawn: () => offers.push("withdrawn"),
      },
    });
    open.push(chat);
    await chat.start();
    await settleAll();
    return { chat, offers, log, update: (status: unknown) => hooks.authStatusUpdated?.(status) };
  }

  it("asks only an agent that advertises status, and shows nothing otherwise", async () => {
    let asked = 0;
    const authStatus = async () => { asked += 1; return SIGNED_IN; };
    const without = await chatWith({}, { authStatus });
    assert.equal(asked, 0);
    assert.equal(without.chat.account(), undefined);
    assert.equal("account" in without.chat.state(), false);
    without.update({ state: "unauthenticated" });
    assert.deepEqual(without.offers, []);

    const { chat, offers, log } = await chatWith({ authStatus: true, authLogout: true }, { authStatus });
    assert.equal(asked, 1);
    assert.deepEqual(chat.state().account, {
      text: "Signed in", accounts: [{ label: "Max", detail: "me@example.com" }], signIn: false, signOut: true,
    });
    assert.deepEqual(offers, ["withdrawn"]);
    assert.equal(JSON.stringify(log.entries).includes("me@example.com"), false);
  });

  it("offers sign-in once per sign-out by the agent, and withdraws it", async () => {
    const { chat, offers, update } = await chatWith({ authStatus: true }, { authStatus: async () => ({ state: "unauthenticated" }) });
    assert.deepEqual(offers, ["offer"]);
    update({ state: "unauthenticated", accounts: [] });
    assert.deepEqual(offers, ["offer"]);
    assert.equal(chat.account()?.signIn, true);
    chat.requestSignIn();
    update(SIGNED_IN);
    update({ state: "unauthenticated" });
    assert.deepEqual(offers, ["offer", "offer", "withdrawn", "offer"]);
  });

  it("does not offer a card without a method", async () => {
    const { chat, offers } = await chatWith({ authStatus: true }, { authStatus: async () => ({ state: "unauthenticated" }) }, []);
    assert.deepEqual(offers, []);
    assert.equal(chat.account()?.signIn, false);
  });

  it("offers help without a method where the host has some", async () => {
    const { chat, offers } = await chatWith({ authStatus: true }, { authStatus: async () => ({ state: "unauthenticated" }) }, [], true);
    assert.deepEqual(offers, ["offer"]);
    assert.equal(chat.account()?.signIn, true);
  });

  it("signs out without asking to sign in again, and reads the status again after sign-in", async () => {
    let status: unknown = SIGNED_IN;
    const { chat, offers } = await chatWith({ authStatus: true, authLogout: true }, {
      authStatus: async () => status,
      logout: async () => { status = { state: "unauthenticated" }; },
      authenticate: async () => { status = SIGNED_IN; },
    });
    assert.equal((await signOutChat(chat, "c1")).code, "auth.signed-out");
    assert.deepEqual(offers, ["withdrawn"]);
    assert.equal(chat.account()?.signIn, true);
    assert.equal(chat.account()?.signOut, false);
    await chat.authenticate("login");
    await settleAll();
    assert.equal(chat.account()?.signOut, true);
  });

  it("works for an agent with logout but no status", async () => {
    const { chat, offers } = await chatWith({ authLogout: true });
    assert.deepEqual([chat.account()?.signIn, chat.account()?.signOut], [false, true]);
    assert.deepEqual(await chat.signOut(), { ok: true });
    assert.deepEqual([chat.account()?.signIn, chat.account()?.signOut], [true, false]);
    assert.equal((await chat.signOut()).ok, false);
    await chat.authenticate("login");
    assert.equal(chat.account()?.signOut, true);
    assert.deepEqual(offers, []);
  });

  it("is not ready while a terminal sign-in replaces a working connection", async () => {
    const { chat } = await chatWith({ authStatus: true }, { authStatus: async () => SIGNED_IN });
    assert.equal(chat.state().lifecycle.phase, "ready");
    phases.length = 0;
    await chat.reconnect();
    assert.equal(phases[0], "connecting");
    await settleAll();
    assert.equal(chat.state().lifecycle.phase, "ready");
    assert.equal(chat.account()?.text, "Signed in");
  });

  it("reports a refused sign-out and keeps the account", async () => {
    const { chat } = await chatWith({ authLogout: true }, { logout: async () => { throw new Error("busy"); } });
    const notice = await signOutChat(chat, "c1");
    assert.equal(notice.code, "auth.sign-out-failed");
    assert.match(notice.text, /busy/);
    assert.equal(chat.account()?.signOut, true);
  });
});

describe("account commands in the VS Code panel", () => {
  it("routes sign-out to the chat and shows its refusal", async () => {
    const h = loadHostPanel(() => ({ initialize: DEFAULT_INITIALIZE_RESPONSE, prompt: () => ({ stopReason: "end_turn" as const }) }));
    try {
      const chatId = await startChatted(h);
      await h.receive({ command: "chat/auth-sign-in", chatId });
      await h.receive({ command: "chat/auth-sign-out", chatId });
      await waitFor(() => h.posts.find((post) => post.t === "notice" && post.code === "auth.sign-out-failed"));
    } finally {
      h.dispose();
    }
  });
});

describe("authentication status payload", () => {
  it("reads unknown states as unknown and drops malformed accounts", () => {
    assert.equal(parseAuthStatus(null), undefined);
    assert.equal(parseAuthStatus({ accounts: [] }), undefined);
    assert.deepEqual(parseAuthStatus({ state: "_later", accounts: [null, {}, { label: "Key", name: 3 }] }), {
      state: "unknown", accounts: [{ label: "Key", active: false }],
    });
  });

  it("shows the accounts in use, or all when none is marked", () => {
    const offers = { canSignIn: true, canSignOut: true };
    const labels = (accounts: unknown[]) =>
      authAccountView(parseAuthStatus({ state: "authenticated", accounts }), offers).accounts.map((entry) => entry.label);
    assert.deepEqual(labels([{ label: "A" }, { label: "B", active: true }]), ["B"]);
    assert.deepEqual(labels([{ label: "A" }, { label: "B" }]), ["A", "B"]);
    const idle = authAccountView({ state: "not_required", accounts: [] }, offers);
    assert.deepEqual([idle.signIn, idle.signOut], [false, false]);
  });

  it("maps the capabilities of both versions", () => {
    const v1 = mapPeerCapabilities({ auth: { status: {}, logout: null } });
    assert.deepEqual([v1.authStatus, v1.authLogout], [true, false]);
    assert.equal(mapPeerCapabilities({ auth: { logout: {} } }).authLogout, true);
    const v2 = mapV2Capabilities({ auth: { status: {} } }, [{ methodId: "x" }]);
    assert.deepEqual([v2.authStatus, v2.authLogout], [true, true]);
    assert.equal(mapV2Capabilities({ auth: {} }, []).authLogout, false);
  });

  it("does not claim a terminal for the web app on v2", () => {
    assert.equal(v2InitializeRequest(browserV2ClientProfile("1")).capabilities?.auth, undefined);
  });

  it("keeps account details out of traffic lines and leaves other frames alone", () => {
    const answer = JSON.stringify({ jsonrpc: "2.0", id: 3, result: { state: "authenticated", accounts: [{ label: "Max", name: "Ann", email: "a@b.c", organization: "Org" }] } });
    const update = JSON.stringify({ jsonrpc: "2.0", method: "auth/status_update", params: { state: "authenticated", accounts: [{ label: "Max", email: "a@b.c" }] } });
    for (const frame of [answer, update]) {
      const line = renderTrafficLine("", "agent->client", frame);
      assert.match(line, /Max/);
      assert.doesNotMatch(line, /a@b\.c|Ann|Org"/);
    }
    const other = '{"jsonrpc":"2.0", "method":"x", "params":{"text":"\\"accounts\\"", "accounts":[{"name":"n"}]}}';
    assert.ok(renderTrafficLine("", "agent->client", other).endsWith(other));
  });
});

describe("offered sign-in card", () => {
  function handle(authMethods: AuthMethodView[], extra: Partial<AuthChatHandle> = {}) {
    const calls: string[] = [];
    const chat: AuthChatHandle = {
      chatId: "c1", agentDefinition: { command: "agent", args: ["acp"] }, cwd: "/ws", authMethods,
      applyAuthEvent: (event) => { calls.push(event.type); },
      authenticate: async (id) => { calls.push(`run ${id}`); },
      reconnect: async () => { calls.push("reconnect"); },
      close: async () => { calls.push("close"); },
      retryEstablishment: async () => {},
      retainedEstablishment: () => false,
      ...extra,
    };
    return { chat, calls };
  }

  function native(confirm?: () => Promise<boolean>) {
    const launches: TerminalLaunch[] = [];
    const reviews: string[] = [];
    let closed!: (terminal: AuthTerminal) => void;
    const terminal: { exitStatus: { code: number } | undefined; dispose(): void } = { exitStatus: undefined, dispose: () => {} };
    const controller = createAuthController({
      isAuthIntent: () => true, log: noopLog,
      createTerminal: (launch) => { launches.push(launch); return terminal; },
      onDidCloseTerminal: (callback) => { closed = callback; },
      captureShellEnv: () => ({}),
      ...(confirm !== undefined ? { confirmLaunch: (review) => { reviews.push(review.detail); return confirm(); } } : {}),
    });
    const exit = (code: number): void => { terminal.exitStatus = { code }; closed(terminal); };
    return { controller, launches, reviews, exit };
  }

  it("never starts a method by itself, and cancel only closes the card", () => {
    const { chat, calls } = handle([LOGIN]);
    const { controller } = native();
    controller.offer(chat);
    assert.equal(controller.state("c1"), "waiting-pick");
    controller.cancel("c1");
    assert.equal(controller.state("c1"), undefined);
    assert.deepEqual(calls, []);
  });

  it("keeps the card and the chat when the method fails", async () => {
    const { chat, calls } = handle([LOGIN], { authenticate: async () => { throw new Error("no"); } });
    const { controller } = native();
    controller.offer(chat);
    controller.selectMethod("c1", "login");
    await settleAll();
    assert.equal(controller.state("c1"), "auth-failed");
    controller.cancel("c1");
    assert.equal(controller.state("c1"), undefined);
    assert.equal(calls.includes("close"), false);
  });

  it("becomes the card of a request that really failed", async () => {
    const { chat, calls } = handle([LOGIN]);
    const { controller } = native();
    controller.offer(chat);
    controller.notifyRpcError(chat, new Error("auth"));
    controller.withdrawOffer("c1");
    assert.equal(controller.state("c1"), "waiting-pick");
    controller.selectMethod("c1", "login");
    await settleAll();
    assert.deepEqual(calls, ["authInitiated", "run login", "authSucceeded"]);
  });

  it("shows a terminal launch first; declining runs nothing, accepting reconnects on exit 0", async () => {
    const answers = [false, true];
    const { chat, calls } = handle([TERMINAL]);
    const { controller, launches, reviews, exit } = native(async () => answers.shift()!);
    controller.offer(chat);
    controller.selectMethod("c1", "term");
    assert.equal(launches.length, 0);
    await settleAll();
    assert.equal(controller.state("c1"), "waiting-pick");
    assert.equal(launches.length, 0);
    controller.selectMethod("c1", "term");
    await settleAll();
    assert.deepEqual(launches[0]?.args, ["acp", "--login"]);
    assert.match(reviews[0]!, /Warning: "NODE_OPTIONS"/);
    exit(0);
    assert.equal(calls.includes("reconnect"), true);
  });

  it("launches nothing when the sign-in was cancelled while the question was open", async () => {
    let answer!: (value: boolean) => void;
    const { chat } = handle([TERMINAL]);
    const { controller, launches } = native(() => new Promise((resolve) => { answer = resolve; }));
    controller.offer(chat);
    controller.selectMethod("c1", "term");
    controller.cancel("c1");
    answer(true);
    await settleAll();
    assert.equal(launches.length, 0);
  });

  it("keeps the card after a failed terminal", async () => {
    const { chat, calls } = handle([TERMINAL]);
    const { controller, exit } = native();
    controller.offer(chat);
    controller.selectMethod("c1", "term");
    exit(1);
    assert.equal(controller.state("c1"), "auth-failed");
    assert.equal(calls.includes("close"), false);
  });

  it("shows a manual card without methods in the browser only, until the reconnect", () => {
    const { chat } = handle([]);
    const { controller } = native();
    controller.offer(chat);
    assert.equal(controller.state("c1"), undefined);
    const flow = createStandaloneAuthFlow({ isAuthIntent: () => true, log: noopLog });
    flow.notifyRpcError({ ...chat, retryEstablishment: async () => {}, retainedEstablishment: () => false }, new Error("auth"));
    assert.equal(flow.state("c1"), "manual-waiting");
    flow.connectionReplaced("c1");
    assert.equal(flow.state("c1"), undefined);
  });

  it("can be closed in the browser, and withdrawn", () => {
    const { chat } = handle([LOGIN]);
    const flow = createStandaloneAuthFlow({ isAuthIntent: () => true, log: noopLog });
    const offer = () => flow.offer({ ...chat, retryEstablishment: async () => {}, retainedEstablishment: () => false });
    for (const close of [() => flow.cancel("c1"), () => flow.dismiss("c1"), () => flow.withdrawOffer("c1")]) {
      offer();
      assert.equal(flow.state("c1"), "waiting-pick");
      close();
      assert.equal(flow.state("c1"), undefined);
    }
  });
});

describe("terminal launch review", () => {
  it("lists what the method adds and names risky variables", () => {
    assert.equal(terminalLaunchReview("A", { name: "m" }), undefined);
    const plain = terminalLaunchReview("A", { name: "m", args: ["a\nb"], env: { ACP_LOGIN: "1" } })!;
    assert.deepEqual(plain.riskyNames, []);
    assert.match(plain.detail, /"a\\nb"/);
    assert.match(plain.detail, /"ACP_LOGIN" = "1"/);
    for (const name of ["PATH", "Path", "LD_PRELOAD", "DYLD_X", "PYTHONPATH", "BASH_ENV", "https_proxy", "SSL_CERT_FILE"]) {
      assert.equal(isRiskyEnvName(name), true, name);
    }
  });
});

describe("account menu", () => {
  it("asks before it signs out, and an unchanged account keeps the question open", () => {
    const ctx = minimalContext();
    const { buildVisibilityGroups } = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/bannerControls.js")) as {
      buildVisibilityGroups(...args: unknown[]): { span: Element; setAccount(account: unknown): void };
    };
    const calls: string[] = [];
    const controls = buildVisibilityGroups(
      () => ({ chatId: "c1", scope: "root" }), undefined, undefined, undefined,
      { signIn: () => calls.push("in"), signOut: () => calls.push("out") },
    );
    ctx.mountPoint("menu").appendChild(controls.span);
    const find = (role: string) => controls.span.querySelector(`[data-role='${role}']`);
    const account = { text: "Signed in", accounts: [{ label: "Max", detail: "me" }], signIn: false, signOut: true };
    controls.setAccount(account);
    assert.equal(find("account-group")!.querySelectorAll(".view-menu-account-text")[1]!.textContent, "Max (me)");
    find("sign-out")!.click();
    controls.setAccount({ ...account });
    assert.deepEqual(calls, []);
    find("sign-out-cancel")!.click();
    assert.ok(!find("sign-out-confirm"));
    find("sign-out")!.click();
    find("sign-out-confirm")!.click();
    controls.setAccount({ ...account, signIn: true, signOut: false });
    find("sign-in")!.click();
    assert.deepEqual(calls, ["out", "in"]);
    controls.setAccount(null);
    assert.ok(!find("account-group"));
  });
});
