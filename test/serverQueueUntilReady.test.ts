// A prompt sent while the chat is still connecting joins the queue and is
// delivered once the chat is ready; it is never refused as "not ready".
//
// The real standalone server and agent are disposed in finally; a failed
// setup disposes before rethrowing (AGENTS.md: never leak a child).

import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { failedServer } from "./support/failedServer.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import { launchViaConsent } from "./support/standaloneApi.js";
import { delay } from "./support/ticks.js";


const isReceipt = (frame: Frame, actionId: string): boolean => frame.t === "receipt" && frame.actionId === actionId;

describe("queue until ready over the real server", () => {
  it("queues a send made while the chat connects and delivers it once ready", async function () {
    this.timeout(90_000);
    const server = await failedServer({ tmpPrefix: "acp-queue-until-ready-", gateInitialize: true });
    let a: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const { chatId } = await launchViaConsent(a, server.project.projectId, "one");
      // The agent has the initialize request but has not answered it.
      await server.waitForMarker(lines => lines.includes("initialize"), "initialize request arrived");
      const phase = server.chats().find(entry => entry.chatId === chatId)?.chat.state().lifecycle.phase;
      assert.equal(phase, "connecting", "the chat is still connecting when the user sends");

      const actionId = "early-send-1";
      const from = a.frames.length;
      a.send({ command: "chat/send", projectId: server.project.projectId, chatId, text: "early hello", actionId });
      const accepted = await a.waitFor(
        frame => isReceipt(frame, actionId) && frame.outcome === "accepted",
        "early send accepted",
        from,
      );
      assert.equal(accepted.outcome, "accepted");
      await a.waitFor(
        frame => frame.t === "queued-prompts" && frame.chatId === chatId && frame.count === 1,
        "early send queued",
        from,
      );
      await delay(300);
      assert.equal(
        (await server.markerLines()).some(line => line.startsWith("prompt-start:")),
        false,
        "nothing reaches the agent before it is ready",
      );

      await writeFile(server.initializeGatePath!, "");
      await server.waitForChatReady(chatId);
      await server.waitForMarker(lines => lines.includes("prompt-start:early hello"), "queued prompt delivered on ready");
      await a.waitFor(frame => isReceipt(frame, actionId) && frame.outcome === "sent", "early send sent", from);
      const since = a.frames.slice(from);
      assert.deepEqual(since.filter(frame => frame.t === "failed-work" && Array.isArray(frame.rows) && (frame.rows as unknown[]).length > 0), [], "no failed work");
      assert.deepEqual(since.filter(frame => frame.t === "prompt-error"), [], "nothing is restored to the composer");
    } finally {
      a?.ws.terminate();
      await server.dispose();
    }
  });
});
