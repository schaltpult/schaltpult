// P-1: `crashed` reads the selected chat in every view, so Reconnect works from
// the child view of a crashed root. On the server the selected chat of a
// show-child tab is the displayed child's ROOT chat, and the reconnect handler
// restores that root. Real server, real child fixture agent.

import assert from "node:assert/strict";
import {
  announcedChildId,
  promptAndAwaitMarker,
  startReadyChild,
  type ChildClient,
  type ChildServer,
} from "./support/childServerHarness.js";

describe("P-1 server: chat/reconnect from the child view of a crashed root", function () {
  this.timeout(120_000);
  let server: ChildServer | undefined;
  let client: ChildClient | undefined;
  let chatId = "";

  beforeEach(async () => {
    ({ server, client, chatId } = await startReadyChild());
  });

  afterEach(async () => {
    client?.ws.close();
    await server?.dispose();
    client = undefined;
    server = undefined;
  });

  it("reaches the handler and restores the displayed child's root", async () => {
    assert.ok(client !== undefined && server !== undefined);
    const live = client;
    const send = (command: string, extra: Record<string, unknown> = {}): void => {
      live.send({ command, projectId: server!.project.projectId, chatId, ...extra });
    };
    await promptAndAwaitMarker(server, live, send, "child:recovery", "child-recovery:ready", true);
    const childId = await announcedChildId(live, chatId, "Reader", 0, 30_000);
    send("chat/send", { text: "child:crash" });
    await server.waitForChildMarker(lines => lines.includes("child-crash"), "the crash trigger", 20_000);

    const from = live.frames.length;
    send("child/select", { childId });
    await live.waitFor(frame => frame.t === "view" && frame.view === "show-child" && frame.childId === childId, "the child view", from, 20_000);
    await live.waitFor(frame => frame.t === "child-facts" && frame.childId === childId && frame.historical === true, "the child went historical", from, 20_000);

    const spawns = async (): Promise<number> => (await server!.childMarkerLines()).filter(line => line === "agent-started").length;
    await new Promise(resolve => setTimeout(resolve, 500));
    assert.equal(await spawns(), 1, "nothing restarted the crashed agent on its own");

    send("chat/reconnect");

    await server.waitForChildMarker(
      lines => lines.filter(line => line === "agent-started").length === 2,
      "the crashed root's agent respawned by the reconnect handler",
      60_000,
    );
  });
});
