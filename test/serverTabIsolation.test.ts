import assert from "node:assert/strict";
import {writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startStandaloneFixture } from "./support/isolatedServer.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import { isTabNoticeFrame, messageOf, tabNoticeChatIdOf } from "./support/tabNotices.js";
import { launchViaConsent } from "./support/standaloneApi.js";
import { delay } from "./support/ticks.js";
import { SMOKE_AGENT, smokeAgentDefinition } from "./support/smokeAgents.js";
import { tabHarness } from "./support/tabHarness.js";

async function isolationServer() {
  let otherDir = "";
  const server = await startStandaloneFixture({
    port: 0,
    markerTimeoutMs: 10_000,
    prepare: async paths => { otherDir = await paths.projectDir("other-"); },
    agents: (_paths, markerPath) => {
      const env: Record<string, string> = { SMOKE_MARKER: markerPath };
      const agentDefinition = (displayName: string) => smokeAgentDefinition({ script: SMOKE_AGENT, displayName, env });
      return { one: agentDefinition("Agent One"), two: agentDefinition("Agent Two") };
    },
  });
  const other = await server.selectProject(otherDir);
  return {
    runtime: server.runtime,
    origin: server.origin,
    cookie: server.cookie,
    project: server.project,
    other,
    chats: server.chats,
    markerLines: server.markerLines,
    waitForMarker: server.waitForMarker,
    dispose: server.dispose,
  };
}

type Server = Awaited<ReturnType<typeof isolationServer>>;

/** Launch one agent from this connection, answering its consent card. */
const launch = (client: WsClient, server: Server, name: string): Promise<{ chatId: string }> =>
  launchViaConsent(client, server.project.projectId, name);

const noticeCode = (frame: Frame): string | undefined => messageOf(frame).code;

const chatFrames = (client: WsClient, chatId: string, from = 0): Frame[] =>
  client.frames.slice(from).filter(frame =>
    frame.chatId === chatId
    && (frame.t === "view" || frame.t === "snapshot" || frame.t === "interactions" || frame.t === "op"));

