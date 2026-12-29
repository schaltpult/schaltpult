// P-1: `crashed` reads the selected chat in every view, so Reconnect works from
// the child view of a crashed root. On the server the selected chat of a
// show-child tab is the displayed child's ROOT chat, and the reconnect handler
// restores that root. Real server, real child fixture agent.

import assert from "node:assert/strict";
import {
  announcedChildId,
  promptAndAwaitMarker,
  useChildSession,
} from "./support/childServerHarness.js";

describe("P-1 server: chat/reconnect from the child view of a crashed root", function () {
  this.timeout(120_000);
  const session = useChildSession();

  it("reaches the handler and restores the displayed child's root", async () => {
    assert.ok(session.client.ws.readyState === session.client.ws.OPEN && typeof session.server.project.projectId === "string", "the fixture connection and server are live");
    const live = session.client;
    const send = (command: string, extra: Record<string, unknown> = {}): void => {
      live.send({ command, projectId: session.server!.project.projectId, chatId: session.chatId, ...extra });
    };
    await promptAndAwaitMarker(session.server, live, send, "child:recovery", "child-recovery:ready", true);
    const childId = await announcedChildId(live, session.chatId, "Reader", 0, 30_000);
    send("chat/send", { text: "child:crash" });
    await session.server.waitForChildMarker(lines => lines.includes("child-crash"), "the crash trigger", 20_000);

    const from = live.frames.length;
    send("child/select", { childId });
    await live.waitFor(frame => frame.t === "view" && frame.view === "show-child" && frame.childId === childId, "the child view", from, 20_000);
    await live.waitFor(frame => frame.t === "child-facts" && frame.childId === childId && frame.historical === true, "the child went historical", from, 20_000);

    const spawns = async (): Promise<number> => (await session.server!.childMarkerLines()).filter(line => line === "agent-started").length;
    await live.sync();
    assert.equal(await spawns(), 1, "nothing restarted the crashed agent on its own");

    send("chat/reconnect");

    await session.server.waitForChildMarker(
      lines => lines.filter(line => line === "agent-started").length === 2,
      "the crashed root's agent respawned by the reconnect handler",
      60_000,
    );
  });
});
