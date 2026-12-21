// 47-05 (NAV-09): the per-connection stop successor — the next root wins over
// the previous, a single root falls back to the launcher, unaffected
// selections never move, and a newer selection before the stopped outcome wins.
// NAV-04/NAV-07: activate and next-input switch the presented root with zero
// ACP navigation frames.

import assert from "node:assert/strict";
import {
  createFakeProject,
  createFakeProjects,
  startFakeChannel,
  type FakeChannel,
  type FakeClient,
  type Frame,
} from "./support/fakeRootChannel.js";

const noAgentFrames = (frames: readonly Frame[]): void => {
  assert.equal(
    frames.some(frame => typeof frame.t === "string" && frame.t.startsWith("session/")),
    false,
    `no ACP navigation frame may be sent; saw ${JSON.stringify(frames)}`,
  );
};

const showChat = (chatId: string) => (frame: Frame): boolean =>
  frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId;

const welcome = (frame: Frame): boolean => frame.t === "view" && frame.view === "welcome";

async function activate(client: FakeClient, projectId: string, chatId: string): Promise<void> {
  const from = client.frames.length;
  client.send({ command: "overview/activate", projectId, chatId });
  await client.waitFor(showChat(chatId), `activation of ${chatId}`, from);
}

describe("overview activate and next-input (47, NAV-04/NAV-07)", () => {
  it("activate switches the presented root with zero ACP navigation frames", async () => {
    const project = createFakeProject("p1", [{ chatId: "a" }, { chatId: "b" }]);
    const channel = await startFakeChannel(createFakeProjects(project));
    const client = await channel.connect();
    try {
      await activate(client, "p1", "a");
      await activate(client, "p1", "b");
      noAgentFrames(client.frames);
      assert.deepEqual(project.effects.spawns, 0);
    } finally {
      client.close();
      await channel.close();
    }
  });

  it("next-input round-robins the pending owners and reveals each one", async () => {
    const project = createFakeProject("p1", [
      { chatId: "a" },
      { chatId: "b", pending: true },
      { chatId: "c", pending: true },
    ]);
    const channel = await startFakeChannel(createFakeProjects(project));
    const client = await channel.connect();
    try {
      await activate(client, "p1", "a");

      let from = client.frames.length;
      client.send({ command: "overview/next-input", projectId: "p1" });
      await client.waitFor(showChat("b"), "first pending owner", from);

      from = client.frames.length;
      client.send({ command: "overview/next-input", projectId: "p1" });
      await client.waitFor(showChat("c"), "second pending owner", from);

      from = client.frames.length;
      client.send({ command: "overview/next-input", projectId: "p1" });
      await client.waitFor(showChat("b"), "round-robin wraps to the first owner", from);

      noAgentFrames(client.frames);
    } finally {
      client.close();
      await channel.close();
    }
  });

  it("next-input with no pending root posts the truthful notice and changes no view", async () => {
    const project = createFakeProject("p1", [{ chatId: "a" }, { chatId: "b" }]);
    const channel = await startFakeChannel(createFakeProjects(project));
    const client = await channel.connect();
    try {
      await activate(client, "p1", "a");
      const from = client.frames.length;
      client.send({ command: "overview/next-input", projectId: "p1" });
      const notice = await client.waitFor(frame => frame.t === "notice", "no-target notice", from);
      assert.equal(notice.text, "No conversation needs input.");
      await client.settle();
      assert.equal(
        client.frames.slice(from).some(frame => frame.t === "view"),
        false,
        "a no-target click must not move the selection",
      );
    } finally {
      client.close();
      await channel.close();
    }
  });

  it("next-input reveals a sign-in-required root that has no pending request (NAV-07)", async () => {
    const project = createFakeProject("p1", [
      { chatId: "a" },
      { chatId: "signin", lifecyclePhase: "auth-required" },
    ]);
    const channel = await startFakeChannel(createFakeProjects(project));
    const client = await channel.connect();
    try {
      await activate(client, "p1", "a");
      const from = client.frames.length;
      client.send({ command: "overview/next-input", projectId: "p1" });
      await client.waitFor(showChat("signin"), "the sign-in owner", from);
      assert.equal(
        client.frames.slice(from).some(frame => frame.t === "notice"),
        false,
        "a reachable owner must not produce the no-target notice",
      );
      noAgentFrames(client.frames);
    } finally {
      client.close();
      await channel.close();
    }
  });
});

