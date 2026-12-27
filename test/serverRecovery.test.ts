// 52-01 (HEALTH-01): live turn-health over real sockets. The watchdog fact is
// observe-only: a presented chat receives the health detail on change, a
// connection presenting another chat receives nothing, and presentation
// carries the current value exactly once.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startIsolatedStandalone } from "./support/isolatedServer.js";
import { waitForChatReady as waitForChatReadyIn, createMarkerReader } from "./support/serverWaits.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import { delay } from "./support/ticks.js";
import { SMOKE_AGENT } from "./support/smokeAgents.js";

/** Small non-zero threshold: 0 is the explicit-disable case only. */
const THRESHOLD_SECONDS = 1;
/** The fixture stays silent this long, so the stall publishes first. */
const PROGRESS_DELAY_MS = 4_000;

/** The watchdog fires on the threshold tick and derives the elapsed value from
 * the real clock, so only the threshold is exact; the elapsed value is bounded
 * by the fixture's progress delay. */
function assertStallHealth(health: unknown): void {
  const detail = health as { thresholdSeconds: number; secondsSinceProgress: number };
  assert.equal(detail.thresholdSeconds, THRESHOLD_SECONDS);
  assert.ok(detail.secondsSinceProgress >= THRESHOLD_SECONDS, `elapsed ${detail.secondsSinceProgress}s is below the threshold`);
  assert.ok(detail.secondsSinceProgress < PROGRESS_DELAY_MS / 1000, `elapsed ${detail.secondsSinceProgress}s reached the progress delay`);
}


const isHealth = (frame: Frame): boolean => frame.t === "turn-health";

async function recoveryServer(extraEnv: Record<string, string> = {}) {
  let projectDir = "";
  let markerPath = "";
  let agentDefinition: { command: string; args: string[]; displayName: string; env: Record<string, string> } | undefined;
  const runtime = await startIsolatedStandalone({
    port: 0,
    config: ({ root }) => ({ kind: "path", path: join(root, "agents.json") }),
    prepare: async ({ root, projectDir: makeProjectDir }) => {
      projectDir = await makeProjectDir();
      markerPath = join(root, "smoke-marker.log");
      const settingsPath = join(root, "settings.json");
      agentDefinition = {
        command: process.execPath,
        args: [SMOKE_AGENT],
        displayName: "Stall Agent",
        env: {
          SMOKE_MARKER: markerPath,
          SMOKE_PROGRESS_DELAY_MS: String(PROGRESS_DELAY_MS),
          ...extraEnv,
        },
      };
      await writeFile(join(root, "agents.json"), JSON.stringify({ stall: agentDefinition }));
      await writeFile(settingsPath, JSON.stringify({ version: 1, settings: { inactivityWarningSeconds: THRESHOLD_SECONDS } }));
    },
  });
  try {
    const url = new URL(runtime.url);
    const origin = url.origin;
    const session = await fetch(`${origin}/api/session`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ token: url.hash.slice(1) }),
    });
    assert.equal(session.status, 200);
    const cookie = session.headers.get("set-cookie")!.split(";")[0];
    const response = await fetch(`${origin}/api/projects/select`, {
      method: "POST",
      headers: { origin, cookie, "content-type": "application/json" },
      body: JSON.stringify({ directory: projectDir }),
    });
    const projectId = (JSON.parse(await response.text()) as { projectId: string }).projectId;
    const markerLines = createMarkerReader(markerPath);
    const waitForMarker = async (predicate: (lines: string[]) => boolean, label: string, timeoutMs = 20_000): Promise<void> => {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        if (predicate(await markerLines())) return;
        await delay(25);
      }
      throw new Error(`timed out waiting for ${label}: ${(await markerLines()).join("|")}`);
    };
    const chats = () => runtime.server.projects.get(projectId)?.application()?.registry.all() ?? [];
    const waitForChatReady = (chatId: string): Promise<void> => waitForChatReadyIn(chats, chatId);
    return { runtime, origin, cookie, projectId, agentDefinition: agentDefinition!, markerLines, waitForMarker, waitForChatReady, dispose: runtime.dispose };
  } catch (error) {
    await runtime.dispose().catch(() => {});
    throw error;
  }
}

type Server = Awaited<ReturnType<typeof recoveryServer>>;

