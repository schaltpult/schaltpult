// The project feed over real sockets, with real agents.

import assert from "node:assert/strict";
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { ProjectFeedFrame, ProjectGroup } from "../src/agentOverview/projectFeed.js";
import { launchViaConsent, selectProjectId } from "./support/standaloneApi.js";
import { startTuiServer, type TuiServer } from "./support/tuiHarness.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";

const isFeed = (frame: Frame): boolean => frame.t === "projects/feed";
const feeds = (client: WsClient): ProjectFeedFrame[] => client.frames.filter(isFeed) as unknown as ProjectFeedFrame[];

describe("project feed over a real server", function () {
  this.timeout(60_000);
  let server: TuiServer;
  let watcher: WsClient;
  beforeEach(async () => {
    server = await startTuiServer();
    watcher = await connectClient(server.origin, server.cookie);
  });
  afterEach(async () => {
    watcher.ws.terminate();
    await server.dispose();
  });

  const until = async (test: (groups: readonly ProjectGroup[]) => boolean, label: string): Promise<readonly ProjectGroup[]> => {
    const frame = await watcher.waitFor(candidate => isFeed(candidate) && test((candidate as unknown as ProjectFeedFrame).groups), label);
    return (frame as unknown as ProjectFeedFrame).groups;
  };

  it("follows chats of every project without binding, starting or opening anything", async () => {
    assert.deepEqual(watcher.frames.find(frame => frame.type === "session/status")?.features, ["project-feed", "agents-browse"]);
    const projects = server.runtime.server.projects;
    const before = projects.all().length;
    watcher.send({ command: "projects/feed-subscribe" });
    assert.deepEqual(await until(() => true, "the first frame"), []);
    assert.equal(projects.all().length, before);
    assert.equal(projects.get(server.projectId)?.application(), undefined, "no project was activated");

    const chatId = await server.startChat("first words");
    const groups = await until(all => all[0]?.cards[0]?.primary === "ready", "the first chat");
    assert.equal(groups[0]!.projectId, server.projectId);
    assert.equal(groups[0]!.directory, await realpath(server.projectDir));
    assert.equal(groups[0]!.cards[0]!.chatId, chatId);
    assert.equal(groups[0]!.cards[0]!.agentDisplayName, "Echo");

    // The connection is still free to bind any project.
    const other = join(server.runtime.root, "another");
    await mkdir(other);
    const otherId = await selectProjectId(server.origin, server.cookie, other);
    await launchViaConsent(watcher, otherId, "smoke");
    const both = await until(all => all.length === 2, "both projects");
    assert.deepEqual(both.map(group => group.name), both.map(group => group.name).sort());
    assert.equal(watcher.frames.some(frame => JSON.stringify(frame).includes("first words")), false, "no text of the other project");
    const revs = feeds(watcher).map(frame => frame.rev);
    assert.deepEqual(revs, revs.map((_, index) => index + 1));
  });

  it("sends nothing while text streams, and nothing after the unsubscribe", async () => {
    const chatId = await server.startChat("warm up");
    watcher.send({ command: "projects/feed-subscribe" });
    await until(all => all[0]?.cards[0]?.primary === "ready", "ready");
    const from = watcher.frames.length;
    server.send(chatId, "word ".repeat(300));
    await watcher.waitFor(frame => isFeed(frame) && (frame as unknown as ProjectFeedFrame).groups[0]?.cards[0]?.primary === "working", "working", from);
    await watcher.waitFor(frame => isFeed(frame) && (frame as unknown as ProjectFeedFrame).groups[0]?.cards[0]?.primary === "ready", "done", from);
    const frames = watcher.frames.slice(from).filter(isFeed);
    assert.ok(frames.length <= 3, `${frames.length} frames for one answer: ${JSON.stringify(frames)}`);

    watcher.send({ command: "projects/feed-unsubscribe" });
    await new Promise(resolve => setTimeout(resolve, 100));
    const quiet = watcher.frames.length;
    server.browser.send({ command: "overview/rename", projectId: server.projectId, chatId, title: "Renamed" });
    await new Promise(resolve => setTimeout(resolve, 500));
    assert.equal(watcher.frames.length, quiet);
    // Subscribing twice answers twice and still sends each change once.
    watcher.send({ command: "projects/feed-subscribe" });
    watcher.send({ command: "projects/feed-subscribe" });
    await until(all => all[0]?.cards[0]?.title === "Renamed", "the new title");
    server.browser.send({ command: "overview/rename", projectId: server.projectId, chatId, title: "Again" });
    await until(all => all[0]?.cards[0]?.title === "Again", "the next title");
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(feeds(watcher).filter(frame => frame.groups[0]?.cards[0]?.title === "Again").length, 1);
  });

  it("names a subagent while it runs", async () => {
    watcher.send({ command: "projects/feed-subscribe" });
    const { chatId } = await launchViaConsent(server.browser, server.projectId, "scripted");
    await server.runtime.waitForChatReady(chatId);
    server.send(chatId, "subagents-hold");
    const groups = await until(all => all[0]?.cards[0]?.activeChildren !== undefined, "a running subagent");
    const [row] = groups[0]!.cards[0]!.activeChildren!;
    assert.equal(row!.depth, 1);
    assert.equal(JSON.stringify(groups).includes("v2-child-"), false, "no raw session id");
  });

  it("refuses a project claim", async () => {
    watcher.send({ command: "projects/feed-subscribe", projectId: server.projectId });
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(feeds(watcher).length, 0);
  });
});