describe("stop successor (47, NAV-09)", () => {
  it("closing a middle root presents the next root", async () => {
    const project = createFakeProject("p1", [{ chatId: "a" }, { chatId: "b" }, { chatId: "c" }]);
    const channel = await startFakeChannel(createFakeProjects(project));
    const client = await channel.connect();
    try {
      await activate(client, "p1", "b");
      const from = client.frames.length;
      client.send({ command: "overview/close-request", projectId: "p1", chatId: "b" });
      await client.waitFor(showChat("c"), "successor after closing the middle root", from);
      assert.deepEqual(project.roots(), ["a", "c"]);
      assert.equal(project.effects.stops.at(-1)?.kind, "request");
      noAgentFrames(client.frames);
    } finally {
      client.close();
      await channel.close();
    }
  });

  it("closing the last root presents the previous root", async () => {
    const project = createFakeProject("p1", [{ chatId: "a" }, { chatId: "b" }]);
    const channel = await startFakeChannel(createFakeProjects(project));
    const client = await channel.connect();
    try {
      await activate(client, "p1", "b");
      const from = client.frames.length;
      client.send({ command: "overview/close-request", projectId: "p1", chatId: "b" });
      await client.waitFor(showChat("a"), "previous root after the last one closes", from);
    } finally {
      client.close();
      await channel.close();
    }
  });

  it("closing the only root falls back to the launcher", async () => {
    const project = createFakeProject("p1", [{ chatId: "only" }]);
    const channel = await startFakeChannel(createFakeProjects(project));
    const client = await channel.connect();
    try {
      await activate(client, "p1", "only");
      const from = client.frames.length;
      client.send({ command: "overview/close-request", projectId: "p1", chatId: "only" });
      await client.waitFor(welcome, "launcher after the last root closes", from);
      assert.deepEqual(project.roots(), []);
    } finally {
      client.close();
      await channel.close();
    }
  });

  it("an unaffected connection's selection never moves", async () => {
    const project = createFakeProject("p1", [{ chatId: "a" }, { chatId: "b" }]);
    const channel = await startFakeChannel(createFakeProjects(project));
    const closer = await channel.connect();
    const other = await channel.connect();
    try {
      await activate(closer, "p1", "a");
      await activate(other, "p1", "b");
      const from = other.frames.length;
      closer.send({ command: "overview/close-request", projectId: "p1", chatId: "a" });
      await closer.waitFor(showChat("b"), "closer moves to the surviving root", closer.frames.length - 1);
      await other.settle();
      assert.equal(
        other.frames.slice(from).some(frame => frame.t === "view"),
        false,
        "a stop in another connection must not move this selection",
      );
    } finally {
      closer.close();
      other.close();
      await channel.close();
    }
  });

  it("a newer selection before the stopped outcome wins", async () => {
    const project = createFakeProject("p1", [{ chatId: "a" }, { chatId: "b" }]);
    const channel = await startFakeChannel(createFakeProjects(project));
    const client = await channel.connect();
    try {
      await activate(client, "p1", "a");
      await activate(client, "p1", "b");
      const from = client.frames.length;
      client.send({ command: "overview/close-request", projectId: "p1", chatId: "a" });
      await client.settle(200);
      assert.equal(
        client.frames.slice(from).some(frame => frame.t === "view"),
        false,
        "the newer selection stays; the stopped root was no longer focused",
      );
      assert.deepEqual(project.roots(), ["b"]);
    } finally {
      client.close();
      await channel.close();
    }
  });

  it("the scoped chat/stop control follows the next surviving root (NAV-09)", async () => {
    const project = createFakeProject("p1", [{ chatId: "a" }, { chatId: "b" }, { chatId: "c" }]);
    const channel = await startFakeChannel(createFakeProjects(project));
    const client = await channel.connect();
    try {
      await activate(client, "p1", "b");
      const from = client.frames.length;
      client.send({ command: "chat/stop", projectId: "p1", chatId: "b" });
      await client.waitFor(showChat("c"), "successor after the scoped stop control", from);
      assert.deepEqual(project.roots(), ["a", "c"]);
      noAgentFrames(client.frames);
    } finally {
      client.close();
      await channel.close();
    }
  });

  it("switching roots restores this tab's unsent draft verbatim (NAV-04)", async () => {
    const project = createFakeProject("p1", [{ chatId: "a" }, { chatId: "b" }]);
    const channel = await startFakeChannel(createFakeProjects(project));
    const client = await channel.connect();
    try {
      await activate(client, "p1", "a");
      client.send({ command: "chat/draft", projectId: "p1", chatId: "a", text: "unfinished thought" });
      await client.settle();
      await activate(client, "p1", "b");
      const from = client.frames.length;
      client.send({ command: "overview/activate", projectId: "p1", chatId: "a" });
      const frame = await client.waitFor(showChat("a"), "the first root again", from);
      assert.equal(frame.draft, "unfinished thought", "the retained draft rides the presentation");
      noAgentFrames(client.frames);
    } finally {
      client.close();
      await channel.close();
    }
  });
});
