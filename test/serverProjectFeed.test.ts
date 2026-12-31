// The project feed over real sockets, with real agents.

import assert from "node:assert/strict";
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { ProjectFeedFrame, ProjectGroup } from "../src/agentOverview/projectFeed.js";
import { launchViaConsent, selectProjectId } from "./support/standaloneApi.js";
import { observationWindow } from "./support/ticks.js";
import { FEED_INTERVAL_MS } from "../src/server/projectFeed.js";
import { startTuiServer, type TuiServer } from "./support/tuiHarness.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";

/** The feed source throttles consecutive publishes; wait past one interval. */
const FEED_SETTLE_MS = FEED_INTERVAL_MS + 50;

type FeedFrame = Frame & ProjectFeedFrame;
const isFeed = (frame: Frame): frame is FeedFrame => frame.t === "projects/feed";
const feeds = (client: WsClient): ProjectFeedFrame[] => client.frames.filter(isFeed);

describe("project feed over a real server", function () {
  this.timeout(60_000);
  let server: TuiServer;
  let watcher: WsClient;
  beforeEach(async () => {
    server = await startTuiServer();
    try {
      watcher = await connectClient(server.origin, server.cookie);
    } catch (error) {
      await server.dispose();
      throw error;
    }
  });
  afterEach(async () => {
    watcher?.ws.terminate();
    await server?.dispose();
  });

  const waitForFeed = async (test: (groups: readonly ProjectGroup[]) => boolean, label: string, from = 0): Promise<readonly ProjectGroup[]> => {
    const frame = await watcher.waitFor(candidate => isFeed(candidate) && test(candidate.groups), label, from);
    if (!isFeed(frame)) throw new Error("expected a projects/feed frame");
    return frame.groups;
  };

  it("follows chats of every project without binding, starting or opening anything", async () => {
    assert.deepEqual(watcher.frames.find(frame => frame.type === "session/status")?.features, ["project-feed", "agents-browse"]);
    const projects = server.runtime.server.projects;
    const before = projects.all().length;
    watcher.send({ command: "projects/feed-subscribe" });
    assert.deepEqual(await waitForFeed(() => true, "the first frame"), []);
    assert.equal(projects.all().length, before);
    assert.equal(projects.get(server.projectId)?.application(), undefined, "no project was activated");

    const chatId = await server.startChat("first words");
    const groups = await waitForFeed(all => all[0]?.cards[0]?.primary === "ready", "the first chat");
    assert.equal(groups[0]!.projectId, server.projectId);
    assert.equal(groups[0]!.directory, await realpath(server.projectDir));
    assert.equal(groups[0]!.cards[0]!.chatId, chatId);
    assert.equal(groups[0]!.cards[0]!.agentDisplayName, "Echo");

    // The connection is still free to bind any project.
    const other = join(server.runtime.root, "another");
    await mkdir(other);
    const otherId = await selectProjectId(server.origin, server.cookie, other);
    await launchViaConsent(watcher, otherId, "smoke");
    const both = await waitForFeed(all => all.length === 2, "both projects");
    assert.deepEqual(both.map(group => group.name), both.map(group => group.name).sort());
    assert.equal(watcher.frames.some(frame => JSON.stringify(frame).includes("first words")), false, "no text of the other project");
    const revs = feeds(watcher).map(frame => frame.rev);
    assert.deepEqual(revs, revs.map((_, index) => index + 1));
  });

  it("sends nothing while text streams, and nothing after the unsubscribe", async () => {
    const chatId = await server.startChat("warm up");
    watcher.send({ command: "projects/feed-subscribe" });
    await waitForFeed(all => all[0]?.cards[0]?.primary === "ready", "ready");
    const from = watcher.frames.length;
    server.send(chatId, "word ".repeat(300));
    await watcher.waitFor(frame => isFeed(frame) && frame.groups[0]?.cards[0]?.primary === "working", "working", from);
    await watcher.waitFor(frame => isFeed(frame) && frame.groups[0]?.cards[0]?.primary === "ready", "done", from);
    const frames = watcher.frames.slice(from).filter(isFeed);
    assert.ok(frames.length <= 3, `${frames.length} frames for one answer: ${JSON.stringify(frames)}`);

    watcher.send({ command: "projects/feed-unsubscribe" });
    await watcher.sync();
    const quiet = watcher.frames.length;
    server.browser.send({ command: "overview/rename", projectId: server.projectId, chatId, title: "Renamed" });
    await server.browser.sync();
    await watcher.sync();
    assert.equal(watcher.frames.slice(quiet).filter(frame => frame.t !== "diagnostics").length, 0);
    // Subscribing twice answers twice and still sends each change once.
    watcher.send({ command: "projects/feed-subscribe" });
    watcher.send({ command: "projects/feed-subscribe" });
    await waitForFeed(all => all[0]?.cards[0]?.title === "Renamed", "the new title");
    server.browser.send({ command: "overview/rename", projectId: server.projectId, chatId, title: "Again" });
    await waitForFeed(all => all[0]?.cards[0]?.title === "Again", "the next title");
    await observationWindow(FEED_SETTLE_MS, "one feed publish per change");
    assert.equal(feeds(watcher).filter(frame => frame.groups[0]?.cards[0]?.title === "Again").length, 1);
  });

  it("names a subagent while it runs", async () => {
    watcher.send({ command: "projects/feed-subscribe" });
    const { chatId } = await launchViaConsent(server.browser, server.projectId, "scripted");
    await server.runtime.waitForChatReady(chatId);
    server.send(chatId, "subagents-hold");
    const groups = await waitForFeed(all => all[0]?.cards[0]?.activeChildren !== undefined, "a running subagent");
    const [row] = groups[0]!.cards[0]!.activeChildren!;
    assert.equal(row!.depth, 1);
    assert.equal(JSON.stringify(groups).includes("v2-child-"), false, "no raw session id");
  });

  it("refuses a project claim", async () => {
    watcher.send({ command: "projects/feed-subscribe", projectId: server.projectId });
    await watcher.sync();
    assert.equal(feeds(watcher).length, 0);
  });

  it("shows a chat of another project unread in the feed and clears it when read there", async () => {
    const other = join(server.runtime.root, "unread-other");
    await mkdir(other);
    const otherId = await selectProjectId(server.origin, server.cookie, other);
    const cardIn = (groups: readonly ProjectGroup[], projectId: string, chatId: string) =>
      groups.find(group => group.projectId === projectId)?.cards.find(card => card.chatId === chatId);
    watcher.send({ command: "projects/feed-subscribe" });
    await waitForFeed(all => all.length === 0, "the first frame");
    const mainChat = await server.startChat("main project prompt");
    await waitForFeed(all => cardIn(all, server.projectId, mainChat)?.unread === true, "main project unread");

    const reader = await connectClient(server.origin, server.cookie);
    try {
      const { chatId } = await launchViaConsent(reader, otherId, "smoke");
      await server.runtime.waitForChatReady(chatId);
      const latestRevision = (): number => Math.max(0, ...reader.frames.flatMap(frame =>
        (frame.t === "op" || frame.t === "snapshot") && frame.chatId === chatId && typeof frame.rev === "number"
          ? [frame.rev]
          : []));
      // The launch appends the agent's stderr row as unseen output.
      await observationWindow(FEED_SETTLE_MS, "the launch output reached the feed");
      const baseline = latestRevision();
      const launchGroups = feeds(watcher).at(-1)?.groups ?? [];
      if (cardIn(launchGroups, otherId, chatId)?.unread === true) {
        const clearLaunch = watcher.frames.length;
        reader.send({ command: "roots/ack", projectId: otherId, chatId, revision: baseline });
        await waitForFeed(all => cardIn(all, otherId, chatId)?.unread !== true, "the launch output read", clearLaunch);
      }
      const sendFrom = reader.frames.length;
      const from = watcher.frames.length;
      reader.send({ command: "chat/send", projectId: otherId, chatId, text: "unseen elsewhere" });
      await waitForFeed(all => cardIn(all, otherId, chatId)?.unread === true, "other project unread", from);
      await reader.waitFor(
        frame => frame.t === "op" && frame.chatId === chatId && typeof frame.rev === "number" && frame.rev > baseline,
        "the answer appended",
        sendFrom,
        20_000,
      );
      await reader.waitFor(
        frame => frame.t === "turn" && frame.chatId === chatId && frame.phase === "idle",
        "the other chat settled",
        sendFrom,
        20_000,
      );
      const revisions = reader.frames.slice(sendFrom).flatMap(frame =>
        frame.t === "op" && frame.chatId === chatId && typeof frame.rev === "number" ? [frame.rev] : []);
      assert.ok(revisions.length > 0, "the answer appended items");
      const latest = Math.max(...revisions);
      assert.equal(
        watcher.frames.some(frame => JSON.stringify(frame).includes("unseen elsewhere")),
        false,
        "no prompt text in the feed",
      );

      const ackFrom = watcher.frames.length;
      reader.send({ command: "roots/ack", projectId: otherId, chatId, revision: latest });
      const cleared = await waitForFeed(all => cardIn(all, otherId, chatId)?.unread !== true, "reading there clears the mark", ackFrom);
      assert.equal(cardIn(cleared, server.projectId, mainChat)?.unread, true, "the other project's unread stays");

      const markFrom = watcher.frames.length;
      reader.send({ command: "overview/mark-unread", projectId: otherId, chatId });
      await waitForFeed(all => cardIn(all, otherId, chatId)?.unread === true, "mark unread shows in the feed", markFrom);

      const allFrom = watcher.frames.length;
      reader.send({ command: "overview/mark-all-read", projectId: otherId });
      const afterAll = await waitForFeed(all => cardIn(all, otherId, chatId)?.unread !== true, "mark all read clears the feed mark", allFrom);
      assert.equal(cardIn(afterAll, server.projectId, mainChat)?.unread, true, "mark all read does not reach the other project");
    } finally {
      reader.ws.terminate();
    }
  });
});