async function launch(client: WsClient, server: Server): Promise<{ chatId: string }> {
  const from = client.frames.length;
  client.send({ command: "welcome/click", projectId: server.projectId, name: "stall" });
  const first = await client.waitFor(
    frame => frame.t === "view" && (frame.view === "consent" || frame.view === "show-chat"),
    "welcome/consent/show-chat",
    from,
  );
  if (first.view === "consent") {
    const accepted = client.frames.length;
    client.send({ command: "consent/accept", projectId: server.projectId, chatId: first.chatId });
    const chat = await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "show-chat", accepted);
    await server.waitForMarker(lines => lines.includes("initialize"), "agent ready");
    const chatId = String(chat.chatId);
    await server.waitForChatReady(chatId);
    return { chatId };
  }
  await server.waitForMarker(lines => lines.includes("initialize"), "agent ready");
  const chatId = String(first.chatId);
  await server.waitForChatReady(chatId);
  return { chatId };
}

async function send(client: WsClient, server: Server, chatId: string, text: string): Promise<void> {
  client.send({ command: "chat/send", projectId: server.projectId, chatId, text });
}

/** A second live chat in the same project, created through the real service. */
async function startSecondChat(server: Server): Promise<string> {
  const runtime = server.runtime.server.projects.get(server.projectId);
  assert.ok(runtime !== undefined, "the selected project runtime is live");
  const outcome = await runtime.application()!.service.startConversation(
    { name: "stall", agentDefinition: server.agentDefinition },
    { cwdDir: runtime.canonicalDir },
  );
  assert.equal(outcome.status, "started");
  return outcome.status === "started" ? outcome.chatId : "";
}

describe("server live health (52-01, HEALTH-01)", () => {
  it("live health pushes the stalled detail to the presenting chat and clears on progress", async function () {
    this.timeout(90_000);
    const server = await recoveryServer();
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      client.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(client, server);

      const from = client.frames.length;
      await send(client, server, chatId, "stay silent");

      const stalled = await client.waitFor(
        frame => isHealth(frame) && frame.chatId === chatId && frame.health !== null,
        "possibly-stalled health",
        from,
      );
      assertStallHealth(stalled.health);

      // Observe-only: no cancel, stop or ended effect follows the fact.
      const afterStall = client.frames.length;
      const cleared = await client.waitFor(
        frame => isHealth(frame) && frame.chatId === chatId && frame.health === null,
        "healthy health after progress",
        afterStall,
      );
      assert.equal(cleared.health, null);
      const effects = client.frames.slice(afterStall).filter(frame =>
        frame.t === "stop/ended"
        || (frame.t === "turn" && frame.phase === "cancelRequested"),
      );
      assert.deepEqual(effects, [], "a health fact never cancels or stops the turn");
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("a connection presenting another chat receives zero health frames", async function () {
    this.timeout(90_000);
    const server = await recoveryServer();
    let watcher: WsClient | undefined;
    let owner: WsClient | undefined;
    try {
      watcher = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      watcher.send({ command: "webview/ready", projectId: server.projectId });
      const watched = await launch(watcher, server);

      const ownedChatId = await startSecondChat(server);
      assert.notEqual(watched.chatId, ownedChatId);

      owner = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      owner.send({ command: "webview/ready", projectId: server.projectId });
      const activated = owner.frames.length;
      owner.send({ command: "overview/activate", projectId: server.projectId, chatId: ownedChatId });
      await owner.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === ownedChatId, "owner show-chat", activated);

      const from = watcher.frames.length;
      await send(owner, server, ownedChatId, "stay silent");
      const stalled = await owner.waitFor(
        frame => isHealth(frame) && frame.chatId === ownedChatId && frame.health !== null,
        "owner stall",
        from,
      );
      assert.ok(stalled.health !== null);

      // Negative evidence: the watcher's chat is healthy and never develops a
      // frame for the other chat.
      await delay(500);
      const foreign = watcher.frames.slice(from).filter(frame => isHealth(frame) && frame.chatId === ownedChatId);
      assert.deepEqual(foreign, [], "a non-presented chat's health never crosses the connection");
    } finally {
      watcher?.ws.terminate();
      owner?.ws.terminate();
      await server.dispose();
    }
  });

  it("presentation carries the current health in the snapshot tail exactly once", async function () {
    this.timeout(90_000);
    const server = await recoveryServer();
    let owner: WsClient | undefined;
    let joiner: WsClient | undefined;
    try {
      owner = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      owner.send({ command: "webview/ready", projectId: server.projectId });
      await launch(owner, server);
      const chatId = await startSecondChat(server);
      const presented = owner.frames.length;
      owner.send({ command: "overview/activate", projectId: server.projectId, chatId });
      await owner.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId, "owner presents second chat", presented);

      await send(owner, server, chatId, "stay silent");
      await owner.waitFor(
        frame => isHealth(frame) && frame.chatId === chatId && frame.health !== null,
        "stall before join",
      );

      joiner = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      joiner.send({ command: "webview/ready", projectId: server.projectId });
      const from = joiner.frames.length;
      joiner.send({ command: "overview/activate", projectId: server.projectId, chatId });
      await joiner.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId, "joined show-chat", from);
      const carried = await joiner.waitFor(
        frame => isHealth(frame) && frame.chatId === chatId && frame.health !== null,
        "carried health",
        from,
      );
      assertStallHealth(carried.health);
      // The presentation burst ends at the carried frame; a later elapsed-second
      // update is a live change, not a re-render of the snapshot tail.
      const carriedAt = joiner.frames.indexOf(carried);
      assert.notEqual(carriedAt, -1, "the carried frame is retained in the client log");
      const healthFrames = joiner.frames
        .slice(from, carriedAt + 1)
        .filter(frame => isHealth(frame) && frame.chatId === chatId);
      assert.equal(healthFrames.length, 1, "presentation carries the fact once, not on every re-render");
    } finally {
      owner?.ws.terminate();
      joiner?.ws.terminate();
      await server.dispose();
    }
  });
});

