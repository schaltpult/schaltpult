// App-level password sign-in flow on the shared fake DOM: the real compiled
// `createApp` with a fake fetch/WebSocket transport. Verifies the unauthorized
// surface choice (empty vs login) from `GET /api/session`'s `loginMethods`, the
// post-sign-in authorized boot, the reconnect probe's 401 refresh and the
// WebSocket 1008 path using the cached capability.

import assert from "node:assert/strict";
import { Element, type MinimalContext } from "./support/fakeDom.js";
import { barEntries, barLine } from "./support/messageBarDom.js";
import { settle, until } from "./support/ticks.js";
import { createWebappHarness, fakeResponse, type SocketHandle, type WebappHarness } from "./support/webappHarness.js";

type SessionAnswer = { status: number; body: unknown };

type Harness = WebappHarness & {
  sessionQueue: SessionAnswer[];
  passwordQueue: SessionAnswer[];
  loginRegion(): Element;
  loginForm(): Element;
  username(): Element;
  password(): Element;
  error(): Element;
  chatEmpty(): Element;
  chatMount(): Element;
  launcher(): Element;
  submit(): void;
  authorizeSocket(socket: SocketHandle): Promise<void>;
  state(): string | undefined;
};

function createHarness(): Harness {
  const sessionQueue: SessionAnswer[] = [];
  const passwordQueue: SessionAnswer[] = [];
  const base = createWebappHarness({
    route: (request) => {
      const { url, method } = request;
      if (url === "/api/session" && method === "GET") {
        const answer = sessionQueue.shift() ?? { status: 500, body: {} };
        return fakeResponse(answer.status, answer.body);
      }
      if (url === "/api/session/password" && method === "POST") {
        const answer = passwordQueue.shift() ?? { status: 500, body: {} };
        return fakeResponse(answer.status, answer.body);
      }
      if (url === "/api/projects") return fakeResponse(200, { projects: [] });
      if (url === "/") return fakeResponse(200, {});
      return fakeResponse(404, { error: "not found" });
    },
  });

  const findRole = (role: string): Element => {
    const found = base.env.root.find(node => node.dataset.role === role);
    assert.ok(found, `missing [data-role="${role}"]`);
    return found;
  };
  const loginRegion = () => findRole("login");
  const loginForm = () => {
    const form = loginRegion().querySelector("[data-role='login-form']");
    assert.ok(form, "the login form is mounted");
    return form;
  };
  const field = (role: string) => {
    const found = loginRegion().querySelector(`[data-role='${role}']`);
    assert.ok(found, `missing [data-role='${role}'] in the login surface`);
    return found;
  };

  return {
    env: base.env,
    app: base.app,
    requests: base.requests,
    sockets: base.sockets,
    logs: base.logs,
    sentCommands: base.sentCommands,
    find: base.find,
    byId: base.byId,
    authSocket: base.authSocket,
    waitForReconnectSocket: base.waitForReconnectSocket,
    reconnectSocket: base.reconnectSocket,
    reconnectTo: base.reconnectTo,
    openSettings: base.openSettings,
    timers: base.timers,
    advanceTimers: base.advanceTimers,
    sessionQueue,
    passwordQueue,
    loginRegion,
    loginForm,
    username: () => field("login-username"),
    password: () => field("login-password"),
    error: () => field("login-error"),
    chatEmpty: () => findRole("chat-empty"),
    chatMount: () => findRole("chat-mount"),
    launcher: () => findRole("launcher"),
    submit: () => {
      const prevented = loginForm().dispatch("submit");
      assert.equal(prevented, true, "the submit listener prevents navigation");
    },
    authorizeSocket: async (socket: SocketHandle) => {
      socket.emitMessage({ type: "session/status", status: "authorized" });
      await settle();
    },
    state: () => base.env.root.dataset.state,
  };
}

const saysNotAuthorized = (env: MinimalContext): boolean =>
  barLine(env.root)?.text === "Not authorized" || barEntries(env.root).some(entry => entry.includes("Not authorized"));

