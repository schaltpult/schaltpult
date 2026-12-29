// 49-09 (D-07/D-08): every resume delivers the complete root tail.
import assert from "node:assert/strict";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import { waitFor } from "./support/waitFor.js";
import { markerCount, waitForTabResume } from "./support/standaloneApi.js";
import type { Server } from "./support/resumeHarness.js";
import {
  agentStarted,
  asInteractions,
  launch,
  promptOnce,
  resumeServer,
  tabContextsOf,
  waitForTabRelease,
} from "./support/resumeHarness.js";

describe("server resume snapshot (49-09, D-07/D-08)", function () {
  this.timeout(120_000);
  const TAIL_TAGS = new Set([
    "snapshot",
    "turn",
    "interactions",
    "auth",
    "session-meta",
    "model-favorites",
    "queued-prompts",
    "failed-work",
    "turn-health",
    "tab/restore",
  ]);
  const tailTags = (frames: Frame[]): string[] =>
    frames.map(frame => String(frame.t)).filter(tag => TAIL_TAGS.has(tag));
  const isView = (view: string) => (frame: Frame): boolean => frame.t === "view" && frame.view === view;
  const isAppend = (chatId: string) => (frame: Frame): boolean =>
    frame.t === "op" && frame.chatId === chatId && (frame.op as { kind?: string }).kind === "append";
  const isChatFrame = (type: string, chatId: string) => (frame: Frame): boolean =>
    frame.t === type && frame.chatId === chatId;

  /** Launch one chat, retain a draft and an anchor on the given connection. */
  async function presentWithDraft(
    client: WsClient,
    server: Server,
    label: string,
  ): Promise<{ chatId: string; anchorItemId: string; draft: string }> {
    const root = await launch(client, server);
    const from = client.frames.length;
    await promptOnce(client, server, root.chatId, label);
    const append = await client.waitFor(isAppend(root.chatId), "an append", from);
    const anchorItemId = String((append.op as { item: { id: string } }).item.id);
    const draft = `${label}-draft`;
    client.send({ command: "chat/anchor", projectId: server.projectId, chatId: root.chatId, anchorItemId, pinned: false });
    client.send({ command: "chat/draft", projectId: server.projectId, chatId: root.chatId, text: draft });
    await client.sync();
    return { chatId: root.chatId, anchorItemId, draft };
  }

  it("installs a complete snapshot in place for the mounted chat without a show-chat", async function () {
    const server = await resumeServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await waitForTabResume(a, readyFrom, { label: "source token" })).token;
      const { chatId, anchorItemId, draft } = await presentWithDraft(a, server, "mounted-tail-49");
      const spawns = await agentStarted(server);

      a.ws.terminate();
      a = undefined;
      await waitForTabRelease(server, token);

      b = await connectClient(server.origin, server.cookie);
      const from = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token, mountedChatId: chatId });
      assert.equal((await waitForTabResume(b, from, { label: "resumed token" })).status, "resumed");

      const snapshot = await b.waitFor(isChatFrame("snapshot", chatId), "resumed snapshot", from);
      assert.equal(typeof snapshot.rev, "number", "the snapshot carries its base revision");
      assert.equal(snapshot.anchorItemId, anchorItemId, "the saved anchor rides the snapshot");
      assert.equal(snapshot.pinned, false);

      const restore = await b.waitFor(frame => frame.t === "tab/restore", "tab/restore", from);
      assert.equal(restore.chatId, chatId);
      assert.equal(restore.draft, draft, "only this context's retained draft is restored");
      assert.equal(typeof restore.draftRevision, "number");
      assert.equal(restore.anchorItemId, anchorItemId);
      assert.equal(restore.pinned, false);
      await b.sync();

      const frames = b.frames.slice(from);
      assert.deepEqual(
        tailTags(frames),
        ["snapshot", "turn", "interactions", "auth", "session-meta", "model-favorites", "queued-prompts", "failed-work", "turn-health", "tab/restore"],
        "the complete D-07 root tail, in order",
      );
      assert.deepEqual(frames.filter(isView("show-chat")), [], "the mounted chat is installed in place, never re-shown");

      const meta = frames.find(frame => frame.t === "session-meta")!;
      assert.equal(typeof meta.bannerTitle, "string", "session-meta carries the session title");
      assert.equal("usage" in meta, true);
      assert.equal("availableCommands" in meta, true);
      assert.equal("sessionOptions" in meta, true);
      assert.equal(meta.autoApprove, false);
      assert.equal(typeof (meta.header as { title?: unknown } | null)?.title, "string", "session-meta carries the header");

      assert.equal((frames.find(frame => frame.t === "queued-prompts")!).count, 0, "the queue projection rides the tail");
      assert.equal((frames.find(frame => frame.t === "turn-health")!).health, null, "turn health rides the tail");
      assert.deepEqual((frames.find(frame => frame.t === "model-favorites")!).favorites, {});

      assert.equal(await agentStarted(server), spawns, "the in-place install spawned no second agent");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("re-presents the resumed selection with the full show-chat meta and the same tail when no mount is reported", async function () {
    const server = await resumeServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await waitForTabResume(a, readyFrom, { label: "source token" })).token;
      const { chatId, anchorItemId, draft } = await presentWithDraft(a, server, "reload-tail-49");

      a.ws.terminate();
      a = undefined;
      await waitForTabRelease(server, token);

      b = await connectClient(server.origin, server.cookie);
      const from = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      await waitForTabResume(b, from, { label: "resumed token" });
      const show = await b.waitFor(isView("show-chat"), "resumed show-chat", from);
      assert.equal(show.chatId, chatId);
      assert.equal(show.draft, draft);
      assert.equal(show.anchorItemId, anchorItemId);
      await b.sync();

      const frames = b.frames.slice(from);
      assert.deepEqual(
        tailTags(frames),
        ["snapshot", "turn", "interactions", "auth", "session-meta", "model-favorites", "queued-prompts", "failed-work", "turn-health"],
        "the same snapshot prelude and meta tail follows show-chat",
      );

      for (const field of ["usage", "bannerTitle", "availableCommands", "sessionOptions", "modelFavorites", "header", "autoApprove"]) {
        assert.equal(field in show, true, `show-chat carries ${field}`);
      }
      assert.equal(typeof (show.header as { title?: unknown } | null)?.title, "string");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("treats a mounted chat id that is not the context's selection as absent", async function () {
    const server = await resumeServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await waitForTabResume(a, readyFrom, { label: "source token" })).token;
      const { chatId } = await presentWithDraft(a, server, "foreign-mount-49");

      a.ws.terminate();
      a = undefined;
      await waitForTabRelease(server, token);

      b = await connectClient(server.origin, server.cookie);
      const from = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token, mountedChatId: "chat-999999" });
      await waitForTabResume(b, from, { label: "resumed token" });
      const show = await b.waitFor(isView("show-chat"), "show-chat fallback", from);
      assert.equal(show.chatId, chatId, "the context's own selection is presented");
      await b.sync();
      assert.deepEqual(b.frames.slice(from).filter(frame => frame.t === "tab/restore"), [], "no in-place install for a foreign mount");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  // 49-09 (D-10): a detected gap asks for a fresh snapshot pair for one root.
  it("re-snapshots a presented root silently with a fresh snapshot pair", async function () {
    const server = await resumeServer();
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie);
      const readyFrom = client.frames.length;
      client.send({ command: "webview/ready", projectId: server.projectId });
      await waitForTabResume(client, readyFrom, { label: "token" });
      const { chatId } = await presentWithDraft(client, server, "resync-49");

      const prompts = (await server.markerLines()).filter(line => line.startsWith("prompt-start:")).length;
      const sessions = (await server.markerLines()).filter(line => line === "session-new").length;
      const spawns = await agentStarted(server);
      const from = client.frames.length;
      client.send({ command: "chat/resync", projectId: server.projectId, chatId });

      const snapshot = await client.waitFor(isChatFrame("snapshot", chatId), "fresh snapshot", from);
      assert.equal(typeof snapshot.rev, "number", "the resync carries a base revision");
      await client.waitFor(frame => frame.t === "tab/restore" && frame.chatId === chatId, "resync tail", from);
      await client.sync();

      const frames = client.frames.slice(from);
      assert.deepEqual(
        tailTags(frames),
        ["snapshot", "turn", "interactions", "auth", "session-meta", "model-favorites", "queued-prompts", "failed-work", "turn-health", "tab/restore"],
        "the resync re-runs the whole in-place tail",
      );
      assert.deepEqual(frames.filter(isView("show-chat")), [], "a resync never re-mounts the root");
      assert.equal((await server.markerLines()).filter(line => line.startsWith("prompt-start:")).length, prompts, "a resync replays no user action");
      assert.equal((await server.markerLines()).filter(line => line === "session-new").length, sessions, "a resync issues no ACP request");
      assert.equal(await agentStarted(server), spawns, "a resync spawns nothing");
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("refuses a resync for a chat this view does not present, another project or an unknown key", async function () {
    const server = await resumeServer();
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie);
      const readyFrom = client.frames.length;
      client.send({ command: "webview/ready", projectId: server.projectId });
      await waitForTabResume(client, readyFrom, { label: "token" });
      const first = await presentWithDraft(client, server, "resync-refuse-49");
      // A second live root created outside this connection's view: it is
      // live, but this tab never presented it.
      const runtime = server.runtime.server.projects.get(server.projectId)!;
      const second = await runtime.application()!.service.startConversation(
        { name: "one", agentDefinition: server.agentDefinition },
        { cwdDir: runtime.canonicalDir },
      );
      assert.equal(second.status, "started");
      const secondChatId = (second as { chatId: string }).chatId;
      assert.notEqual(first.chatId, secondChatId);

      const from = client.frames.length;
      client.send({ command: "chat/resync", projectId: server.projectId, chatId: secondChatId });
      client.send({ command: "chat/resync", projectId: server.otherProjectId, chatId: first.chatId });
      client.send({ command: "chat/resync", projectId: server.projectId, chatId: secondChatId, forgedExtraField: true });
      await client.sync();

      const frames = client.frames.slice(from);
      assert.deepEqual(frames.filter(frame => frame.t === "snapshot"), [], "no refusal re-snapshots anything");
      assert.deepEqual(frames.filter(frame => frame.t === "resync-failed"), [], "no refusal claims a failed resync");
      assert.deepEqual(frames.filter(isView("show-chat")), [], "no refusal changes the presentation");
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("answers resync-failed for a root stopped by another tab", async function () {
    const server = await resumeServer();
    const clients: WsClient[] = [];
    try {
      const a = await connectClient(server.origin, server.cookie);
      clients.push(a);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      await waitForTabResume(a, readyFrom, { label: "token" });
      const root = await launch(a, server);
      await promptOnce(a, server, root.chatId, "resync-stopped-49");

      const z = await connectClient(server.origin, server.cookie);
      clients.push(z);
      const zFrom = z.frames.length;
      z.send({ command: "webview/ready", projectId: server.projectId });
      await waitForTabResume(z, zFrom, { label: "z token" });
      z.send({ command: "chat/stop", projectId: server.projectId, chatId: root.chatId });
      const stopped = await z.waitFor(
        frame => (frame.t === "stop/stopped" || frame.t === "stop/decision") && frame.chatId === root.chatId,
        "stop outcome",
        zFrom,
      );
      if (stopped.t === "stop/decision") {
        z.send({ command: "chat/close-stop", projectId: server.projectId, chatId: root.chatId });
        await z.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === root.chatId, "stopped", zFrom);
      }
      const application = server.runtime.server.projects.get(server.projectId)!.application()!;
      await waitFor(() => application.registry.get(root.chatId) === undefined, "the root to retire", 10_000);
      await a.sync();

      const resyncFrom = a.frames.length;
      a.send({ command: "chat/resync", projectId: server.projectId, chatId: root.chatId });
      const failed = await a.waitFor(frame => frame.t === "resync-failed", "resync-failed", resyncFrom);
      assert.equal(failed.chatId, root.chatId);
      assert.deepEqual(a.frames.slice(resyncFrom).filter(frame => frame.t === "snapshot"), [], "a dead root is never re-snapshotted");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });
  // 49-09 (D-09/D-02): the resumed tab returns to its valid surface — a root
  // that ended while away is named, never replaced.
  async function stopFromAnotherTab(server: Server, chatId: string): Promise<void> {
    const z = await connectClient(server.origin, server.cookie);
    try {
      const from = z.frames.length;
      z.send({ command: "webview/ready", projectId: server.projectId });
      await waitForTabResume(z, from, { label: "stopping tab token" });
      z.send({ command: "chat/stop", projectId: server.projectId, chatId });
      const outcome = await z.waitFor(
        frame => (frame.t === "stop/stopped" || frame.t === "stop/decision") && frame.chatId === chatId,
        "stop outcome",
        from,
      );
      if (outcome.t === "stop/decision") {
        z.send({ command: "chat/close-stop", projectId: server.projectId, chatId });
        await z.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === chatId, "stopped", from);
      }
      const application = server.runtime.server.projects.get(server.projectId)!.application()!;
      await waitFor(() => application.registry.get(chatId) === undefined, "the root to retire", 10_000);
    } finally {
      z.ws.terminate();
    }
  }

  it("names the selected root that ended while the tab was away and presents no other root", async function () {
    const server = await resumeServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    let c: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await waitForTabResume(a, readyFrom, { label: "token" })).token;
      const root = await launch(a, server);

      a.ws.terminate();
      a = undefined;
      await waitForTabRelease(server, token);
      await stopFromAnotherTab(server, root.chatId);

      b = await connectClient(server.origin, server.cookie);
      const from = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      const ended = await b.waitFor(frame => frame.t === "tab/ended", "tab/ended", from);
      assert.equal(ended.chatId, root.chatId);
      assert.equal(typeof ended.title, "string");
      assert.ok(String(ended.title).length > 0, "the ended surface names the conversation");
      const stoppedSurface = await b.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === root.chatId, "stopped surface", from);
      assert.equal(stoppedSurface.recordId, null, "no retained work exists for this tab");
      await b.sync();

      const frames = b.frames.slice(from);
      assert.deepEqual(frames.filter(isView("show-chat")), [], "no successor or other root is presented");
      assert.deepEqual(frames.filter(frame => frame.t === "snapshot"), [], "no half-empty view is installed");

      // WR-18: the news was delivered once. A second resume restores the
      // stopped launcher quietly instead of repeating the claim.
      b.ws.terminate();
      b = undefined;
      await waitForTabRelease(server, token);
      c = await connectClient(server.origin, server.cookie);
      const againFrom = c.frames.length;
      c.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      await c.waitFor(frame => frame.t === "view" && frame.view === "welcome", "launcher after the second resume", againFrom);
      await c.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === root.chatId, "stopped surface after the second resume", againFrom);
      await c.sync();
      assert.deepEqual(
        c.frames.slice(againFrom).filter(frame => frame.t === "tab/ended"),
        [],
        "the ended-away claim is never repeated",
      );
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      c?.ws.terminate();
      await server.dispose();
    }
  });

  it("keeps retained stopped work reachable after a self-stopped tab reloads without an ended-away claim", async function () {
    const server = await resumeServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await waitForTabResume(a, readyFrom, { label: "token" })).token;
      const root = await launch(a, server);
      a.send({ command: "chat/draft", projectId: server.projectId, chatId: root.chatId, text: "retained-ended-49" });
      await a.sync();
      const stopFrom = a.frames.length;
      a.send({ command: "chat/stop", projectId: server.projectId, chatId: root.chatId });
      const outcome = await a.waitFor(frame => frame.t === "stop/decision" && frame.chatId === root.chatId, "stop decision", stopFrom);
      a.send({ command: "chat/close-stop", projectId: server.projectId, chatId: root.chatId });
      const stopped = await a.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === root.chatId, "stopped", stopFrom);
      const recordId = String(stopped.recordId);
      assert.ok(recordId.length > 0);
      void outcome;

      a.ws.terminate();
      a = undefined;
      await waitForTabRelease(server, token);

      b = await connectClient(server.origin, server.cookie);
      const from = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      // WR-13: this tab was present when it stopped the root itself — the
      // resume restores the launcher with its retained-work controls and must
      // never claim the conversation "ended while this tab was away".
      const stoppedSurface = await b.waitFor(
        frame => frame.t === "stop/stopped" && frame.chatId === root.chatId,
        "stopped surface after resume",
        from,
      );
      assert.equal(stoppedSurface.recordId, recordId);
      await b.waitFor(frame => frame.t === "view" && frame.view === "welcome", "launcher after resume", from);
      await b.sync();
      assert.deepEqual(b.frames.slice(from).filter(frame => frame.t === "tab/ended"), [], "no ended-while-away notice");
      b.send({ command: "stop/recover", projectId: server.projectId, recordId });
      const recovered = await b.waitFor(frame => frame.t === "stop/recovered", "retained work after resume", from);
      assert.equal(recovered.text, "retained-ended-49");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("presents a launch that completed while the tab was away", async function () {
    const server = await resumeServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await waitForTabResume(a, readyFrom, { label: "token" })).token;
      const launchedFrom = a.frames.length;
      a.send({ command: "welcome/click", projectId: server.projectId, name: "delayed" });
      const consent = await a.waitFor(isView("consent"), "delayed consent", launchedFrom);
      a.send({ command: "consent/accept", projectId: server.projectId, chatId: consent.chatId });
      await server.waitForMarker(lines => lines.includes("agent-started"), "delayed agent spawn");

      a.ws.terminate();
      a = undefined;
      await waitFor(
        () => tabContextsOf(server).get(token)?.launch?.outcome?.kind === "started",
        "the delayed launch to finish while away",
        20_000,
      );

      b = await connectClient(server.origin, server.cookie);
      const from = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      const show = await b.waitFor(isView("show-chat"), "the completed launch is presented", from, 20_000);
      assert.equal(typeof show.chatId, "string");
      await b.sync();
      assert.deepEqual(
        b.frames.slice(from).filter(frame => frame.t === "notice" && frame.code === "launch.failed"),
        [],
        "a completed launch reports no failure",
      );
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("surfaces a launch failure once on resume and then clears it", async function () {
    const server = await resumeServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    let c: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await waitForTabResume(a, readyFrom, { label: "token" })).token;
      const launchedFrom = a.frames.length;
      a.send({ command: "welcome/click", projectId: server.projectId, name: "fail" });
      const consent = await a.waitFor(isView("consent"), "fail consent", launchedFrom);
      a.send({ command: "consent/accept", projectId: server.projectId, chatId: consent.chatId });
      await server.waitForMarker(lines => lines.includes("fail-agent-started"), "the failing agent started");
      // Disconnect while the failing agent is still running, then wait for its
      // marked exit and the recorded failure outcome.
      a.ws.terminate();
      a = undefined;
      await server.waitForMarker(lines => lines.includes("fail-agent-exited"), "the failing agent exited", 14_000);
      await waitFor(
        () => tabContextsOf(server).get(token)?.launch?.outcome?.kind === "failed",
        "the recorded launch failure",
        14_000,
      );

      b = await connectClient(server.origin, server.cookie);
      const firstFrom = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      const notice = await b.waitFor(
        frame => frame.t === "notice" && frame.code === "launch.failed",
        "launch failure notice",
        firstFrom,
      );
      assert.equal(typeof notice.text, "string");
      assert.equal(notice.code, "launch.failed");
      b.ws.terminate();
      b = undefined;
      await waitForTabRelease(server, token);

      c = await connectClient(server.origin, server.cookie);
      const secondFrom = c.frames.length;
      c.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      await waitForTabResume(c, secondFrom, { label: "second resume" });
      await c.sync();
      assert.deepEqual(
        c.frames.slice(secondFrom).filter(frame => frame.t === "notice" && frame.code === "launch.failed"),
        [],
        "the failure notice is consumed once",
      );
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      c?.ws.terminate();
      await server.dispose();
    }
  });

  it("resets an unfinished launch on resume without cancelling anything", async function () {
    const server = await resumeServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await waitForTabResume(a, readyFrom, { label: "token" })).token;
      const launchedFrom = a.frames.length;
      a.send({ command: "welcome/click", projectId: server.projectId, name: "slow" });
      const consent = await a.waitFor(isView("consent"), "slow consent", launchedFrom);
      a.send({ command: "consent/accept", projectId: server.projectId, chatId: consent.chatId });
      await server.waitForMarker(lines => lines.includes("agent-started"), "slow agent spawn");

      a.ws.terminate();
      a = undefined;
      b = await connectClient(server.origin, server.cookie);
      const from = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      await waitForTabResume(b, from, { label: "resumed while launching" });
      await server.waitForMarker(lines => lines.includes("initialize-pending"), "the slow agent initialize pending");
      await b.sync();

      const frames = b.frames.slice(from);
      assert.deepEqual(frames.filter(isView("show-chat")), [], "the unfinished launch presents nothing");
      assert.deepEqual(frames.filter(frame => frame.t === "notice"), [], "the unfinished launch reports nothing");
      assert.equal(await markerCount(server, "session-cancel"), 0, "the reset cancels nothing");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("re-posts a still-valid consent surface and drops one resolved elsewhere", async function () {
    const server = await resumeServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    let c: WsClient | undefined;
    let d: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await waitForTabResume(a, readyFrom, { label: "token" })).token;
      const consentFrom = a.frames.length;
      a.send({ command: "welcome/click", projectId: server.projectId, name: "one" });
      const consent = await a.waitFor(isView("consent"), "consent surface", consentFrom);
      a.ws.terminate();
      a = undefined;
      await waitForTabRelease(server, token);

      b = await connectClient(server.origin, server.cookie);
      const resumedFrom = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      const reposted = await b.waitFor(isView("consent"), "re-posted consent", resumedFrom);
      assert.equal(reposted.chatId, consent.chatId, "the same consent card is restored");
      assert.equal(reposted.agentName, "one");
      await b.sync();
      assert.deepEqual(b.frames.slice(resumedFrom).filter(isView("show-chat")), [], "a consent surface presents no chat");

      // Another tab resolves the consent while this one is away.
      c = await connectClient(server.origin, server.cookie);
      const cReady = c.frames.length;
      c.send({ command: "webview/ready", projectId: server.projectId });
      await waitForTabResume(c, cReady, { label: "other tab token" });
      const otherFrom = c.frames.length;
      c.send({ command: "welcome/click", projectId: server.projectId, name: "one" });
      const otherConsent = await c.waitFor(isView("consent"), "other consent", otherFrom);
      c.send({ command: "consent/accept", projectId: server.projectId, chatId: otherConsent.chatId });
      await c.waitFor(isView("show-chat"), "other tab launched", otherFrom, 20_000);

      b.ws.terminate();
      b = undefined;
      await waitForTabRelease(server, token);
      d = await connectClient(server.origin, server.cookie);
      const resolvedFrom = d.frames.length;
      d.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      await d.waitFor(isView("welcome"), "launcher after a resolved consent", resolvedFrom);
      assert.deepEqual(d.frames.slice(resolvedFrom).filter(isView("consent")), [], "a resolved consent is never re-posted");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      c?.ws.terminate();
      d?.ws.terminate();
      await server.dispose();
    }
  });

  it("returns every tab to the same live chat after all connections disconnect", async function () {
    const server = await resumeServer();
    const clients: WsClient[] = [];
    try {
      // Two independent tab contexts in the same project, both presenting the
      // one live root.
      const a = await connectClient(server.origin, server.cookie);
      clients.push(a);
      const aReady = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const tokenA = (await waitForTabResume(a, aReady, { label: "tab A token" })).token;
      const root = await launch(a, server);

      a.send({ command: "chat/send", projectId: server.projectId, chatId: root.chatId, text: "permission please" });
      const pending = asInteractions(await a.waitFor(
        frame => frame.t === "interactions" && asInteractions(frame).interactions.some(card => card.kind === "permission"),
        "pending permission",
        aReady,
        20_000,
      ));
      assert.ok(pending.interactions.some(card => card.kind === "permission"));

      const b = await connectClient(server.origin, server.cookie);
      clients.push(b);
      const bReady = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId });
      const tokenB = (await waitForTabResume(b, bReady, { label: "tab B token" })).token;
      assert.notEqual(tokenB, tokenA, "each tab owns its own context");
      const shownFrom = b.frames.length;
      b.send({ command: "overview/activate", projectId: server.projectId, chatId: root.chatId });
      await b.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === root.chatId, "tab B show-chat", shownFrom);

      const spawns = await agentStarted(server);
      const cancels = await markerCount(server, "session-cancel");

      // Disconnect every tab, then both return to the same live root.
      a.ws.terminate();
      b.ws.terminate();
      clients.length = 0;
      await waitFor(
        () => tabContextsOf(server).get(tokenA)?.owner === undefined && tabContextsOf(server).get(tokenB)?.owner === undefined,
        "both tabs to disconnect",
        5_000,
      );

      const a2 = await connectClient(server.origin, server.cookie);
      clients.push(a2);
      const a2From = a2.frames.length;
      a2.send({ command: "webview/ready", projectId: server.projectId, resumeToken: tokenA, mountedChatId: root.chatId });
      assert.equal((await waitForTabResume(a2, a2From, { label: "tab A resumed" })).status, "resumed");

      const b2 = await connectClient(server.origin, server.cookie);
      clients.push(b2);
      const b2From = b2.frames.length;
      b2.send({ command: "webview/ready", projectId: server.projectId, resumeToken: tokenB, mountedChatId: root.chatId });
      assert.equal((await waitForTabResume(b2, b2From, { label: "tab B resumed" })).status, "resumed");

      const resumed = asInteractions(await a2.waitFor(
        frame => frame.t === "interactions" && asInteractions(frame).interactions.some(card => card.kind === "permission"),
        "resumed permission for tab A",
        a2From,
      ));
      const card = resumed.interactions.find(entry => entry.kind === "permission")!;
      a2.send({
        command: "chat/permission-answer",
        projectId: server.projectId,
        chatId: root.chatId,
        interactionId: card.interactionId,
        requestId: card.requestId,
        generation: resumed.generation,
        optionId: "allow",
      });
      await server.waitForMarker(lines => lines.some(line => line.startsWith("permission-answer:")), "the returned answer reached the agent");

      assert.equal(await agentStarted(server), spawns, "returning every tab spawned no duplicate agent");
      assert.equal(await markerCount(server, "session-cancel"), cancels, "no live request was cancelled by the disconnect");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });
});
