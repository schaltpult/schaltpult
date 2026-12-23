// The Agents pane of a project the client is not in, over real sockets.

import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { AgentsRowView, AgentsSnapshot } from "../src/agentsView/contract.js";
import { launchViaConsent, selectProjectId } from "./support/standaloneApi.js";
import { startTuiServer, type TuiServer } from "./support/tuiHarness.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";

const HISTORY = { history: { command: process.execPath, args: [join(process.cwd(), "dist-test/test/support/historyAgent.js")], displayName: "History", env: { HISTORY_SESSIONS: "2" } } };
const rowsOf = (frame: Frame): readonly AgentsRowView[] => frame.t === "agents" ? (frame.snapshot as AgentsSnapshot).rows : [];

describe("browsing the agents of another project", function () {
  this.timeout(60_000);
  let server: TuiServer;
  let side: WsClient;
  let otherId: string;
  beforeEach(async () => {
    server = await startTuiServer(undefined, {}, HISTORY);
    const other = join(server.runtime.root, "another");
    await mkdir(other);
    otherId = await selectProjectId(server.origin, server.cookie, other);
    side = await connectClient(server.origin, server.cookie);
  });
  afterEach(async () => {
    side.ws.terminate();
    await server.dispose();
  });

  const browse = async (projectId: string): Promise<void> => {
    side.send({ command: "agents/browse", browse: projectId });
    await side.waitFor(frame => frame.t === "agents/browsing" && frame.projectId === projectId, "browsing");
  };

  it("shows the agents without starting anything, and hears of nothing else", async () => {
    await browse(otherId);
    await side.waitFor(frame => rowsOf(frame).some(row => row.agentName === "history"), "the agents", side.frames.findIndex(frame => frame.t === "agents/browsing"));
    const runtime = server.runtime.server.projects.get(otherId)!;
    assert.equal(runtime.application(), undefined, "the project was not activated");
    const from = side.frames.length;
    await launchViaConsent(server.browser, server.projectId, "smoke");
    const tab = await connectClient(server.origin, server.cookie);
    await launchViaConsent(tab, otherId, "smoke");
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.deepEqual([...new Set(side.frames.slice(from).map(frame => frame.t))].filter(t => t !== "agents"), []);
  });

  it("does nothing but the pane: no chat, no second project, no command before it is bound", async () => {
    side.send({ command: "agents/browse", browse: otherId });
    side.send({ command: "agents/toggle-expand", projectId: server.projectId, agentName: "history" });
    await side.waitFor(frame => frame.t === "agents/browsing", "browsing");
    const from = side.frames.length;
    side.send({ command: "welcome/click", projectId: otherId, name: "smoke" });
    side.send({ command: "webview/ready", projectId: otherId });
    side.send({ command: "projects/feed-subscribe" });
    side.send({ command: "agents/browse", browse: server.projectId });
    side.send({ command: "agents/toggle-expand", projectId: server.projectId, agentName: "history" });
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.deepEqual(side.frames.slice(from).filter(frame => frame.t !== "agents"), []);
    assert.equal(server.runtime.server.projects.get(otherId)!.application(), undefined);
  });

  it("refuses a project that is not known, and a connection that already works with one", async () => {
    side.send({ command: "agents/browse", browse: "nobody" });
    const refused = await side.waitFor(frame => frame.t === "agents/browse-refused", "refused");
    assert.equal(refused.reason, "unknown-project");
    const from = server.browser.frames.length;
    await launchViaConsent(server.browser, server.projectId, "smoke");
    server.browser.send({ command: "agents/browse", browse: otherId });
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(server.browser.frames.slice(from).some(frame => String(frame.t).startsWith("agents/")), false);
  });

  it("lists saved sessions after consent and opens one as a chat there, which outlives the connection", async () => {
    await browse(otherId);
    side.send({ command: "agents/toggle-expand", projectId: otherId, agentName: "history" });
    const asked = await side.waitFor(frame => rowsOf(frame).some(row => row.confirm?.kind === "consent"), "the question");
    const { confirm } = rowsOf(asked).find(row => row.confirm?.kind === "consent")!;
    side.send({ command: "agents/consent", projectId: otherId, agentName: "history", revision: (confirm as { revision: string }).revision });
    const listed = await side.waitFor(frame => rowsOf(frame).some(row => row.type === "session"), "the sessions");
    const session = rowsOf(listed).find(row => row.type === "session")!;
    side.send({ command: "agents/open-session", projectId: otherId, agentName: "history", cwd: session.cwd, sessionId: session.sessionId });
    const opened = await side.waitFor(frame => frame.t === "agents/opened", "opened");
    assert.equal(opened.projectId, otherId);
    assert.equal(side.frames.some(frame => frame.t === "view" && frame.view === "show-chat"), false);
    side.ws.terminate();
    await server.runtime.waitForChatReady(String(opened.chatId));
  });

  it("leaves the time the project was last opened as it is", async () => {
    const lastOpened = async (): Promise<unknown> => {
      const response = await fetch(`${server.origin}/api/projects`, { headers: { cookie: server.cookie, origin: server.origin } });
      return ((await response.json()) as { projects: { id: string; lastOpenedAt: string }[] }).projects.find(project => project.id === otherId)!.lastOpenedAt;
    };
    const before = await lastOpened();
    await browse(otherId);
    assert.equal(await lastOpened(), before);
  });
  it("forgets a project without its directory once nobody browses it, and not before", async () => {
    const forget = async (): Promise<number> => (await fetch(`${server.origin}/api/projects/forget`, {
      method: "POST", headers: { cookie: server.cookie, origin: server.origin, "content-type": "application/json" }, body: JSON.stringify({ projectId: otherId }),
    })).status;
    const { projects } = server.runtime.server;
    await browse(otherId);
    assert.equal(await forget(), 409, "its directory is there");
    await rm(join(server.runtime.root, "another"), { recursive: true });
    assert.equal(await forget(), 409, "another client lists its agents");
    side.ws.close();
    const end = Date.now() + 5_000;
    while (!projects.get(otherId)!.idle() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(await forget(), 200);
    assert.equal(projects.get(otherId), undefined);
    assert.equal(projects.all().some(runtime => runtime.projectId === otherId), false);
    assert.equal(await forget(), 404);
  });
});
