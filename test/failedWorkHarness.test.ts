// Focused test for the shared failed-work choreography: launch a real
// standalone chat, run the hold/refuse/release dance, and check the returned
// failed row and prompt-start accounting.
import assert from "node:assert/strict";
import { failedServer } from "./support/failedServer.js";
import { connectClient, type WsClient } from "./support/wsClient.js";
import { activate, launch, promptStarts, queueFailedRow, rowsOf } from "./support/failedWorkHarness.js";

describe("support/failedWorkHarness", () => {
  it("queues a refusal behind a held prompt and returns the failed row's item id", async function () {
    this.timeout(120_000);
    const server = await failedServer({ tmpPrefix: "acp-failed-harness-" });
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie);
      const root = await launch(client, server, "one");
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(root.chatId);
      activate(client, server, root.chatId);
      const startsBefore = await promptStarts(server);
      const result = await queueFailedRow(server, client, root.chatId, {
        hold: "hold one",
        refuse: "refuse two",
        actionId: "harness-refuse-1",
      });
      assert.equal(result.receipt.outcome, "accepted");
      const rows = rowsOf(result.failed);
      assert.equal(rows.length, 1);
      assert.equal(rows[0]!.text, "refuse two");
      assert.equal(typeof result.itemId, "string");
      assert.equal(result.itemId, rows[0]!.itemId);
      assert.equal(await promptStarts(server), startsBefore + 2);
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });
});
