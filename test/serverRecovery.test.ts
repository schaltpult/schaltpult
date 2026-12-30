// 52-03/52-04 (HEALTH-02): explicit recovery and browser overview action hints.
import assert from "node:assert/strict";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import { waitFor } from "./support/waitFor.js";
import {
  lastOverviewCard,
  launch,
  noticeFrames,
  overviewCardOf,
  pidCount,
  promptStartCount,
  recoveryServer,
  restartFrame,
  send,
  startRunningTurn,
} from "./support/recoveryHarness.js";

describe("server explicit recovery (52-03, HEALTH-02)", function () {
  this.timeout(150000);
  it("explicit restart restores the same chat via session/resume and retains the draft without a prompt replay", async function () {
    const server = await recoveryServer({ SMOKE_RESTORE_SESSION: "resume" });
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      client.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(client, server);
      await startRunningTurn(client, server, chatId);

      client.send({ command: "chat/draft", projectId: server.projectId, chatId, text: "unsaved restart draft" });

      const armedFrom = client.frames.length;
      client.send({ command: "recovery/restart-request", projectId: server.projectId, chatId });
      await client.waitFor(restartFrame(chatId, true), "armed restart confirmation", armedFrom);

      const confirmFrom = client.frames.length;
      client.send({ command: "recovery/restart-confirm", projectId: server.projectId, chatId });
      await server.waitForMarker(lines => lines.some(line => line.startsWith("session-resume:smoke-session")), "restored through session/resume");
      await client.waitFor(restartFrame(chatId, false), "restart confirmation withdrawn", confirmFrom);
      // presentResumedChat reinstalls the connection's own retained draft.
      const restored = await client.waitFor(
        frame => frame.t === "tab/restore" && frame.chatId === chatId,
        "silent re-present after restart",
        confirmFrom,
      );
      assert.equal((restored as { draft?: string }).draft, "unsaved restart draft");

      assert.equal(await promptStartCount(server), 1, "the restart never replays a prompt");
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("restart-request pre-checks launch authority: a revoked consent posts one notice and arms nothing", async function () {
    const server = await recoveryServer({ SMOKE_RESTORE_SESSION: "resume" });
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      client.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(client, server);
      await startRunningTurn(client, server, chatId);

      const runtime = server.runtime.server.projects.get(server.projectId)!;
      runtime.consent.revoke("stall", server.agentDefinition);

      const from = client.frames.length;
      client.send({ command: "recovery/restart-request", projectId: server.projectId, chatId });
      const notice = await client.waitFor(frame => frame.t === "notice", "pre-check refusal notice", from);
      assert.equal(notice.code, "recovery.restart-refused");
      assert.equal(notice.tone, "error");
      assert.deepEqual(client.frames.slice(from).filter(frame => restartFrame(chatId, true)(frame)), [], "no lease is armed");

      // A follow-up confirm is refused by the validator — nothing was armed.
      const before = await pidCount(server);
      const confirmFrom = client.frames.length;
      client.send({ command: "recovery/restart-confirm", projectId: server.projectId, chatId });
      await client.sync();
      assert.deepEqual(noticeFrames(client, confirmFrom), [], "nothing is armed, so no confirm notice");
      assert.equal(await pidCount(server), before, "the refused request spawns nothing");
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("a confirm-time refusal posts exactly one verbatim notice, consumes the lease and spawns nothing", async function () {
    const server = await recoveryServer({ SMOKE_RESTORE_SESSION: "resume" });
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      client.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(client, server);
      await startRunningTurn(client, server, chatId);

      const armedFrom = client.frames.length;
      client.send({ command: "recovery/restart-request", projectId: server.projectId, chatId });
      await client.waitFor(restartFrame(chatId, true), "armed restart confirmation", armedFrom);

      // Consent revoked while the lease is armed: confirm stays authoritative.
      server.runtime.server.projects.get(server.projectId)!.consent.revoke("stall", server.agentDefinition);

      const before = await pidCount(server);
      const from = client.frames.length;
      client.send({ command: "recovery/restart-confirm", projectId: server.projectId, chatId });
      const notice = await client.waitFor(frame => frame.t === "notice", "confirm refusal notice", from);
      assert.equal(notice.code, "recovery.restart-failed");
      assert.equal(notice.tone, "error");
      await client.sync();
      assert.equal(noticeFrames(client, from).length, 1, "exactly one notice per activation");
      assert.equal(await pidCount(server), before, "a refused restart spawns nothing");

      // The lease was consumed before the refusal — a second confirm is inert.
      const again = client.frames.length;
      client.send({ command: "recovery/restart-confirm", projectId: server.projectId, chatId });
      await client.sync();
      assert.deepEqual(noticeFrames(client, again), [], "the consumed lease yields no second notice");
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("crash-row reconnect restores the same chat through the replacement connection", async function () {
    const server = await recoveryServer({ SMOKE_RESTORE_SESSION: "resume", SMOKE_CRASH_ON_PROMPT: "1" });
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      client.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(client, server);

      const before = await pidCount(server);
      const crashedFrom = client.frames.length;
      await send(client, server, chatId, "die now");
      await server.waitForMarker(lines => lines.includes("prompt-crash"), "agent crash");
      await client.waitFor(
        frame => frame.t === "op" && (frame.op as { kind?: string; item?: { type?: string } }).item?.type === "crash",
        "the crash row",
        crashedFrom,
      );

      const reconnectFrom = client.frames.length;
      client.send({ command: "chat/reconnect", projectId: server.projectId, chatId });
      await server.waitForMarker(lines => lines.some(line => line.startsWith("session-resume:smoke-session")), "same-chat restore");
      assert.equal(await pidCount(server), before + 1, "reconnect spawns exactly one replacement");
      assert.equal(await promptStartCount(server), 1, "reconnect never replays the prompt");
      assert.deepEqual(
        client.frames.slice(crashedFrom).filter(frame => frame.t === "stop/ended"),
        [],
        "the crash row fact stays until the host fact changes",
      );
      void reconnectFrom;
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("the restart lease is per connection: another tab cannot confirm it and the loser gets one stale notice", async function () {
    const server = await recoveryServer({ SMOKE_RESTORE_SESSION: "resume" });
    let owner: WsClient | undefined;
    let other: WsClient | undefined;
    try {
      owner = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      owner.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(owner, server);
      await startRunningTurn(owner, server, chatId);

      other = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      other.send({ command: "webview/ready", projectId: server.projectId });
      const activated = other.frames.length;
      other.send({ command: "overview/activate", projectId: server.projectId, chatId });
      await other.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId, "other tab presents the chat", activated);
      await other.sync();
      const otherFrom = other.frames.length;

      // Tab A arms; tab B sees no armed frame.
      const armed = owner.frames.length;
      owner.send({ command: "recovery/restart-request", projectId: server.projectId, chatId });
      await owner.waitFor(restartFrame(chatId, true), "owner armed", armed);
      await owner.sync();
      await other.sync();
      assert.deepEqual(
        other.frames.slice(otherFrom).filter(frame => restartFrame(chatId, true)(frame)),
        [],
        "the armed confirmation is projected to the arming tab only",
      );

      // Tab B's confirm for A's lease is refused by the validator: no effect.
      const beforeForeign = await pidCount(server);
      other.send({ command: "recovery/restart-confirm", projectId: server.projectId, chatId });
      await other.sync();
      assert.equal(await pidCount(server), beforeForeign, "a foreign confirm spawns nothing");

      // Tab B arms its own lease, then A confirms first.
      const otherArmed = other.frames.length;
      other.send({ command: "recovery/restart-request", projectId: server.projectId, chatId });
      await other.waitFor(restartFrame(chatId, true), "other tab armed", otherArmed);

      const beforeRestart = await pidCount(server);
      owner.send({ command: "recovery/restart-confirm", projectId: server.projectId, chatId });
      await server.waitForMarker(lines => lines.some(line => line.startsWith("session-resume:smoke-session")), "first confirm wins");
      assert.equal(await pidCount(server), beforeRestart + 1, "exactly one restart ran");

      // The loser's late confirm now observes a stale generation.
      const lateFrom = other.frames.length;
      other.send({ command: "recovery/restart-confirm", projectId: server.projectId, chatId });
      const stale = await other.waitFor(frame => frame.t === "notice", "stale notice on the losing tab", lateFrom);
      assert.equal(stale.code, "recovery.restart-stale");
      assert.equal(stale.tone, "warning");
      await other.sync();
      assert.equal(noticeFrames(other, lateFrom).length, 1, "exactly one stale notice");
      assert.equal(await pidCount(server), beforeRestart + 1, "the loser restarts nothing");
    } finally {
      owner?.ws.terminate();
      other?.ws.terminate();
      await server.dispose();
    }
  });

  it("recovery/retry re-presents the chat after a failed restoration and never terminates the server", async function () {
    const server = await recoveryServer({ SMOKE_RESTORE_SESSION: "resume", SMOKE_RESTORE_FAIL: "1" });
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      client.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(client, server);
      await startRunningTurn(client, server, chatId);

      const armed = client.frames.length;
      client.send({ command: "recovery/restart-request", projectId: server.projectId, chatId });
      await client.waitFor(restartFrame(chatId, true), "armed restart", armed);
      const from = client.frames.length;
      client.send({ command: "recovery/restart-confirm", projectId: server.projectId, chatId });
      await client.waitFor(
        frame => frame.t === "recovery" && frame.chatId === chatId && frame.kind === "restore-failed",
        "restore-failed recovery fact",
        from,
      );

      const retryFrom = client.frames.length;
      client.send({ command: "recovery/retry", projectId: server.projectId, chatId });
      await client.waitFor(
        frame => frame.t === "tab/restore" && frame.chatId === chatId,
        "retry re-presents the chat",
        retryFrom,
      );

      // The server is still alive: an unrelated command is answered.
      const aliveFrom = client.frames.length;
      client.send({ command: "overview/activate", projectId: server.projectId, chatId });
      await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "server remains live", aliveFrom);
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("overview/cancel-turn cancels an active turn and is a logged no-op without one", async function () {
    const server = await recoveryServer({ SMOKE_RESTORE_SESSION: "resume" });
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      client.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(client, server);
      await startRunningTurn(client, server, chatId);

      const cancelFrom = client.frames.length;
      client.send({ command: "overview/cancel-turn", projectId: server.projectId, chatId });
      await server.waitForMarker(lines => lines.includes("session-cancel"), "agent receives the cancel");
      await client.waitFor(
        frame => frame.t === "turn" && frame.chatId === chatId && frame.phase === "idle",
        "the cancelled turn to settle",
        cancelFrom,
      );

      // No active turn now: the command is a logged no-op, never a throw.
      const noTurnFrom = client.frames.length;
      client.send({ command: "overview/cancel-turn", projectId: server.projectId, chatId });
      await client.sync();
      assert.deepEqual(
        client.frames.slice(noTurnFrom).filter(frame => frame.t === "notice"),
        [],
        "an idle cancel-turn is silent",
      );
      const aliveFrom = client.frames.length;
      client.send({ command: "overview/activate", projectId: server.projectId, chatId });
      await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "the control is never dead", aliveFrom);
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });
});

describe("browser overview action hints (52-04, HEALTH-02)", function () {
  this.timeout(120000);
  it("advertises cancel-turn and restart-request exactly while their commands are live", async function () {
    const server = await recoveryServer();
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      client.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(client, server);
      await client.waitFor(frame => overviewCardOf(frame, chatId) !== undefined, "initial overview card");

      const idle = lastOverviewCard(client, chatId);
      assert.ok(!idle.permittedActions.includes("cancel-turn"), "no Stop turn without an active turn");
      assert.ok(!idle.permittedActions.includes("restart-request"), "no Restart the agent… without a live offer");

      await startRunningTurn(client, server, chatId);
      await client.waitFor(
        frame => overviewCardOf(frame, chatId)?.permittedActions.includes("restart-request") === true,
        "live action hints",
      );
      const live = lastOverviewCard(client, chatId);
      assert.ok(live.permittedActions.includes("cancel-turn"), "active turn gains Stop turn");
      assert.ok(live.permittedActions.includes("restart-request"), "a running turn is restart-eligible");

      // Cancel through the advertised control; the settled turn withdraws both.
      const cancelFrom = client.frames.length;
      client.send({ command: "overview/cancel-turn", projectId: server.projectId, chatId });
      await client.waitFor(
        frame => overviewCardOf(frame, chatId)?.permittedActions.includes("cancel-turn") === false,
        "hints withdrawn after the turn settles",
        cancelFrom,
      );
      const settled = lastOverviewCard(client, chatId);
      assert.ok(!settled.permittedActions.includes("restart-request"), "a settled turn offers no restart");
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });
});
