// 47-05 (T-47-12/T-47-13): the hostile-intent corpus for the browser root
// navigation commands. Every forged, stale, malformed or foreign intent must
// produce zero effects: no view frame, no roots snapshot change, no title
// write, no stop and no agent (session/*) frame.

import assert from "node:assert/strict";
import {
  createFakeProject,
  createFakeProjects,
  startFakeChannel,
  type FakeClient,
  type Frame,
} from "./support/fakeRootChannel.js";

type Case = { label: string; message: Record<string, unknown> };

const cases: readonly Case[] = [
  { label: "unknown command roots/list", message: { command: "roots/list", projectId: "p1" } },
  { label: "foreign projectId", message: { command: "overview/activate", projectId: "p2", chatId: "b" } },
  { label: "unknown chatId", message: { command: "overview/activate", projectId: "p1", chatId: "ghost" } },
  { label: "chatId of another project", message: { command: "overview/activate", projectId: "p1", chatId: "b" } },
  { label: "rename title over the 1k cap", message: { command: "overview/rename", projectId: "p1", chatId: "a", title: "x".repeat(1001) } },
  { label: "rename title is not a string", message: { command: "overview/rename", projectId: "p1", chatId: "a", title: 42 } },
  { label: "rename with an extra method key", message: { command: "overview/rename", projectId: "p1", chatId: "a", title: "ok", methodId: "m" } },
  { label: "next-input with stray text", message: { command: "overview/next-input", projectId: "p1", text: "answer this" } },
  { label: "start with a methodId", message: { command: "overview/start", projectId: "p1", methodId: "m" } },
  { label: "forged tab id", message: { command: "overview/rename", projectId: "p1", chatId: "a", title: "ok", tabId: "forged" } },
];

const zeroEffects = (slice: readonly Frame[], label: string): void => {
  assert.equal(slice.some(frame => frame.t === "view"), false, `${label}: no view frame`);
  assert.equal(slice.some(frame => frame.t === "overview"), false, `${label}: no snapshot change`);
  assert.equal(
    slice.some(frame => typeof frame.t === "string" && frame.t.startsWith("session/")),
    false,
    `${label}: no agent frame`,
  );
};

describe("overview browser intents: negative corpus (47, T-47-12)", () => {
  it("every forged/stale/malformed root intent has zero effects", async () => {
    const primary = createFakeProject("p1", [{ chatId: "a" }]);
    const other = createFakeProject("p2", [{ chatId: "b" }]);
    const channel = await startFakeChannel(createFakeProjects(primary, other));
    const client: FakeClient = await channel.connect();
    try {
      // Bind to p1 and present root "a" first, so foreign-project and
      // wrong-tab cases are tested against a live, bound connection.
      const boundFrom = client.frames.length;
      client.send({ command: "overview/activate", projectId: "p1", chatId: "a" });
      await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === "a", "bound activation", boundFrom);
      // The complete presentation tail may arrive in a later transport chunk;
      // let it drain so the corpus measures only the refused intents.
      await client.settle(120);

      for (const { label, message } of cases) {
        const from = client.frames.length;
        client.send(message);
        await client.settle(120);
        zeroEffects(client.frames.slice(from), label);
        assert.equal(primary.effects.titleWrites.length, 0, `${label}: no title write`);
        assert.equal(primary.effects.stops.length, 0, `${label}: no stop`);
        assert.equal(primary.effects.spawns, 0, `${label}: no spawn`);
        assert.equal(other.effects.titleWrites.length, 0, `${label}: no foreign title write`);
        assert.equal(other.effects.stops.length, 0, `${label}: no foreign stop`);
      }
    } finally {
      client.close();
      await channel.close();
    }
  });

  it("a valid rename still reaches the runtime title store exactly once", async () => {
    const primary = createFakeProject("p1", [{ chatId: "a" }]);
    const channel = await startFakeChannel(createFakeProjects(primary));
    const client = await channel.connect();
    try {
      client.send({ command: "overview/activate", projectId: "p1", chatId: "a" });
      await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "activation");
      const from = client.frames.length;
      client.send({ command: "overview/rename", projectId: "p1", chatId: "a", title: "Renamed root" });
      await client.waitFor(
        frame => frame.t === "overview" && JSON.stringify(frame.snapshot).includes("Renamed root"),
        "renamed snapshot",
        from,
      );
      assert.deepEqual(primary.effects.titleWrites, [{ chatId: "a", title: "Renamed root" }]);
      assert.equal(primary.titles.get("a"), "Renamed root");
    } finally {
      client.close();
      await channel.close();
    }
  });
});