// ---------------------------------------------------------------------------
// 52-03 (HEALTH-02): explicit restart, crash reconnect, retry and per-tab
// lease isolation. Real sockets and a real child agent throughout.
// ---------------------------------------------------------------------------

const restartFrame = (chatId: string, armed: boolean) => (frame: Frame): boolean =>
  frame.t === "restart" && frame.chatId === chatId && (frame.confirmRestart === true) === armed;

const noticeFrames = (client: WsClient, from: number): Frame[] =>
  client.frames.slice(from).filter(frame => frame.t === "notice");

const pidCount = async (server: Server): Promise<number> =>
  (await server.markerLines()).filter(line => line.startsWith("pid:")).length;

const promptStartCount = async (server: Server): Promise<number> =>
  (await server.markerLines()).filter(line => line.startsWith("prompt-start:")).length;

/** Run a prompt that stays running until it is cancelled. */
async function startRunningTurn(client: WsClient, server: Server, chatId: string): Promise<void> {
  const from = client.frames.length;
  await send(client, server, chatId, "hold this turn");
  await server.waitForMarker(lines => lines.some(line => line.startsWith("prompt-start:hold")) , "prompt start");
  // `hold` resolves only on session/cancel; the turn is running from here on.
  void from;
}

describe("server explicit recovery (52-03, HEALTH-02)", () => {
  it("explicit restart restores the same chat via session/resume and retains the draft without a prompt replay", async function () {
    this.timeout(120_000);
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
    this.timeout(120_000);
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
      assert.match(String(notice.text), /^Reconnect refused: the current agent definition for "stall" has not been consented/);
      assert.deepEqual(client.frames.slice(from).filter(frame => restartFrame(chatId, true)(frame)), [], "no lease is armed");

      // A follow-up confirm is refused by the validator — nothing was armed.
      const before = await pidCount(server);
      const confirmFrom = client.frames.length;
      client.send({ command: "recovery/restart-confirm", projectId: server.projectId, chatId });
      await delay(300);
      assert.deepEqual(noticeFrames(client, confirmFrom), [], "nothing is armed, so no confirm notice");
      assert.equal(await pidCount(server), before, "the refused request spawns nothing");
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("a confirm-time refusal posts exactly one verbatim notice, consumes the lease and spawns nothing", async function () {
    this.timeout(120_000);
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
      assert.match(String(notice.text), /^Reconnect refused: the current agent definition for "stall" has not been consented/);
      await delay(300);
      assert.equal(noticeFrames(client, from).length, 1, "exactly one notice per activation");
      assert.equal(await pidCount(server), before, "a refused restart spawns nothing");

      // The lease was consumed before the refusal — a second confirm is inert.
      const again = client.frames.length;
      client.send({ command: "recovery/restart-confirm", projectId: server.projectId, chatId });
      await delay(300);
      assert.deepEqual(noticeFrames(client, again), [], "the consumed lease yields no second notice");
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("crash-row reconnect restores the same chat through the replacement connection", async function () {
    this.timeout(120_000);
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
      await delay(700);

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
    this.timeout(150_000);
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
      await delay(200);
      const otherFrom = other.frames.length;

      // Tab A arms; tab B sees no armed frame.
      const armed = owner.frames.length;
      owner.send({ command: "recovery/restart-request", projectId: server.projectId, chatId });
      await owner.waitFor(restartFrame(chatId, true), "owner armed", armed);
      await delay(200);
      assert.deepEqual(
        other.frames.slice(otherFrom).filter(frame => restartFrame(chatId, true)(frame)),
        [],
        "the armed confirmation is projected to the arming tab only",
      );

      // Tab B's confirm for A's lease is refused by the validator: no effect.
      const beforeForeign = await pidCount(server);
      other.send({ command: "recovery/restart-confirm", projectId: server.projectId, chatId });
      await delay(300);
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
      assert.match(String(stale.text), /no longer valid/);
      await delay(300);
      assert.equal(noticeFrames(other, lateFrom).length, 1, "exactly one stale notice");
      assert.equal(await pidCount(server), beforeRestart + 1, "the loser restarts nothing");
    } finally {
      owner?.ws.terminate();
      other?.ws.terminate();
      await server.dispose();
    }
  });

  it("recovery/retry re-presents the chat after a failed restoration and never terminates the server", async function () {
    this.timeout(150_000);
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
    this.timeout(120_000);
    const server = await recoveryServer({ SMOKE_RESTORE_SESSION: "resume" });
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      client.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(client, server);
      await startRunningTurn(client, server, chatId);

      client.send({ command: "overview/cancel-turn", projectId: server.projectId, chatId });
      await server.waitForMarker(lines => lines.includes("session-cancel"), "agent receives the cancel");
      await delay(800);

      // No active turn now: the command is a logged no-op, never a throw.
      const noTurnFrom = client.frames.length;
      client.send({ command: "overview/cancel-turn", projectId: server.projectId, chatId });
      await delay(300);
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

// 52-04 (HEALTH-02): the browser advertises only actions whose server
// commands exist for that root — no dead control is ever rendered.
type OverviewCard = { chatId: string; permittedActions: readonly string[] };

function overviewCardOf(frame: Frame, chatId: string): OverviewCard | undefined {
  if (frame.t !== "overview") return undefined;
  const snapshot = frame.snapshot as { cards?: OverviewCard[] } | undefined;
  return snapshot?.cards?.find(card => card.chatId === chatId);
}

function lastOverviewCard(client: WsClient, chatId: string): OverviewCard {
  for (const frame of [...client.frames].reverse()) {
    const card = overviewCardOf(frame, chatId);
    if (card !== undefined) return card;
  }
  throw new Error(`no overview card for ${chatId}`);
}

describe("browser overview action hints (52-04, HEALTH-02)", () => {
  it("advertises cancel-turn and restart-request exactly while their commands are live", async function () {
    this.timeout(120_000);
    const server = await recoveryServer();
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      client.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(client, server);
      await client.waitFor(frame => overviewCardOf(frame, chatId) !== undefined, "initial overview card");

      const idle = lastOverviewCard(client, chatId);
      assert.ok(!idle.permittedActions.includes("cancel-turn"), "no Cancel turn without an active turn");
      assert.ok(!idle.permittedActions.includes("restart-request"), "no Restart… without a live offer");

      await startRunningTurn(client, server, chatId);
      await client.waitFor(
        frame => overviewCardOf(frame, chatId)?.permittedActions.includes("restart-request") === true,
        "live action hints",
      );
      const live = lastOverviewCard(client, chatId);
      assert.ok(live.permittedActions.includes("cancel-turn"), "active turn gains Cancel turn");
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

// ---------------------------------------------------------------------------
// 52-05 (HEALTH-02): fresh context is explicit. The recovery card's in-chat
// confirmation creates the new chat with the same agent and directory, keeps
// the old chat and transcript, and moves the unsent draft only on success.
// ---------------------------------------------------------------------------

const pendingNewSessionFrame = (chatId: string, confirm: boolean) => (frame: Frame): boolean =>
  frame.t === "recovery" && frame.chatId === chatId && (frame.confirmNewSession === true) === confirm;

const sessionNewCount = async (server: Server): Promise<number> =>
  (await server.markerLines()).filter(line => line === "session-new").length;

/** Drive the chat into the retryable restore-failed binding (offers new session). */
async function reachRestoreFailed(client: WsClient, server: Server, chatId: string): Promise<void> {
  await startRunningTurn(client, server, chatId);
  const armed = client.frames.length;
  client.send({ command: "recovery/restart-request", projectId: server.projectId, chatId });
  await client.waitFor(restartFrame(chatId, true), "armed restart", armed);
  const from = client.frames.length;
  client.send({ command: "recovery/restart-confirm", projectId: server.projectId, chatId });
  await client.waitFor(
    frame => frame.t === "recovery" && frame.chatId === chatId && frame.kind === "restore-failed",
    "restore-failed recovery card",
    from,
  );
}

describe("new session (52-05, HEALTH-02)", () => {
  it("arms the confirm variant without creating a chat and transfers the draft only after creation", async function () {
    this.timeout(120_000);
    const server = await recoveryServer({ SMOKE_RESTORE_SESSION: "resume", SMOKE_RESTORE_FAIL: "1" });
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      client.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(client, server);
      await reachRestoreFailed(client, server, chatId);

      const draftText = "unsent fresh-session draft";
      client.send({ command: "chat/draft", projectId: server.projectId, chatId, text: draftText });
      const beforeSessions = await sessionNewCount(server);
      const beforePrompts = await promptStartCount(server);

      const armedFrom = client.frames.length;
      client.send({ command: "recovery/new-session", projectId: server.projectId, chatId });
      await client.waitFor(pendingNewSessionFrame(chatId, true), "confirm variant", armedFrom);
      await delay(300);
      assert.equal(await sessionNewCount(server), beforeSessions, "arming creates nothing");

      const confirmFrom = client.frames.length;
      client.send({ command: "recovery/new-session-confirm", projectId: server.projectId, chatId });
      const created = await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId !== chatId,
        "the new chat is presented to this connection",
        confirmFrom,
      );
      const newChatId = String(created.chatId);
      const restored = await client.waitFor(
        frame => frame.t === "tab/restore" && frame.chatId === newChatId,
        "the draft transferred once to the new chat",
        confirmFrom,
      );
      assert.equal((restored as { draft?: string }).draft, draftText);
      // Starting the chat is host-level; the ACP session is minted at the
      // first explicit send, so a fresh session issues no session/new here.
      assert.equal(await sessionNewCount(server), beforeSessions, "nothing is auto-sent");
      assert.equal(await promptStartCount(server), beforePrompts, "nothing is auto-sent");

      const runtime = server.runtime.server.projects.get(server.projectId)!;
      const app = runtime.application()!;
      const oldEntry = app.registry.get(chatId)!;
      const newEntry = app.registry.get(newChatId)!;
      assert.equal(newEntry.agentName, oldEntry.agentName, "the new chat keeps the agent");
      assert.equal(newEntry.cwd, oldEntry.cwd, "the new chat keeps the directory");
      assert.notEqual(newChatId, chatId);
      assert.ok(app.registry.get(chatId) !== undefined, "the old chat remains live");

      // The draft moved: the old chat no longer retains it.
      const oldFrom = client.frames.length;
      client.send({ command: "overview/activate", projectId: server.projectId, chatId });
      const oldShow = await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId,
        "old chat re-presented",
        oldFrom,
      );
      assert.equal("draft" in oldShow, false, "the transferred draft left the old chat");
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("cancel clears the pending confirmation and a late confirm yields one stale notice", async function () {
    this.timeout(120_000);
    const server = await recoveryServer({ SMOKE_RESTORE_SESSION: "resume", SMOKE_RESTORE_FAIL: "1" });
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      client.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(client, server);
      await reachRestoreFailed(client, server, chatId);
      const beforeSessions = await sessionNewCount(server);

      const armedFrom = client.frames.length;
      client.send({ command: "recovery/new-session", projectId: server.projectId, chatId });
      await client.waitFor(pendingNewSessionFrame(chatId, true), "confirm variant", armedFrom);

      const cancelFrom = client.frames.length;
      client.send({ command: "recovery/new-session-cancel", projectId: server.projectId, chatId });
      await client.waitFor(pendingNewSessionFrame(chatId, false), "confirm variant dismissed", cancelFrom);
      await delay(200);
      assert.equal(await sessionNewCount(server), beforeSessions, "cancelling creates nothing");

      // The host-owned confirmation was consumed: a repeated choice is stale.
      const lateFrom = client.frames.length;
      client.send({ command: "recovery/new-session-confirm", projectId: server.projectId, chatId });
      const stale = await client.waitFor(frame => frame.t === "notice", "stale notice", lateFrom);
      assert.equal(String(stale.text), "That new-session confirmation is no longer valid. Nothing was created.");
      await delay(300);
      assert.equal(noticeFrames(client, lateFrom).length, 1, "exactly one stale notice");
      assert.equal(await sessionNewCount(server), beforeSessions, "a stale confirm creates nothing");
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("a refused creation posts one error notice and keeps the unsent draft in the old chat", async function () {
    this.timeout(120_000);
    const server = await recoveryServer({ SMOKE_RESTORE_SESSION: "resume", SMOKE_RESTORE_FAIL: "1" });
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      client.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(client, server);
      await reachRestoreFailed(client, server, chatId);

      const draftText = "still mine after the refusal";
      client.send({ command: "chat/draft", projectId: server.projectId, chatId, text: draftText });
      const armedFrom = client.frames.length;
      client.send({ command: "recovery/new-session", projectId: server.projectId, chatId });
      await client.waitFor(pendingNewSessionFrame(chatId, true), "confirm variant", armedFrom);

      server.runtime.server.projects.get(server.projectId)!.consent.revoke("stall", server.agentDefinition);
      const beforeSessions = await sessionNewCount(server);
      const from = client.frames.length;
      client.send({ command: "recovery/new-session-confirm", projectId: server.projectId, chatId });
      const notice = await client.waitFor(frame => frame.t === "notice", "creation refusal notice", from);
      assert.equal(
        String(notice.text),
        'Could not start a new session: launch consent is required for "stall". Your unsent message is still in this chat.',
      );
      await delay(300);
      assert.equal(noticeFrames(client, from).length, 1, "exactly one refusal notice");
      assert.equal(await sessionNewCount(server), beforeSessions, "a refused creation spawns nothing");
      const consent = client.frames.slice(from).find(
        frame => frame.t === "view" && frame.view === "consent" && frame.agentName === "stall",
      );
      assert.ok(consent, "the revoked definition's consent card opens");

      // Return to the old chat; it kept its draft: a resync re-installs it verbatim.
      const activateFrom = client.frames.length;
      client.send({ command: "overview/activate", projectId: server.projectId, chatId });
      await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId,
        "old chat presented",
        activateFrom,
      );
      const resyncFrom = client.frames.length;
      client.send({ command: "chat/resync", projectId: server.projectId, chatId });
      const restore = await client.waitFor(
        frame => frame.t === "tab/restore" && frame.chatId === chatId,
        "old chat draft retained",
        resyncFrom,
      );
      assert.equal((restore as { draft?: string }).draft, draftText);
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("goes back to the old chat when the agent of the new one dies at start", async function () {
    this.timeout(120_000);
    const directory = await mkdtemp(join(tmpdir(), "schaltpult-recovery-"));
    const exitFile = join(directory, "exit");
    const server = await recoveryServer({ SMOKE_RESTORE_SESSION: "resume", SMOKE_RESTORE_FAIL: "1", SMOKE_EXIT_AT_START_FILE: exitFile });
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      client.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(client, server);
      await reachRestoreFailed(client, server, chatId);
      await writeFile(exitFile, "");
      const armedFrom = client.frames.length;
      client.send({ command: "recovery/new-session", projectId: server.projectId, chatId });
      await client.waitFor(pendingNewSessionFrame(chatId, true), "confirm variant", armedFrom);
      const from = client.frames.length;
      client.send({ command: "recovery/new-session-confirm", projectId: server.projectId, chatId });
      const created = await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId !== chatId,
        "the new chat is presented",
        from,
      );
      await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId,
        "the old chat is presented again",
        client.frames.indexOf(created) + 1,
      );
      await client.waitFor(frame => frame.t === "notice" && frame.tone === "error", "the failure notice", from);
      assert.equal(client.frames.slice(from).some(frame => frame.t === "stop/ended"), false, "a failed start is not a stop");
    } finally {
      client?.ws.terminate();
      await server.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("tells the tab when another tab stops the new chat", async function () {
    this.timeout(120_000);
    const server = await recoveryServer({ SMOKE_RESTORE_SESSION: "resume", SMOKE_RESTORE_FAIL: "1" });
    let client: WsClient | undefined;
    let other: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      client.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(client, server);
      await reachRestoreFailed(client, server, chatId);
      const armedFrom = client.frames.length;
      client.send({ command: "recovery/new-session", projectId: server.projectId, chatId });
      await client.waitFor(pendingNewSessionFrame(chatId, true), "confirm variant", armedFrom);
      const from = client.frames.length;
      client.send({ command: "recovery/new-session-confirm", projectId: server.projectId, chatId });
      const created = await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId !== chatId,
        "the new chat is presented",
        from,
      );
      const newChatId = String(created.chatId);
      await server.waitForChatReady(newChatId);

      other = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      other.send({ command: "webview/ready", projectId: server.projectId });
      const shown = other.frames.length;
      other.send({ command: "overview/activate", projectId: server.projectId, chatId: newChatId });
      await other.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === newChatId, "shown in the other tab", shown);
      const stopFrom = client.frames.length;
      other.send({ command: "chat/stop", projectId: server.projectId, chatId: newChatId });
      await client.waitFor(frame => frame.t === "stop/ended" && frame.chatId === newChatId, "the end of the chat", stopFrom);
    } finally {
      client?.ws.terminate();
      other?.ws.terminate();
      await server.dispose();
    }
  });
});

// ---------------------------------------------------------------------------
// 52-05 (HEALTH-02): the restoration window keeps the retained transcript
// mounted, suppresses the retiring generation's ops, and settles every
// presenting connection with exactly one fresh snapshot base.
// ---------------------------------------------------------------------------

const chatSnapshot = (chatId: string) => (frame: Frame): boolean =>
  frame.t === "snapshot" && frame.chatId === chatId;

/** Seed one settled turn so the transcript holds real rows. */
async function seedRows(client: WsClient, server: Server, chatId: string): Promise<void> {
  await send(client, server, chatId, "seed the retained rows");
  await server.waitForMarker(lines => lines.includes("prompt-progress-delayed"), "seed turn started");
  await delay(PROGRESS_DELAY_MS + 500);
}

/** Crash the agent so the crash-row Reconnect (chat/reconnect) is reachable. */
async function crashChat(client: WsClient, server: Server, chatId: string): Promise<void> {
  await send(client, server, chatId, "die now");
  await server.waitForMarker(lines => lines.includes("prompt-crash"), "agent crash");
  await delay(700);
}

type TranscriptItem = { id?: unknown; type?: unknown };

/** A fresh process reports its own stderr lifecycle rows; they are not chat
 * transcript rows and never part of the duplication guarantees. */
const chatRowIds = (snapshot: Frame): string[] =>
  (snapshot.items as TranscriptItem[])
    .filter(item => item.type !== "stderr")
    .map(item => String(item.id));

/** The live chat-row ids, read through the shipped resync snapshot. */
async function baselineRows(client: WsClient, server: Server, chatId: string): Promise<string[]> {
  const from = client.frames.length;
  client.send({ command: "chat/resync", projectId: server.projectId, chatId });
  const snapshot = await client.waitFor(chatSnapshot(chatId), "baseline resync snapshot", from);
  // The install is one synchronous burst: snapshot first, `tab/restore` last.
  // Wait for the terminal frame too, so the episode under test is measured from
  // a quiescent baseline instead of counting this install's tail as its second.
  await client.waitFor(
    frame => frame.t === "tab/restore" && frame.chatId === chatId,
    "baseline resync tail",
    from,
  );
  return chatRowIds(snapshot);
}

const foreignOps = (frames: Frame[]): Frame[] => frames.filter(frame =>
  frame.t === "op" && ((frame.op as { item?: { type?: unknown } }).item?.type !== "stderr"),
);

/** Ops observed BEFORE the terminal snapshot — i.e. inside the window. A
 * failure notice appended after the terminal binding is live content, not a
 * replayed row. */
function foreignOpsBeforeSnapshot(client: WsClient, from: number, chatId: string): Frame[] {
  const frames = client.frames.slice(from);
  const index = frames.findIndex(chatSnapshot(chatId));
  const window = index < 0 ? frames : frames.slice(0, index);
  return foreignOps(window.filter(frame => frame.chatId === chatId));
}

describe("restoration window (52-05, HEALTH-02)", () => {
  it("suppresses ops and installs exactly one same-row snapshot on resume", async function () {
    this.timeout(120_000);
    const server = await recoveryServer({ SMOKE_RESTORE_SESSION: "resume", SMOKE_CRASH_ON_PROMPT: "1" });
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      client.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(client, server);
      await seedRows(client, server, chatId);
      await crashChat(client, server, chatId);
      const baseline = await baselineRows(client, server, chatId);
      assert.ok(baseline.length > 0, "the retained transcript holds rows");

      const from = client.frames.length;
      client.send({ command: "chat/reconnect", projectId: server.projectId, chatId });
      await server.waitForMarker(lines => lines.some(line => line.startsWith("session-resume:")), "same-chat restore");
      const snapshot = await client.waitFor(chatSnapshot(chatId), "restoration snapshot", from);
      assert.deepEqual(chatRowIds(snapshot), baseline, "resume yields the same rows");
      await delay(600);

      const frames = client.frames.slice(from);
      assert.equal(frames.filter(chatSnapshot(chatId)).length, 1, "exactly one snapshot base");
      assert.equal(frames.filter(frame => frame.t === "tab/restore" && frame.chatId === chatId).length, 1, "exactly one tail");
      assert.deepEqual(foreignOpsBeforeSnapshot(client, from, chatId), [], "no ops reach the replacement");
      assert.deepEqual(frames.filter(frame => frame.t === "view" && frame.view === "show-chat"), [], "no remount or empty flash");
      assert.deepEqual(frames.filter(frame => frame.t === "notice"), [], "the re-present announces nothing");
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("replaces the retained rows exactly once on load", async function () {
    this.timeout(120_000);
    const server = await recoveryServer({ SMOKE_RESTORE_SESSION: "load", SMOKE_CRASH_ON_PROMPT: "1" });
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      client.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(client, server);
      await seedRows(client, server, chatId);
      await crashChat(client, server, chatId);
      const baseline = await baselineRows(client, server, chatId);
      assert.ok(baseline.length > 0, "the retained transcript holds rows");

      const from = client.frames.length;
      client.send({ command: "chat/reconnect", projectId: server.projectId, chatId });
      await server.waitForMarker(lines => lines.some(line => line.startsWith("session-load:")), "same-chat load");
      const snapshot = await client.waitFor(chatSnapshot(chatId), "load restoration snapshot", from);
      // The fixture replays nothing, so the staged replacement commits empty —
      // proof the retained rows were replaced, not appended onto.
      assert.deepEqual(chatRowIds(snapshot), [], "load replaces the retained rows");
      await delay(600);

      const frames = client.frames.slice(from);
      assert.equal(frames.filter(chatSnapshot(chatId)).length, 1, "exactly one snapshot base");
      assert.equal(frames.filter(frame => frame.t === "tab/restore" && frame.chatId === chatId).length, 1, "exactly one tail");
      assert.deepEqual(foreignOpsBeforeSnapshot(client, from, chatId), [], "no ops reach the replacement");
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("rolls back to the pre-restore rows exactly once and keeps the crash row unique", async function () {
    this.timeout(120_000);
    const server = await recoveryServer({ SMOKE_RESTORE_SESSION: "resume", SMOKE_RESTORE_FAIL: "1", SMOKE_CRASH_ON_PROMPT: "1" });
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      client.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(client, server);
      await seedRows(client, server, chatId);
      await crashChat(client, server, chatId);
      const baseline = await baselineRows(client, server, chatId);
      assert.ok(baseline.length > 0);

      const from = client.frames.length;
      client.send({ command: "chat/reconnect", projectId: server.projectId, chatId });
      await client.waitFor(
        frame => frame.t === "recovery" && frame.chatId === chatId && frame.kind === "restore-failed",
        "failed restoration fact",
        from,
      );
      const snapshot = await client.waitFor(chatSnapshot(chatId), "rollback snapshot", from);
      assert.deepEqual(chatRowIds(snapshot), baseline, "rollback yields the pre-restore rows exactly once");
      assert.equal(new Set(chatRowIds(snapshot)).size, chatRowIds(snapshot).length, "no duplicate row (the crash row stays unique)");
      await delay(600);

      const frames = client.frames.slice(from);
      assert.equal(frames.filter(chatSnapshot(chatId)).length, 1, "exactly one snapshot base");
      assert.equal(frames.filter(frame => frame.t === "tab/restore" && frame.chatId === chatId).length, 1, "exactly one tail");
      assert.deepEqual(foreignOpsBeforeSnapshot(client, from, chatId), [], "no replayed rows");
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("settles every presenting connection once when two sockets show the chat", async function () {
    this.timeout(150_000);
    const server = await recoveryServer({ SMOKE_RESTORE_SESSION: "resume", SMOKE_CRASH_ON_PROMPT: "1" });
    let owner: WsClient | undefined;
    let other: WsClient | undefined;
    try {
      owner = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      owner.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(owner, server);
      await seedRows(owner, server, chatId);
      await crashChat(owner, server, chatId);
      const baseline = await baselineRows(owner, server, chatId);

      other = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      other.send({ command: "webview/ready", projectId: server.projectId });
      const joined = other.frames.length;
      other.send({ command: "overview/activate", projectId: server.projectId, chatId });
      await other.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId,
        "second socket presents the chat",
        joined,
      );
      await delay(300);

      const ownerFrom = owner.frames.length;
      const otherFrom = other.frames.length;
      owner.send({ command: "chat/reconnect", projectId: server.projectId, chatId });
      await server.waitForMarker(lines => lines.some(line => line.startsWith("session-resume:")), "same-chat restore");
      const ownerSnapshot = await owner.waitFor(chatSnapshot(chatId), "owner snapshot", ownerFrom);
      const otherSnapshot = await other.waitFor(chatSnapshot(chatId), "second socket snapshot", otherFrom);
      assert.deepEqual(chatRowIds(ownerSnapshot), baseline);
      assert.deepEqual(chatRowIds(otherSnapshot), baseline);
      await delay(600);

      for (const [label, client, from] of [["owner", owner, ownerFrom], ["second", other, otherFrom]] as const) {
        const frames = client.frames.slice(from).filter(frame => frame.chatId === chatId);
        assert.equal(frames.filter(chatSnapshot(chatId)).length, 1, `${label}: exactly one snapshot`);
        assert.equal(frames.filter(frame => frame.t === "tab/restore").length, 1, `${label}: exactly one tail`);
        assert.deepEqual(foreignOpsBeforeSnapshot(client, from, chatId), [], `${label}: no replayed op`);
      }
    } finally {
      owner?.ws.terminate();
      other?.ws.terminate();
      await server.dispose();
    }
  });
});
