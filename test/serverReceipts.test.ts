// 49-11 (D-12/D-13/D-14/D-15/D-16): submission receipts over real sockets.
// One receipt per send (presence only), a resume push of everything still
// unacknowledged, a tab-scoped lookup that an action id cannot widen, an
// acknowledgment that tombstones the record, and host-side atomic restore of
// rejected work into the origin composer only.

import assert from "node:assert/strict";
import {writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startStandaloneFixture } from "./support/isolatedServer.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import {
  bindFresh as bindFreshTab,
  launchAndAwaitReady,
  promptOnce as promptOnceShared,
  resumeWith as resumeTab,
} from "./support/standaloneApi.js";
import { observationWindow } from "./support/ticks.js";
import { waitFor } from "./support/waitFor.js";
import { SMOKE_AGENT, smokeAgentDefinition } from "./support/smokeAgents.js";

type ResumeReply = { t: "tab/resume"; status: "resumed" | "fresh"; token: string; reason?: string };
type Receipt = {
  t: "receipt";
  chatId: string;
  actionId: string;
  outcome: "accepted" | "sent" | "failed" | "uncertain";
  reason?: string;
  restored?: boolean;
  failedWork?: true;
};
type Receipts = {
  t: "receipts";
  receipts: Receipt[];
  rejected: { chatId: string; actionId: string; sequence: number; count: number }[];
};