describe("independent project tabs (48-01, TAB-01/TAB-02)", () => {
  it("a launcher tab is never presented another tab's root and gets one created notice", async function () {
    this.timeout(60_000);
    const server = await isolationServer();
    let clientA: WsClient | undefined;
    let clientB: WsClient | undefined;
    try {
      clientA = await connectClient(server.origin, server.cookie);
      clientB = await connectClient(server.origin, server.cookie);
      const tabA = tabHarness({ client: clientA, projectId: server.project.projectId });
      const tabB = tabHarness({ client: clientB, projectId: server.project.projectId });
      await tabA.launcherTab();
      const from = clientA.frames.length;
      const created = await launch(clientB, server, "one");
      const notice = await clientA.waitFor(
        frame => isTabNoticeFrame(frame) && noticeCode(frame) === "tab.created",
        "created notice",
        from,
      );

      // One quiet, attributed notice naming the shared title.
      assert.equal(noticeCode(notice), "tab.created");
      assert.equal(tabNoticeChatIdOf(notice), created.chatId, "the notice names the created conversation");
      assert.notEqual(clientB.tabId, clientA.tabId, "each connection mints its own tabId");
      assert.equal(
        messageOf(notice).text,
        `Created in another tab: ${tabA.cardTitleOf(created.chatId, from)}.`,
        "the notice names the card's own title",
      );
      assert.equal(tabA.notices(from).length, 1);

      // No presentation and no transcript frame for the other tab's root.
      assert.deepEqual(
        chatFrames(clientA, created.chatId, from).filter(frame => frame.t === "view" || frame.t === "snapshot"),
        [],
        "the launcher tab receives no view or snapshot for the other tab's chat",
      );
      assert.ok(
        clientA.frames.slice(from).every(frame => frame.t !== "view" || frame.view !== "show-chat"),
        "the launcher tab's view never changed",
      );
      // The acting tab is silent about its own create.
      assert.deepEqual(tabB.notices(), []);

      // TAB-01: one runtime, one process per root, one registry.
      await server.waitForMarker(lines => lines.filter(line => line === "initialize").length >= 1, "agent initialized");
      assert.equal(server.chats().length, 1, "one live chat, not one per tab");
      assert.equal((await server.markerLines()).filter(line => line === "agent-started").length, 1);
      assert.equal(tabA.cardTitles(from).length, 1, "both tabs see the same single card");
    } finally {
      clientA?.ws.terminate();
      clientB?.ws.terminate();
      await server.dispose();
    }
  });

  it("a tab that follows its selection to another project keeps overviewRev monotonic", async function () {
    this.timeout(60_000);
    const server = await isolationServer();
    let clientA: WsClient | undefined;
    let clientB: WsClient | undefined;
    try {
      clientA = await connectClient(server.origin, server.cookie);
      clientB = await connectClient(server.origin, server.cookie);
      const tabA = tabHarness({ client: clientA, projectId: server.project.projectId });
      const tabB = tabHarness({ client: clientB, projectId: server.project.projectId });
      await tabA.launcherTab();
      const created = await launch(clientB, server, "one");
      // Two revisions on the first binding: the created card, then its rename.
      const renamedFrom = clientA.frames.length;
      tabB.rename(created.chatId, "Renamed root");
      await clientA.waitFor(
        frame => frame.t === "overview" && JSON.stringify(frame.snapshot).includes("Renamed root"),
        "renamed roots snapshot",
        renamedFrom,
      );
      const revs = clientA.frames
        .filter(frame => frame.t === "overview")
        .map(frame => Number((frame.snapshot as { overviewRev?: number }).overviewRev ?? -1));
      const lastRevOfFirst = revs.at(-1) ?? -1;
      assert.ok(lastRevOfFirst > 1, "the first project published more than one revision");

      // An idle tab may follow its selection: the browser keeps the highest
      // revision it applied, so the new project's counter must not restart.
      const rebindFrom = clientA.frames.length;
      clientA.send({ command: "webview/ready", projectId: server.other.projectId });
      const rebound = await clientA.waitFor(frame => frame.t === "overview", "roots snapshot of the new project", rebindFrom);
      const reboundRev = Number((rebound.snapshot as { overviewRev?: number }).overviewRev);
      assert.ok(
        reboundRev > lastRevOfFirst,
        `the rebound snapshot must outrank the previous project's revision (${reboundRev} > ${lastRevOfFirst})`,
      );
      // And it is the new project's empty rail, not the old project's cards.
      const cards = (rebound.snapshot as { cards?: Array<{ chatId: string }> }).cards ?? [];
      assert.deepEqual(cards, [], "the rebound rail holds no card of the previous project");
    } finally {
      clientA?.ws.terminate();
      clientB?.ws.terminate();
      await server.dispose();
    }
  });

  it("an unanswered consent card survives another tab's create", async function () {
    this.timeout(60_000);
    const server = await isolationServer();
    let clientA: WsClient | undefined;
    let clientB: WsClient | undefined;
    try {
      clientA = await connectClient(server.origin, server.cookie);
      clientB = await connectClient(server.origin, server.cookie);
      const tabA = tabHarness({ client: clientA, projectId: server.project.projectId });
      const tabB = tabHarness({ client: clientB, projectId: server.project.projectId });
      // A stops at its own consent card and never accepts it.
      clientA.send({ command: "welcome/click", projectId: server.project.projectId, name: "one" });
      await clientA.waitFor(frame => frame.t === "view" && frame.view === "consent", "A consent");
      const from = clientA.frames.length;

      const created = await launch(clientB, server, "two");
      const notice = await clientA.waitFor(
        frame => isTabNoticeFrame(frame) && noticeCode(frame) === "tab.created",
        "created notice",
        from,
      );
      assert.equal(noticeCode(notice), "tab.created");
      assert.equal(tabNoticeChatIdOf(notice), created.chatId);

      // The consent surface is still the one this tab presented.
      assert.ok(
        clientA.frames.slice(from).every(frame => frame.t !== "view" || frame.view !== "show-chat"),
        "the consent card was not replaced",
      );
      assert.deepEqual(chatFrames(clientA, created.chatId, from), [], "no frame of the other root reaches the consent tab");
      assert.deepEqual(tabB.notices(), []);
    } finally {
      clientA?.ws.terminate();
      clientB?.ws.terminate();
      await server.dispose();
    }
  });

  it("a focused tab keeps its root and draft; create and rename only notify", async function () {
    this.timeout(90_000);
    const server = await isolationServer();
    let clientA: WsClient | undefined;
    let clientB: WsClient | undefined;
    try {
      clientA = await connectClient(server.origin, server.cookie);
      clientB = await connectClient(server.origin, server.cookie);
      const tabA = tabHarness({ client: clientA, projectId: server.project.projectId });
      const tabB = tabHarness({ client: clientB, projectId: server.project.projectId });
      const rootR = await launch(clientA, server, "one");
      // A's private draft on R — never part of any notice.
      const DRAFT = "tab-a-private-draft-3f9a";
      clientA.send({ command: "chat/draft", projectId: server.project.projectId, chatId: rootR.chatId, text: DRAFT });
      await delay(100);
      const from = clientA.frames.length;
      const fromB = clientB.frames.length;

      // B creates a second root; A's focus and draft stay exactly as they were.
      const rootS = await launch(clientB, server, "two");
      const created = await clientA.waitFor(
        frame => isTabNoticeFrame(frame) && noticeCode(frame) === "tab.created",
        "created notice",
        from,
      );
      assert.equal(noticeCode(created), "tab.created");
      assert.equal(tabNoticeChatIdOf(created), rootS.chatId);
      assert.deepEqual(
        chatFrames(clientA, rootS.chatId, from).filter(frame => frame.t === "view" || frame.t === "snapshot"),
        [],
        "A receives no view/snapshot for B's root",
      );
      assert.ok(
        clientA.frames.slice(from).every(frame => frame.t !== "view" || frame.view !== "show-chat"),
        "A's presented root never changed",
      );

      // B renames its root: one renamed notice with the new title, none for B.
      const renamedFrom = clientA.frames.length;
      const renamedBFrom = clientB.frames.length;
      tabB.rename(rootS.chatId, "Shared plan");
      const renamed = await clientA.waitFor(
        frame => isTabNoticeFrame(frame) && noticeCode(frame) === "tab.renamed",
        "renamed notice",
        renamedFrom,
      );
      assert.equal(messageOf(renamed).text, "Renamed in another tab: Shared plan.");
      assert.equal(tabNoticeChatIdOf(renamed), rootS.chatId);
      await delay(150);
      assert.equal(tabA.notices(renamedFrom).length, 1, "no second notice per event");
      assert.deepEqual(tabB.notices(renamedBFrom), [], "the acting tab is silent");

      // B activating its own root is silent presence-free behaviour.
      const activateFrom = clientA.frames.length;
      const activateBFrom = clientB.frames.length;
      tabB.activate(rootS.chatId);
      await clientB.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === rootS.chatId, "B activation", activateBFrom);
      await delay(150);
      assert.deepEqual(tabA.notices(activateFrom), [], "a selection never notifies");
      assert.deepEqual(
        clientA.frames.slice(activateFrom).filter(frame => frame.t === "view"),
        [],
        "a selection never sends a view frame to another tab",
      );

      // A's own switch away and back restores its exact draft; the draft text
      // never appears in any frame the other tab received.
      const backFrom = clientA.frames.length;
      tabA.activate(rootS.chatId);
      await clientA.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === rootS.chatId, "A switch", backFrom);
      const returnFrom = clientA.frames.length;
      tabA.activate(rootR.chatId);
      const restored = await clientA.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === rootR.chatId,
        "A return",
        returnFrom,
      );
      assert.equal(restored.draft, DRAFT, "A's own draft is restored verbatim");
      assert.equal(JSON.stringify(clientB.frames).includes(DRAFT), false, "the other tab never receives A's draft");
      assert.deepEqual(tabA.notices(returnFrom), [], "A's own switching is silent");

      // WR-01: B renames a root A created — the rename notice names what A
      // shows, and A's own origin check (not a self-created set) is what keeps
      // A silent about its own actions.
      const ownRenameFrom = clientA.frames.length;
      const ownRenameBFrom = clientB.frames.length;
      tabB.rename(rootR.chatId, "Renamed by the other tab");
      const ownRenamed = await clientA.waitFor(
        frame => isTabNoticeFrame(frame) && noticeCode(frame) === "tab.renamed" && tabNoticeChatIdOf(frame) === rootR.chatId,
        "renamed notice for a root this tab created",
        ownRenameFrom,
      );
      assert.equal(messageOf(ownRenamed).text, "Renamed in another tab: Renamed by the other tab.");
      await delay(150);
      assert.equal(tabA.notices(ownRenameFrom).length, 1, "exactly one notice for the other tab's rename");
      assert.deepEqual(tabB.notices(ownRenameBFrom), [], "the renaming tab stays silent");
      assert.equal(tabA.cardTitleOf(rootR.chatId, ownRenameFrom), "Renamed by the other tab");
    } finally {
      clientA?.ws.terminate();
      clientB?.ws.terminate();
      await server.dispose();
    }
  });

  it("a connection holding a chat keeps its project binding and refuses readiness elsewhere", async function () {
    this.timeout(60_000);
    const server = await isolationServer();
    let clientA: WsClient | undefined;
    try {
      clientA = await connectClient(server.origin, server.cookie);
      const tabA = tabHarness({ client: clientA, projectId: server.project.projectId });
      const root = await launch(clientA, server, "one");
      const from = clientA.frames.length;
      clientA.send({ command: "webview/ready", projectId: server.other.projectId });
      await delay(200);
      const frames = clientA.frames.slice(from);
      assert.deepEqual(frames.filter(frame => frame.t === "view"), [], "no presentation from the foreign project");
      // Own-project roots refreshes are legitimate while the agent's facts
      // advance; a snapshot from the foreign project would carry none of this
      // connection's chats.
      const foreignRoots = frames.filter(frame =>
        frame.t === "overview" && !JSON.stringify(frame.snapshot).includes(root.chatId));
      assert.deepEqual(foreignRoots, [], "no roots snapshot from the foreign project");
      // The held binding still wins for its own project.
      const ownFrom = clientA.frames.length;
      tabA.activate(root.chatId);
      await clientA.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === root.chatId,
        "own project activation",
        ownFrom,
      );
    } finally {
      clientA?.ws.terminate();
      await server.dispose();
    }
  });

  it("each connection mints its own 16-hex tabId; the tab-context token is separate", async function () {
    this.timeout(30_000);
    const server = await isolationServer();
    let clientA: WsClient | undefined;
    let clientB: WsClient | undefined;
    try {
      clientA = await connectClient(server.origin, server.cookie);
      clientB = await connectClient(server.origin, server.cookie);
      const tabA = tabHarness({ client: clientA, projectId: server.project.projectId });
      const tabB = tabHarness({ client: clientB, projectId: server.project.projectId });
      const status = clientA.frames[0];
      assert.deepEqual(Object.keys(status).sort(), ["features", "runtimeId", "status", "tabId", "type"]);
      assert.match(clientA.tabId, /^[0-9a-f]{16}$/);
      assert.match(clientB.tabId, /^[0-9a-f]{16}$/);
      assert.notEqual(clientA.tabId, clientB.tabId);

      // 49-07 (D-01/OQ-7): the resume token names the tab context, never the
      // connection — and every reply carries a distinct one per project bind.
      const tokenOf = async (client: WsClient): Promise<string> => {
        const from = client.frames.length;
        client.send({ command: "webview/ready", projectId: server.project.projectId });
        const reply = await client.waitFor(frame => frame.t === "tab/resume", "tab/resume reply", from);
        return String(reply.token);
      };
      const tokenA = await tokenOf(clientA);
      const tokenB = await tokenOf(clientB);
      assert.match(tokenA, /^[A-Za-z0-9_-]{22}$/);
      assert.notEqual(tokenA, clientA.tabId, "the token is never the connection tabId");
      assert.notEqual(tokenB, clientB.tabId, "the token is never the connection tabId");
      assert.notEqual(tokenA, tokenB, "two connections own distinct contexts");
      assert.deepEqual(
        Object.keys(clientA.frames[0]).sort(),
        ["features", "runtimeId", "status", "tabId", "type"],
        "session/status keeps exactly its five keys",
      );
    } finally {
      clientA?.ws.terminate();
      clientB?.ws.terminate();
      await server.dispose();
    }
  });
});