describe("webapp password sign-in app flow (compiled createApp via shared fakeDom)", () => {
  for (const { label, body } of [
    { label: "missing loginMethods", body: { error: "unauthorized" } },
  ]) {
    it(`401 without password login keeps today's empty surface and not-authorized line (${label})`, async () => {
      const h = createHarness();
      h.sessionQueue.push({ status: 401, body });
      await h.app.start();
      assert.equal(h.state(), "unauthorized");
      assert.equal(h.loginRegion().hidden, true, "no login surface is visible");
      assert.equal(h.chatEmpty().hidden, false, "the empty surface is shown");
      assert.equal(h.launcher().hidden, true);
      assert.equal(saysNotAuthorized(h.env), true, "the message bar carries Not authorized");
      assert.ok(h.sockets.length === 0, "no socket is opened on an unauthorized boot");
    });
  }

  it("401 carrying password login shows the login surface, keeps data-state unauthorized, suppresses the line and focuses the username", async () => {
    const h = createHarness();
    h.sessionQueue.push({ status: 401, body: { error: "unauthorized", loginMethods: ["password"] } });
    await h.app.start();
    assert.equal(h.state(), "unauthorized");
    assert.equal(h.loginRegion().hidden, false, "the login surface is visible");
    assert.equal(h.chatEmpty().hidden, true, "the empty surface is replaced");
    assert.equal(h.launcher().hidden, true);
    assert.equal(saysNotAuthorized(h.env), false, "the redundant not-authorized line is suppressed");
    assert.equal(barLine(h.env.root), undefined, "the bar line stays quiet");
    assert.equal(h.env.document.activeElement, h.username(), "the username field has focus");
    assert.equal(h.username().value, "");
  });

  it("successful password sign-in re-enters the authorized boot exactly once and shows the form again after a 1008 close", async () => {
    const h = createHarness();
    h.sessionQueue.push({ status: 401, body: { error: "unauthorized", loginMethods: ["password"] } });
    await h.app.start();
    h.username().value = "alice";
    h.password().value = "correct-horse-battery-staple";
    h.passwordQueue.push({ status: 200, body: { ok: true } });
    h.submit();
    await until(() => h.sockets.length === 1, "the post-sign-in socket");
    const post = h.requests.find(request => request.url === "/api/session/password");
    assert.ok(post, "the credential POST was sent");
    assert.equal(post.method, "POST");
    assert.equal(post.headers["Content-Type"], "application/json");
    assert.deepEqual(JSON.parse(post.body ?? ""), { username: "alice", password: "correct-horse-battery-staple" });
    assert.equal(h.password().value, "", "the password is cleared after success");
    assert.equal(h.loginForm().hasAttribute("data-busy"), false);
    assert.equal(h.sockets.length, 1, "exactly one socket opens after sign-in");

    const socket = h.sockets[0]!;
    await h.authorizeSocket(socket);
    assert.equal(h.state(), "authorized");
    assert.equal(h.loginRegion().hidden, true, "the authorized surface replaces the form");
    assert.equal(h.chatEmpty().hidden, false);
    await settle();

    // A 1008 close (global logout from another device) uses the cached password capability.
    socket.emitClose(1008);
    await settle();
    assert.equal(h.state(), "unauthorized");
    assert.equal(h.loginRegion().hidden, false, "the form returns on a policy close");
    assert.equal(saysNotAuthorized(h.env), false);
    assert.equal(h.env.document.activeElement, h.username());
    assert.equal(h.requests.filter(request => request.url === "/api/session" && request.method === "GET").length, 1, "no probe round trip on a 1008 close");
    assert.equal(socket.closeCalls, 0, "the app never hit a caught error path");
  });

  it("re-signing in in the same tab shows an already mounted chat surface again without a reload", async () => {
    const h = createHarness();
    h.sessionQueue.push({ status: 200, body: { ok: true, loginMethods: ["password"] } });
    await h.app.start();
    await until(() => h.sockets.length === 1, "the initial socket");
    const socket = h.sockets[0]!;
    await h.authorizeSocket(socket);
    socket.emitMessage({ t: "view", view: "show-chat", chatId: "c1", cwd: "/ws" });
    await settle();
    assert.equal(h.chatMount().hidden, false, "the chat surface owns the body");

    // A logout from another client closes this tab's socket with 1008.
    socket.emitClose(1008);
    await settle();
    assert.equal(h.state(), "unauthorized");
    assert.equal(h.loginRegion().hidden, false);
    assert.equal(h.chatMount().hidden, true, "the login surface replaces the chat");

    h.username().value = "alice";
    h.password().value = "correct-horse-battery-staple";
    h.passwordQueue.push({ status: 200, body: { ok: true } });
    h.submit();
    await until(() => h.sockets.length === 2, "the post-re-sign-in socket");
    await h.authorizeSocket(h.sockets[1]!);
    assert.equal(h.state(), "authorized");
    assert.equal(h.chatMount().hidden, false, "the mounted chat returns without a reload");
    assert.equal(h.loginRegion().hidden, true);
  });

  it("reconnect-probe 401 refreshes loginMethods from its body and surfaces the form when password login is advertised", async () => {
    const h = createHarness();
    h.sessionQueue.push({ status: 200, body: { ok: true, loginMethods: [] } });
    await h.app.start();
    await until(() => h.sockets.length === 1, "the initial socket");
    const socket = h.sockets[0]!;
    await h.authorizeSocket(socket);
    socket.emitMessage({ t: "view", view: "welcome" });
    assert.equal(h.state(), "authorized");

    h.sessionQueue.push({ status: 401, body: { error: "unauthorized", loginMethods: ["password"] } });
    socket.emitClose(1006);
    await until(() => h.state() === "unauthorized", "the probe-driven unauthorized state");
    assert.equal(h.requests.filter(request => request.url === "/api/session" && request.method === "GET").length, 2, "the probe fetched the session");
    assert.equal(h.loginRegion().hidden, false, "the 401 body's loginMethods enables the form");
    assert.equal(h.chatEmpty().hidden, true);
    assert.equal(saysNotAuthorized(h.env), false);
    assert.equal(h.env.document.activeElement, h.username());
  });

  it("reconnect-probe 401 without password clears a cached capability and shows the empty surface with the line", async () => {
    const h = createHarness();
    h.sessionQueue.push({ status: 200, body: { ok: true, loginMethods: ["password"] } });
    await h.app.start();
    await until(() => h.sockets.length === 1, "the initial socket");
    const socket = h.sockets[0]!;
    await h.authorizeSocket(socket);
    socket.emitMessage({ t: "view", view: "welcome" });

    h.sessionQueue.push({ status: 401, body: { error: "unauthorized", loginMethods: [] } });
    socket.emitClose(1006);
    await until(() => h.state() === "unauthorized", "the probe-driven unauthorized state");
    assert.equal(h.loginRegion().hidden, true, "the refreshed empty loginMethods hides the form");
    assert.equal(h.chatEmpty().hidden, false);
    assert.equal(saysNotAuthorized(h.env), true);
  });

  it("a 1008 close with password login off shows today's empty surface and not-authorized line", async () => {
    const h = createHarness();
    h.sessionQueue.push({ status: 200, body: { ok: true, loginMethods: [] } });
    await h.app.start();
    await until(() => h.sockets.length === 1, "the initial socket");
    const socket = h.sockets[0]!;
    await h.authorizeSocket(socket);
    socket.emitClose(1008);
    await settle();
    assert.equal(h.state(), "unauthorized");
    assert.equal(h.loginRegion().hidden, true);
    assert.equal(h.chatEmpty().hidden, false);
    assert.equal(saysNotAuthorized(h.env), true);
  });

});