async function receiptServer() {
  let otherDir = "";
  let agentDefinition: ReturnType<typeof smokeAgentDefinition> | undefined;
  const server = await startStandaloneFixture({
    port: 0,
    markerTimeoutMs: 10_000,
    prepare: async paths => { otherDir = await paths.projectDir("other-"); },
    agents: (_paths, markerPath) => {
      agentDefinition = smokeAgentDefinition({ script: SMOKE_AGENT, displayName: "Agent One", env: { SMOKE_MARKER: markerPath } });
      // 49-11: a definite agent answer (the prompt RPC is answered with an error).
      const refuseAgentDefinition = smokeAgentDefinition({ script: SMOKE_AGENT, displayName: "Refusing Agent", env: { SMOKE_MARKER: markerPath, SMOKE_REFUSE_PROMPT: "1" } });
      // 49-11: a transport close right after the prompt request arrived.
      const closeAgentDefinition = smokeAgentDefinition({ script: SMOKE_AGENT, displayName: "Closing Agent", env: { SMOKE_MARKER: markerPath, SMOKE_EXIT_ON_PROMPT: "1" } });
      return { one: agentDefinition, refuse: refuseAgentDefinition, close: closeAgentDefinition };
    },
  });
  const { origin, cookie, projectId } = server;
  const otherProjectId = (await server.selectProject(otherDir)).projectId;
  const beacon = async (body: unknown): Promise<number> => {
    const response = await fetch(`${origin}/api/tab/pagehide`, {
      method: "POST",
      headers: { origin, cookie, "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    return response.status;
  };
  return {
    runtime: server.runtime,
    origin,
    cookie,
    projectId,
    otherProjectId,
    markerLines: server.markerLines,
    waitForMarker: server.waitForMarker,
    waitForChatReady: server.waitForChatReady,
    beacon,
    dispose: server.dispose,
    agentDefinition: agentDefinition!,
  };
}

type Server = Awaited<ReturnType<typeof receiptServer>>;

const tabContextsOf = (server: Server) =>
  server.runtime.server.projects.get(server.projectId)!.tabContexts();

const waitForTabRelease = (server: Server, token: string): Promise<void> =>
  waitFor(() => tabContextsOf(server).get(token)?.owner === undefined, "the tab to disconnect", 5_000);

const isResume = (frame: Frame): frame is Frame & ResumeReply => frame.t === "tab/resume";
const isReceipt = (frame: Frame): frame is Frame & Receipt => frame.t === "receipt";
const isReceipts = (frame: Frame): frame is Frame & Receipts => frame.t === "receipts";

const launch = (client: WsClient, server: Server, agentName = "one"): Promise<{ chatId: string }> =>
  launchAndAwaitReady(client, server, agentName, { labelPrefix: "" });

/** A token-less first bind mints a fresh context and answers its token. */
const bindFresh = (client: WsClient, server: Server): Promise<string> => bindFreshTab(client, server.projectId);

const resumeWith = async (client: WsClient, server: Server, token: string): Promise<void> => {
  await resumeTab(client, server.projectId, token);
};

/** Send one prompt and wait for the agent fixture to start AND finish it. */
const promptOnce = (
  client: WsClient,
  server: Server,
  chatId: string,
  text: string,
  actionId?: string,
): Promise<void> => promptOnceShared(client, server, chatId, text, { actionId });

const promptStarts = async (server: Server): Promise<number> =>
  (await server.markerLines()).filter(line => line.startsWith("prompt-start:")).length;
const promptDone = async (server: Server): Promise<number> =>
  (await server.markerLines()).filter(line => line === "prompt-done").length;

/** Send and wait for the one settled receipt of the action id. */
async function sendAndSettle(
  client: WsClient,
  server: Server,
  chatId: string,
  text: string,
  actionId: string,
): Promise<Receipt> {
  const from = client.frames.length;
  client.send({ command: "chat/send", projectId: server.projectId, chatId, text, actionId });
  return await client.waitFor(
    frame => isReceipt(frame) && frame.actionId === actionId && frame.outcome !== "accepted",
    `settled receipt ${actionId}`,
    from,
  ) as Frame & Receipt;
}

/** This tab context's private composer text for the chat. */
function hostDraft(server: Server, token: string, chatId: string): string {
  const context = server.runtime.server.projects.get(server.projectId)!.tabContexts().get(token);
  assert.ok(context !== undefined, "the tab context is still stored");
  return context.viewContext.displayStore.draftOf(chatId);
}

/** A second live root of the same project, created outside this tab's view. */
async function secondChat(server: Server): Promise<string> {
  const runtime = server.runtime.server.projects.get(server.projectId)!;
  // Consent is project-scoped and durable; the helper grants it host-side so a
  // second root can exist without a second launcher round-trip.
  runtime.consent.grant("one", server.agentDefinition);
  const outcome = await runtime.application()!.service.startConversation(
    { name: "one", agentDefinition: server.agentDefinition },
    { cwdDir: runtime.canonicalDir },
  );
  assert.equal(outcome.status, "started");
  return (outcome as { chatId: string }).chatId;
}

/** Present a chat this tab has not shown yet. */
async function present(client: WsClient, server: Server, chatId: string): Promise<void> {
  const from = client.frames.length;
  client.send({ command: "overview/activate", projectId: server.projectId, chatId });
  await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId, "show-chat", from);
}

describe("server submission receipts (49-11, D-12/D-13)", function () {
  this.timeout(120_000);
  it("posts an accepted receipt then exactly one settled receipt without the text", async function () {
    const server = await receiptServer();
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie);
      await bindFresh(client, server);
      const { chatId } = await launch(client, server);

      const text = "receipt sentinel alpha 49-11";
      const from = client.frames.length;
      client.send({ command: "chat/send", projectId: server.projectId, chatId, text, actionId: "act-1" });
      const accepted = await client.waitFor(frame => isReceipt(frame) && frame.actionId === "act-1", "accepted receipt", from) as Frame & Receipt;
      assert.equal(accepted.outcome, "accepted", "the verdict is reported before delivery settles");
      assert.equal(accepted.chatId, chatId);
      const settled = await client.waitFor(
        frame => isReceipt(frame) && frame.actionId === "act-1" && frame.outcome !== "accepted",
        "settled receipt",
        from,
      ) as Frame & Receipt;
      assert.equal(settled.outcome, "sent");

      const receipts = client.frames.slice(from).filter(isReceipt);
      assert.equal(receipts.length, 2, "exactly one accepted and one settled receipt");
      for (const receipt of receipts) {
        assert.equal(JSON.stringify(receipt).includes(text), false, "a receipt never carries the submitted text");
        assert.equal(JSON.stringify(receipt).includes("descriptor"), false, "a receipt never carries a descriptor");
      }
      assert.equal(Object.keys(settled).includes("restored"), false, "a sent receipt carries no restore flag");
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("keeps Sending… through an agent stderr row during session/new and clears it once the turn runs", async function () {
    const server = await receiptServer();
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie);
      await bindFresh(client, server);
      const { chatId } = await launch(client, server);
      const from = client.frames.length;
      // The fixture writes to stderr at session/new and at prompt start, before any agent row.
      await promptOnce(client, server, chatId, "delivery status stderr", "act-status-stderr");
      const sending = await client.waitFor(
        frame => frame.t === "message/set"
          && (frame.message as { code?: string } | undefined)?.code === "delivery.sending",
        "host Sending… message",
        from,
      ) as Frame & { message: { key: string } };
      await client.waitFor(
        frame => frame.t === "message/clear" && frame.key === sending.message.key,
        "Sending… clear",
        from,
      );
      const frames = client.frames.slice(from);
      const rowType = (frame: Frame): string | undefined => {
        const op = (frame as { op?: { kind?: string; item?: { type?: string } } }).op;
        return frame.t === "op" && op?.kind === "append" ? op.item?.type : undefined;
      };
      const clearAt = frames.findIndex(frame => frame.t === "message/clear" && frame.key === sending.message.key);
      const stderrAt = frames.findIndex(frame => rowType(frame) === "stderr");
      const agentAt = frames.findIndex(frame => { const type = rowType(frame); return type !== undefined && !["user", "stderr", "notice"].includes(type); });
      assert.ok(stderrAt >= 0, "the agent's stderr row reached the client");
      assert.ok(agentAt >= 0, "an agent row reached the client");
      // The first stderr row arrives during session/new, before the turn runs: Sending… stays.
      assert.ok(stderrAt < clearAt, "Sending… survived the stderr row written during session/new");
      // The host clears just before it forwards the first row that shows the turn running
      // (stderr once the prompt started, or the first agent row).
      assert.ok(clearAt < agentAt, "Sending… cleared no later than the first agent row");
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("does not say Sending… again to a client that comes back while the agent works", async function () {
    const server = await receiptServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const token = await bindFresh(a, server);
      const { chatId } = await launch(a, server);
      const from = a.frames.length;
      a.send({ command: "chat/send", projectId: server.projectId, chatId, text: "hold while away", actionId: "act-away" });
      const isSending = (frame: Frame): boolean => JSON.stringify(frame).includes('"delivery.sending"');
      const sending = await a.waitFor(isSending, "host Sending… message", from) as Frame & { message: { key: string } };
      await a.waitFor(frame => frame.t === "message/clear" && frame.key === sending.message.key, "Sending… clear", from);

      a.ws.terminate();
      a = undefined;
      await waitForTabRelease(server, token);
      b = await connectClient(server.origin, server.cookie);
      await resumeWith(b, server, token);
      const push = await b.waitFor(isReceipts, "receipts push") as Frame & Receipts;
      assert.deepEqual(push.receipts, [{ actionId: "act-away", chatId, outcome: "accepted" }], "the turn still runs");
      await b.sync();
      assert.deepEqual(b.frames.filter(isSending), []);
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("clears the sent draft at acceptance so a reload before the receipt cannot restore it", async function () {
    const server = await receiptServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const token = await bindFresh(a, server);
      const { chatId } = await launch(a, server);
      const text = "sent once draft alpha";
      a.send({ command: "chat/draft", projectId: server.projectId, chatId, text });
      const from = a.frames.length;
      // No follow-up empty chat/draft: the composer never saw the receipt.
      await sendAndSettle(a, server, chatId, text, "act-draft-1");
      assert.ok(a.frames.slice(from).some(frame => isReceipt(frame) && frame.outcome === "accepted"));
      assert.equal(hostDraft(server, token, chatId), "", "acceptance consumed the host draft");

      a.ws.terminate();
      a = undefined;
      await waitForTabRelease(server, token);
      b = await connectClient(server.origin, server.cookie);
      await resumeWith(b, server, token);
      await b.waitFor(isReceipts, "receipts push");
      assert.equal(b.frames.some(frame => frame.draft === text), false, "the resumed composer gets no sent text");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("pushes every unacknowledged receipt once after the resume tail", async function () {
    const server = await receiptServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const token = await bindFresh(a, server);
      const { chatId } = await launch(a, server);
      await promptOnce(a, server, chatId, "resume receipt alpha 49-11", "act-resume-1");
      await a.waitFor(frame => isReceipt(frame) && frame.actionId === "act-resume-1" && frame.outcome === "sent", "sent receipt");

      a.ws.terminate();
      a = undefined;
      await waitForTabRelease(server, token);

      b = await connectClient(server.origin, server.cookie);
      await resumeWith(b, server, token);
      const push = await b.waitFor(isReceipts, "receipts push") as Frame & Receipts;
      assert.deepEqual(push.receipts, [{ actionId: "act-resume-1", chatId, outcome: "sent" }]);
      assert.deepEqual(push.rejected, []);

      // The push follows the resume tail, never precedes it.
      let lastTail = -1;
      b.frames.forEach((frame, index) => {
        if (frame.t === "turn-health" || (frame.t === "view" && frame.view === "show-chat")) lastTail = index;
      });
      const pushIndex = b.frames.indexOf(push);
      assert.ok(lastTail >= 0 && pushIndex > lastTail, "the receipts push lands after the resumed presentation tail");
      assert.equal(b.frames.filter(isReceipts).length, 1, "the push arrives once per resume");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("delivers a receipt that settles after replacement to the current owner only", async function () {
    const server = await receiptServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    let c: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const token = await bindFresh(a, server);
      const { chatId } = await launch(a, server);
      const actionId = "act-settles-after-replace";

      // The send is accepted while A owns the context; the agent holds it.
      a.send({ command: "chat/send", projectId: server.projectId, chatId, text: "hold settled after replace 49-14", actionId });
      await a.waitFor(frame => isReceipt(frame) && frame.actionId === actionId && frame.outcome === "accepted", "accepted receipt");
      await server.waitForMarker(lines => lines.some(line => line.startsWith("prompt-start:hold")), "held prompt");

      // A beacon-backed resume replaces A with B on the same context.
      assert.equal(await server.beacon({ projectId: server.projectId, token }), 204);
      b = await connectClient(server.origin, server.cookie);
      await resumeWith(b, server, token);
      await a.waitFor(frame => frame.t === "tab/superseded", "superseded frame");
      const push = await b.waitFor(isReceipts, "resume receipts push") as Frame & Receipts;
      assert.deepEqual(push.receipts, [{ actionId, chatId, outcome: "accepted" }], "the resume push sees only the accepted outcome");

      // A third, unrelated tab context must never see this receipt.
      c = await connectClient(server.origin, server.cookie);
      await bindFresh(c, server);

      const aFrom = a.frames.length;
      const bFrom = b.frames.length;
      const cFrom = c.frames.length;
      const application = server.runtime.server.projects.get(server.projectId)!.application()!;
      const chat = application.registry.get(chatId)!.chat;
      // The smoke agent holds the turn once its warmup has streamed.
      await b.waitFor(
        frame => JSON.stringify(frame).includes("Smoke stream 2."),
        "the held turn armed",
        bFrom,
      );
      const identity = chat.turnIdentity();
      assert.equal(identity.status, "active", "the held turn is the live identity");
      assert.equal(await chat.cancelTurn({ generation: identity.generation, turnToken: identity.turnToken }), true);

      const settled = await b.waitFor(
        frame => isReceipt(frame) && frame.actionId === actionId && frame.outcome === "sent",
        "settled receipt on the replacing connection",
        bFrom,
      ) as Frame & Receipt;
      assert.equal(settled.chatId, chatId);
      assert.equal(
        b.frames.slice(bFrom).filter(frame => isReceipts(frame) || isReceipt(frame)).length,
        1,
        "exactly one settled delivery to the current owner",
      );

      // The replaced connection stays silent (49-08), and no other tab context
      // ever receives this tab context's projection. A superseded socket answers
      // no barrier, so give the sibling connections a named quiet window.
      await c.sync();
      await observationWindow(200, "the replaced connection emits no receipt");
      assert.deepEqual(
        a.frames.slice(aFrom).filter(frame => isReceipt(frame) || isReceipts(frame)),
        [],
        "the replaced connection emits no receipt",
      );
      assert.deepEqual(
        c.frames.slice(cFrom).filter(frame => isReceipt(frame) || isReceipts(frame)),
        [],
        "a third tab context never sees the receipt",
      );

      // The current owner's ack still tombstones the settled record.
      b.send({ command: "receipt/ack", projectId: server.projectId, chatId, actionId });
      const readFrom = b.frames.length;
      b.send({ command: "receipt/read", projectId: server.projectId, chatId, actionId });
      const answer = await b.waitFor(
        frame => frame.t === "receipt" || frame.t === "receipt-absent",
        "owner receipt lookup after ack",
        readFrom,
      );
      assert.equal(answer.t, "receipt", "the owner still answers its own tombstone");
      assert.equal(answer.outcome, "sent");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      c?.ws.terminate();
      await server.dispose();
    }
  });

  it("acknowledging removes the action from the next push and a re-send never prompts again", async function () {
    const server = await receiptServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    let c: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const token = await bindFresh(a, server);
      const { chatId } = await launch(a, server);
      const text = "acked receipt alpha 49-11";
      await promptOnce(a, server, chatId, text, "act-ack-1");

      a.send({ command: "receipt/ack", projectId: server.projectId, chatId, actionId: "act-ack-1" });
      await a.sync();
      a.ws.terminate();
      a = undefined;
      await waitForTabRelease(server, token);

      b = await connectClient(server.origin, server.cookie);
      await resumeWith(b, server, token);
      const push = await b.waitFor(isReceipts, "receipts push") as Frame & Receipts;
      assert.deepEqual(push.receipts, [], "an acknowledged action never reappears");
      assert.deepEqual(push.rejected, []);

      // Re-sending the acknowledged id is not a second submission.
      const starts = await promptStarts(server);
      const sessions = (await server.markerLines()).filter(line => line === "session-new").length;
      b.send({ command: "chat/send", projectId: server.projectId, chatId, text, actionId: "act-ack-1" });
      await b.sync();
      // The negative prompt check reads an external process marker: allow it a beat.
      await observationWindow(300, "an acknowledged replay issues no prompt");
      assert.equal(await promptStarts(server), starts, "an acknowledged replay issues no prompt request");
      assert.equal(
        (await server.markerLines()).filter(line => line === "session-new").length,
        sessions,
        "an acknowledged replay issues no session request",
      );
      assert.deepEqual(b.frames.slice().filter(frame => isReceipt(frame) && frame.actionId === "act-ack-1"), [], "no new receipt for an acknowledged id");

      b.ws.terminate();
      b = undefined;
      await waitForTabRelease(server, token);

      c = await connectClient(server.origin, server.cookie);
      await resumeWith(c, server, token);
      const second = await c.waitFor(isReceipts, "second push") as Frame & Receipts;
      assert.deepEqual(second.receipts, [], "the replay never resurrects the tombstoned receipt");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      c?.ws.terminate();
      await server.dispose();
    }
  });
});

describe("server submission receipts: failed, busy and uncertain outcomes (51-04, D-02)", function () {
  this.timeout(90_000);
  it("reports a refused submission as one direct failed-work row and never restores the draft", async function () {
    const server = await receiptServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const token = await bindFresh(a, server);
      const { chatId } = await launch(a, server, "refuse");
      const text = "refused failed-work alpha 51-04";

      const from = a.frames.length;
      const failed = await sendAndSettle(a, server, chatId, text, "act-refuse-1");
      assert.equal(failed.outcome, "failed");
      assert.equal("restored" in failed, false, "no settle restore flag exists");
      assert.equal(failed.failedWork, true, "the settled receipt names its failed-work row");
      assert.equal(JSON.stringify(failed).includes(text), false, "the receipt never carries the text");
      assert.equal(a.frames.filter(frame => frame.t === "prompt-error").length, 0, "no inherited prompt-error");
      assert.equal(hostDraft(server, token, chatId), "", "the composer is never injected");

      const rowFrame = await a.waitFor(
        frame => frame.t === "failed-work" && frame.chatId === chatId,
        "failed-work row",
        from,
      ) as Frame & { rows: Array<Record<string, unknown>> };
      assert.equal(rowFrame.rows.length, 1);
      assert.equal(rowFrame.rows[0]!.text, text);
      assert.equal(rowFrame.rows[0]!.outcome, "failed");

      a.ws.terminate();
      a = undefined;
      await waitForTabRelease(server, token);
      b = await connectClient(server.origin, server.cookie);
      await resumeWith(b, server, token);
      const push = await b.waitFor(isReceipts, "receipts push") as Frame & Receipts;
      assert.deepEqual(push.rejected, [], "a failed-work row is never also rejected work");
      assert.deepEqual(push.receipts, [], "a transferred failure leaves no receipt behind");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("never overwrites a newer draft on a direct failure", async function () {
    const server = await receiptServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const token = await bindFresh(a, server);
      const { chatId } = await launch(a, server, "refuse");
      a.send({ command: "chat/draft", projectId: server.projectId, chatId, text: "newer" });
      await a.sync();

      const text = "refused with draft alpha 51-04";
      const from = a.frames.length;
      const failed = await sendAndSettle(a, server, chatId, text, "act-refuse-2");
      assert.equal(failed.outcome, "failed");
      assert.equal(failed.failedWork, true);
      assert.equal(a.frames.filter(frame => frame.t === "prompt-error").length, 0, "no restore frame exists");
      assert.equal(hostDraft(server, token, chatId), "newer", "the newer host draft is untouched");
      await a.waitFor(frame => frame.t === "failed-work" && frame.chatId === chatId, "failed row", from);

      a.ws.terminate();
      a = undefined;
      await waitForTabRelease(server, token);
      b = await connectClient(server.origin, server.cookie);
      await resumeWith(b, server, token);
      const push = await b.waitFor(isReceipts, "receipts push") as Frame & Receipts;
      assert.deepEqual(push.rejected, [], "a direct failure creates no rejected row");
      assert.deepEqual(push.receipts, [], "the failed work is projected by its own row");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("keeps an uncertain delivery as a failed-work row, not a receipt notice", async function () {
    const server = await receiptServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const token = await bindFresh(a, server);
      const { chatId } = await launch(a, server, "close");

      const from = a.frames.length;
      const uncertain = await sendAndSettle(a, server, chatId, "uncertain alpha 51-04", "act-uncertain-1");
      assert.equal(uncertain.outcome, "uncertain");
      assert.equal(uncertain.failedWork, true, "the uncertain settle names its row");
      assert.equal("restored" in uncertain, false, "an uncertain receipt carries no restore flag");
      assert.equal(a.frames.filter(frame => frame.t === "prompt-error").length, 0, "uncertain is never restored");
      assert.equal(hostDraft(server, token, chatId), "", "the composer stays empty");
      const rowFrame = await a.waitFor(
        frame => frame.t === "failed-work" && frame.chatId === chatId,
        "uncertain row",
        from,
      ) as Frame & { rows: Array<Record<string, unknown>> };
      assert.equal(rowFrame.rows[0]!.outcome, "uncertain");
      assert.equal(rowFrame.rows[0]!.text, "uncertain alpha 51-04");

      a.ws.terminate();
      a = undefined;
      await waitForTabRelease(server, token);
      b = await connectClient(server.origin, server.cookie);
      await resumeWith(b, server, token);
      const push = await b.waitFor(isReceipts, "receipts push") as Frame & Receipts;
      assert.deepEqual(push.receipts, [], "the row carries the uncertainty notice, not a tombstone");
      assert.deepEqual(push.rejected, [], "an uncertain outcome is not rejected work");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("keeps two identical-text submissions distinct: only the failed one leaves a failed row", async function () {
    const server = await receiptServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const token = await bindFresh(a, server);
      const { chatId } = await launch(a, server, "refuse");
      const secondChatId = await secondChat(server);
      const text = "same text alpha 51-04";

      const from = a.frames.length;
      const failed = await sendAndSettle(a, server, chatId, text, "act-x");
      assert.equal(failed.outcome, "failed");
      await present(a, server, secondChatId);
      const sent = await sendAndSettle(a, server, secondChatId, text, "act-y");
      assert.equal(sent.outcome, "sent");
      const rows = a.frames.slice(from).filter(frame => frame.t === "failed-work" && frame.chatId === chatId) as Array<Frame & { chatId: string; rows: Array<Record<string, unknown>> }>;
      assert.equal(rows.length, 1, "one failed row only");
      assert.equal(rows[0]!.chatId, chatId);
      assert.equal(rows[0]!.rows.length, 1);
      assert.equal(rows[0]!.rows[0]!.text, text);

      a.ws.terminate();
      a = undefined;
      await waitForTabRelease(server, token);
      b = await connectClient(server.origin, server.cookie);
      await resumeWith(b, server, token);
      const push = await b.waitFor(isReceipts, "receipts push") as Frame & Receipts;
      assert.deepEqual(push.rejected, [], "no rejected rows exist");
      assert.deepEqual(
        push.receipts.map(receipt => receipt.actionId),
        ["act-y"],
        "only the sent action still has a live receipt; the failed one is chat-owned work",
      );
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("refuses a restore for a direct failure: no rejected row exists to restore", async function () {
    const server = await receiptServer();
    let a: WsClient | undefined;
    let z: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const token = await bindFresh(a, server);
      const { chatId } = await launch(a, server, "refuse");
      const text = "explicit restore alpha 51-04";
      const failed = await sendAndSettle(a, server, chatId, text, "act-restore-1");
      assert.equal(failed.outcome, "failed");

      // A second connection of the same project never sees the text.
      z = await connectClient(server.origin, server.cookie);
      await bindFresh(z, server);

      const refusedFrom = a.frames.length;
      a.send({ command: "receipt/restore", projectId: server.projectId, chatId, actionId: "act-restore-1" });
      const refused = await a.waitFor(frame => frame.t === "receipt-restore-refused", "not-presented refusal", refusedFrom) as Frame & {
        reason?: string;
      };
      assert.equal(refused.reason, "not-presented", "a failed-work row is not a restorable rejected row");
      assert.equal(hostDraft(server, token, chatId), "", "nothing is injected");
      // Failed work is chat-owned, so a tab presenting the chat may see the
      // row; what must never happen is a restore or a draft injection there.
      assert.deepEqual(z.frames.filter(frame => frame.t === "receipt-restored"), [], "the other connection receives no restore");
      assert.equal(z.frames.filter(frame => frame.t === "prompt-error").length, 0, "no draft restore frame");
    } finally {
      a?.ws.terminate();
      z?.ws.terminate();
      await server.dispose();
    }
  });
});

describe("server submission receipts: tab-scoped lookup (49-11, D-13)", function () {
  this.timeout(180_000);
  it("answers for this tab's own id and absent for a copied or unknown id", async function () {
    const server = await receiptServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      await bindFresh(a, server);
      const { chatId } = await launch(a, server);
      await sendAndSettle(a, server, chatId, "own receipt alpha 49-11", "act-own");

      // Another tab context of the same project and chat mints its own id.
      b = await connectClient(server.origin, server.cookie);
      await bindFresh(b, server);
      await present(b, server, chatId);
      await sendAndSettle(b, server, chatId, "foreign receipt alpha 49-11", "act-foreign");

      const read = async (actionId: string): Promise<Frame> => {
        const from = a!.frames.length;
        a!.send({ command: "receipt/read", projectId: server.projectId, chatId, actionId });
        return await a!.waitFor(
          frame => (frame.t === "receipt" && frame.actionId === actionId) || (frame.t === "receipt-absent" && frame.actionId === actionId),
          `receipt answer ${actionId}`,
          from,
        );
      };

      const own = await read("act-own");
      assert.equal(own.t, "receipt");
      assert.equal(own.outcome, "sent");

      const foreign = await read("act-foreign");
      assert.equal(foreign.t, "receipt-absent", "a copied action id discloses nothing");
      assert.equal("outcome" in foreign, false, "no outcome crosses for another tab's id");

      const unknown = await read("act-never-used");
      assert.equal(unknown.t, "receipt-absent", "an id with no record answers absent");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("answers absent for an id owned by an evicted context", async function () {
    const server = await receiptServer();
    const clients: WsClient[] = [];
    try {
      const a = await connectClient(server.origin, server.cookie);
      clients.push(a);
      const token = await bindFresh(a, server);
      const { chatId } = await launch(a, server);
      await promptOnce(a, server, chatId, "evicted receipt alpha 49-11", "act-evicted");
      a.ws.terminate();
      clients.splice(clients.indexOf(a), 1);
      await waitForTabRelease(server, token);

      // 32 detached contexts plus A's: the store evicts the least recently
      // detached one (A), releasing its acceptance payloads.
      for (let index = 0; index < 32; index += 1) {
        const filler = await connectClient(server.origin, server.cookie);
        const from = filler.frames.length;
        filler.send({ command: "webview/ready", projectId: server.projectId });
        const fillerReply = await filler.waitFor(isResume, "filler token", from) as Frame & ResumeReply;
        filler.ws.terminate();
        await waitForTabRelease(server, fillerReply.token);
      }
      await waitFor(() => tabContextsOf(server).get(token) === undefined, "the source context to be evicted", 5_000);

      const c = await connectClient(server.origin, server.cookie);
      clients.push(c);
      const from = c.frames.length;
      c.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      const reply = await c.waitFor(isResume, "evicted resume reply", from) as Frame & ResumeReply;
      assert.equal(reply.status, "fresh", "an evicted token mints a fresh context");
      assert.equal(reply.reason, "evicted");
      assert.notEqual(reply.token, token);

      c.send({ command: "receipt/read", projectId: server.projectId, chatId, actionId: "act-evicted" });
      const answer = await c.waitFor(frame => frame.t === "receipt-absent" || frame.t === "receipt", "receipt answer", from);
      assert.equal(answer.t, "receipt-absent", "an evicted context's id is absent for the fresh one");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("refuses a malformed action id without logging the value", async function () {
    const server = await receiptServer();
    let a: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      await bindFresh(a, server);
      const { chatId } = await launch(a, server);

      const chunks: string[] = [];
      const write = process.stderr.write.bind(process.stderr);
      const from = a.frames.length;
      process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]): boolean => {
        chunks.push(String(chunk));
        return (write as (...args: unknown[]) => boolean)(chunk, ...rest);
      }) as typeof process.stderr.write;
      try {
        a.send({ command: "receipt/read", projectId: server.projectId, chatId, actionId: "bad id!" });
        a.send({ command: "receipt/ack", projectId: server.projectId, chatId, actionId: "bad id!" });
        a.send({ command: "receipt/restore", projectId: server.projectId, chatId, actionId: "bad id!" });
        await a.sync();
      } finally {
        process.stderr.write = write;
      }
      assert.deepEqual(
        a.frames.slice(from).filter(frame => frame.t === "receipt" || frame.t === "receipt-absent" || frame.t === "receipt-restore-refused"),
        [],
        "a malformed action id produces no receipt frame",
      );
      assert.equal(chunks.join("").includes("bad id!"), false, "the malformed value never reaches a log line");
    } finally {
      a?.ws.terminate();
      await server.dispose();
    }
  });

  it("refuses a receipt command from a superseded connection and refuses an extra key", async function () {
    const server = await receiptServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const token = await bindFresh(a, server);
      const { chatId } = await launch(a, server);
      await sendAndSettle(a, server, chatId, "fenced receipt alpha 49-11", "act-fence");

      assert.equal(await server.beacon({ projectId: server.projectId, token }), 204);
      b = await connectClient(server.origin, server.cookie);
      await resumeWith(b, server, token);
      await a.waitFor(frame => frame.t === "tab/superseded", "superseded frame");

      const fencedFrom = a.frames.length;
      a.send({ command: "receipt/read", projectId: server.projectId, chatId, actionId: "act-fence" });
      a.send({ command: "receipt/restore", projectId: server.projectId, chatId, actionId: "act-fence" });
      await observationWindow(300, "a superseded connection is fenced");
      assert.deepEqual(a.frames.slice(fencedFrom), [], "a superseded connection is fenced");

      // The owner still answers, and an extra key is refused.
      const from = b.frames.length;
      b.send({ command: "receipt/read", projectId: server.projectId, chatId, actionId: "act-fence" });
      const answer = await b.waitFor(frame => frame.t === "receipt" && frame.actionId === "act-fence", "owner receipt", from);
      assert.equal(answer.outcome, "sent");

      const forgedFrom = b.frames.length;
      b.send({ command: "receipt/read", projectId: server.projectId, chatId, actionId: "act-fence", forgedExtraField: true });
      b.send({ command: "receipt/ack", projectId: server.projectId, chatId, actionId: "act-fence", reason: "sent" });
      await b.sync();
      assert.deepEqual(b.frames.slice(forgedFrom).filter(frame => frame.t !== "op" && frame.t !== "diagnostics"), [], "an extra key never answers");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("never both lists and loses a record when an ack races a resume", async function () {
    const server = await receiptServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    let c: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const token = await bindFresh(a, server);
      const { chatId } = await launch(a, server);
      await sendAndSettle(a, server, chatId, "race receipt alpha 49-11", "act-race");

      // The ack is sent on the old socket; the beacon and the new connection
      // race it in the same tick region.
      a.send({ command: "receipt/ack", projectId: server.projectId, chatId, actionId: "act-race" });
      assert.equal(await server.beacon({ projectId: server.projectId, token }), 204);
      b = await connectClient(server.origin, server.cookie);
      await resumeWith(b, server, token);
      const push = await b.waitFor(isReceipts, "receipts push") as Frame & Receipts;
      const listed = push.receipts.some(receipt => receipt.actionId === "act-race");

      if (listed) {
        // The ack arrived after the push snapshot: the row is still live and
        // can be acknowledged again — it is never lost.
        b.send({ command: "receipt/ack", projectId: server.projectId, chatId, actionId: "act-race" });
        await b.sync();
        b.ws.terminate();
        b = undefined;
        await waitForTabRelease(server, token);
        c = await connectClient(server.origin, server.cookie);
        await resumeWith(c, server, token);
        const after = await c.waitFor(isReceipts, "second push") as Frame & Receipts;
        assert.equal(after.receipts.some(receipt => receipt.actionId === "act-race"), false, "the acknowledged row is gone");
      } else {
        // The ack won: only the payload-free tombstone remains, and the lookup
        // still reports its settled outcome.
        const from = b.frames.length;
        b.send({ command: "receipt/read", projectId: server.projectId, chatId, actionId: "act-race" });
        const answer = await b.waitFor(frame => frame.t === "receipt" || frame.t === "receipt-absent", "tombstone answer", from);
        assert.equal(answer.t, "receipt", "the record is not lost — its outcome survives");
        assert.equal((answer as Frame & Receipt).outcome, "sent");
      }
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      c?.ws.terminate();
      await server.dispose();
    }
  });

  it("refuses a malformed chat/send action id before acceptance", async function () {
    const server = await receiptServer();
    let a: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      await bindFresh(a, server);
      const { chatId } = await launch(a, server);
      const starts = await promptStarts(server);
      const from = a.frames.length;
      a.send({ command: "chat/send", projectId: server.projectId, chatId, text: "bad id send", actionId: "bad id!" });
      const refused = await a.waitFor(frame => frame.t === "submission-refused", "malformed send refused", from);
      assert.equal(refused.reason, "chat/send without a bounded action id");
      assert.equal(String(refused.reason).includes("bad id!"), false, "the malformed value never enters the reason");
      await a.sync();
      assert.deepEqual(
        a.frames.slice(from).filter(frame => frame.t === "receipt"),
        [],
        "nothing was accepted for a malformed action id",
      );
      assert.equal(await promptStarts(server), starts, "the agent received nothing");
    } finally {
      a?.ws.terminate();
      await server.dispose();
    }
  });

  it("accepts a client action id equal to the exhaustion sentinel", async function () {
    const server = await receiptServer();
    let a: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      await bindFresh(a, server);
      const { chatId } = await launch(a, server);
      const from = a.frames.length;
      a.send({ command: "chat/send", projectId: server.projectId, chatId, text: "sentinel id", actionId: "counter-exhausted" });
      const accepted = await a.waitFor(
        frame => frame.t === "receipt" && frame.actionId === "counter-exhausted",
        "sentinel accepted receipt",
        from,
      );
      assert.equal(accepted.outcome, "accepted");
      const sent = await a.waitFor(
        frame => frame.t === "receipt" && frame.actionId === "counter-exhausted" && frame.outcome === "sent",
        "sentinel sent receipt",
        from,
        20_000,
      );
      assert.equal(sent.outcome, "sent");
      assert.deepEqual(
        a.frames.slice(from).filter(frame => frame.t === "submission-refused"),
        [],
        "the client id is not mistaken for the exhaustion sentinel",
      );
    } finally {
      a?.ws.terminate();
      await server.dispose();
    }
  });
});
