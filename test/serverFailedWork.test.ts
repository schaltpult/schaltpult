// 51-04 (FAIL-01, QUEUE-01): the real standalone server. A browser send while
// a turn runs joins the chat-shared FIFO, the queued delivery fails, and every
// connection presenting that chat receives the same full-text failed row while
// only the submitter gets the settled receipt. No busy refusal, no rejected
// row, no inherited prompt-error.
//
// Every spawned server/agent is disposed in finally; a failed setup disposes
// before rethrowing (AGENTS.md: never leak a child).

import assert from "node:assert/strict";
import { rm, writeFile } from "node:fs/promises";
import { failedServer } from "./support/failedServer.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import { bindFresh as bindFreshTab, resumeWith as resumeTab, waitForTabResume } from "./support/standaloneApi.js";
import { waitFor } from "./support/waitFor.js";
import {
  activate,
  launch,
  promptStarts,
  queueFailedRow,
  rowsOf,
  send,
} from "./support/failedWorkHarness.js";


type Server = Awaited<ReturnType<typeof failedServer>>;

const tabContextsOf = (server: Server) =>
  server.runtime.server.projects.get(server.project.projectId)!.tabContexts();

async function launcherTab(client: WsClient, server: Server, project = server.project): Promise<void> {
  const from = client.frames.length;
  client.send({ command: "webview/ready", projectId: project.projectId });
  await client.waitFor(frame => frame.t === "overview", "roots snapshot", from);
}

const hasRow = (frame: Frame): boolean => Array.isArray(frame.rows) && (frame.rows as unknown[]).length === 1;

describe("51-04 failed work over the real server (FAIL-01, QUEUE-01)", () => {
  it("queues behind a running turn; the queued delivery fails and both tabs see the same full-text row", async function () {
    this.timeout(120_000);
    const server = await failedServer({ tmpPrefix: "acp-failed-work-" });
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      b = await connectClient(server.origin, server.cookie);
      await launcherTab(b, server);
      const root = await launch(a, server, "one");
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(root.chatId);

      const presentFrom = b.frames.length;
      activate(b, server, root.chatId);
      await b.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === root.chatId,
        "B presentation",
        presentFrom,
      );
      await b.waitFor(frame => frame.t === "queued-prompts" && frame.chatId === root.chatId, "B tail queue", presentFrom);

      let fromA = 0;
      let fromB = 0;
      const actionId = "submit-refuse-two-1";
      const result = await queueFailedRow(server, a, root.chatId, {
        hold: "hold one",
        refuse: "refuse two",
        actionId,
        presentedIn: b,
        beforeRefuse: (_submitter, holdReceipt) => {
          assert.equal(holdReceipt.outcome, "accepted");
          fromA = a!.frames.length;
          fromB = b!.frames.length;
        },
        beforeRelease: async (receipt) => {
          assert.equal(receipt.outcome, "accepted");

          const queuedA = await a!.waitFor(
            frame => frame.t === "queued-prompts" && frame.chatId === root.chatId && frame.lastDelta === "enqueued" && frame.count === 1,
            "A live queue",
            fromA,
          );
          assert.equal(queuedA.live, true, "the queue push is live");
          const queuedB = await b!.waitFor(
            frame => frame.t === "queued-prompts" && frame.chatId === root.chatId && frame.lastDelta === "enqueued" && frame.count === 1,
            "B live queue",
            fromB,
          );
          assert.equal(queuedB.live, true, "the other tab sees the same live queue");
          assert.deepEqual(
            a!.frames.slice(fromA).filter(frame => frame.t === "receipt" && frame.outcome !== "accepted"),
            [],
            "no busy refusal receipt",
          );
          assert.deepEqual(
            a!.frames.slice(fromA).filter(frame => frame.t === "receipts"),
            [],
            "no rejected row push",
          );
        },
      });

      const failedB = result.failed;
      const failedA = await a.waitFor(
        frame => frame.t === "failed-work" && frame.chatId === root.chatId && hasRow(frame),
        "A failed row",
        fromA,
      );
      for (const frame of [failedA, failedB]) {
        assert.equal(frame.live, true, "the failed row is a live push");
        const row = (frame.rows as Array<Record<string, unknown>>)[0]!;
        assert.equal(row.text, "refuse two", "the full text rides the row");
        assert.equal(row.outcome, "failed");
        assert.equal(typeof row.reason, "string");
        assert.deepEqual(row.attachments, []);
        assert.equal(typeof row.itemId, "string");
        assert.equal(typeof row.sequence, "number");
        assert.equal("actionId" in row, false, "the row never carries the action owner identity");
      }

      await a.waitFor(
        frame => frame.t === "queued-prompts" && frame.chatId === root.chatId && frame.lastDelta === "failed",
        "A queue failed delta",
        fromA,
      );
      await b.waitFor(
        frame => frame.t === "queued-prompts" && frame.chatId === root.chatId && frame.lastDelta === "failed",
        "B queue failed delta",
        fromB,
      );

      const receipts = a.frames.slice(fromA).filter(frame => frame.t === "receipt" && frame.actionId === actionId);
      assert.equal(receipts.length, 2, "exactly one accepted receipt and one settled receipt");
      const settled = receipts.find(frame => frame.outcome === "failed");
      assert.ok(settled !== undefined, "the settled receipt reports the failure");
      assert.equal(settled.failedWork, true, "the settled receipt names the failed-work row");
      assert.deepEqual(b.frames.slice(fromB).filter(frame => frame.t === "receipt"), [], "B receives no receipt");

      assert.deepEqual(a.frames.slice(fromA).filter(frame => frame.t === "prompt-error"), [], "A receives no prompt-error");
      assert.deepEqual(b.frames.slice(fromB).filter(frame => frame.t === "prompt-error"), [], "B receives no prompt-error");

      for (const frame of b.frames.slice(fromB)) {
        assert.equal(JSON.stringify(frame).includes(actionId), false, `B frame ${String(frame.t)} leaks the action id`);
      }
      for (const frame of a.frames.slice(fromA)) {
        if (!JSON.stringify(frame).includes(actionId)) continue;
        assert.equal(frame.t, "receipt", `A frame ${String(frame.t)} leaks the action id outside a receipt`);
      }
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });
});

const bindFresh = (client: WsClient, server: Server): Promise<string> => bindFreshTab(client, server.project.projectId);

const resumeWith = async (client: WsClient, server: Server, token: string): Promise<void> => {
  await resumeTab(client, server.project.projectId, token);
};

describe("51-04 direct failures, uncertainty and explicit refusals (FAIL-01, D-02)", () => {
  it("an idle refused send becomes one direct failed row and a failedWork receipt, with no rejected row", async function () {
    this.timeout(120_000);
    const server = await failedServer({ tmpPrefix: "acp-failed-work-" });
    let a: WsClient | undefined;
    let c: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const token = await bindFresh(a, server);
      await writeFile(server.releasePath, "", { flag: "a" });
      const root = await launch(a, server, "one");
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(root.chatId);

      const actionId = "direct-refuse-1";
      const from = a.frames.length;
      send(a, server, root.chatId, "refuse now and leak", actionId);

      const failed = await a.waitFor(
        frame => frame.t === "failed-work" && frame.chatId === root.chatId && hasRow(frame),
        "direct failed row",
        from,
      );
      assert.equal(failed.live, true);
      assert.deepEqual(failed.inserted, { itemId: (failed.rows as Array<Record<string, unknown>>)[0]!.itemId, outcome: "failed", via: "direct" });
      const row = (failed.rows as Array<Record<string, unknown>>)[0]!;
      assert.equal(row.text, "refuse now and leak");
      assert.equal(row.outcome, "failed");
      assert.equal(row.reason, "receipt smoke refuses the prompt [redacted]", "the agent's environment values stay out of the row");

      const receipt = await a.waitFor(
        frame => frame.t === "receipt" && frame.actionId === actionId && frame.outcome !== "accepted",
        "settled receipt",
        from,
      );
      assert.equal(receipt.outcome, "failed");
      assert.equal(receipt.failedWork, true);
      assert.deepEqual(a.frames.slice(from).filter(frame => frame.t === "prompt-error"), [], "no inherited prompt-error");

      // The resume push lists neither a rejected row nor an uncertain notice.
      a.ws.terminate();
      a = undefined;
      await waitFor(() => tabContextsOf(server).get(token)?.owner === undefined, "the sender to disconnect", 5_000);
      c = await connectClient(server.origin, server.cookie);
      const resumeFrom = c.frames.length;
      await resumeWith(c, server, token);
      const push = await c.waitFor(frame => frame.t === "receipts", "receipts push", resumeFrom);
      assert.deepEqual(push.rejected, [], "a failed-work row is never also rejected work");
      assert.deepEqual(
        (push.receipts as Array<Record<string, unknown>>).filter(entry => entry.actionId === actionId && entry.outcome === "uncertain"),
        [],
        "a definite failure is never listed as uncertain",
      );
    } finally {
      a?.ws.terminate();
      c?.ws.terminate();
      await server.dispose();
    }
  });

  it("an agent that vanishes mid-prompt leaves one uncertain row that survives a resume", async function () {
    this.timeout(120_000);
    const server = await failedServer({ tmpPrefix: "acp-failed-work-" });
    let a: WsClient | undefined;
    let c: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const token = await bindFresh(a, server);
      const root = await launch(a, server, "one");
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(root.chatId);

      const actionId = "direct-vanish-1";
      const from = a.frames.length;
      send(a, server, root.chatId, "vanish now", actionId);

      const failed = await a.waitFor(
        frame => frame.t === "failed-work" && frame.chatId === root.chatId && hasRow(frame),
        "uncertain row",
        from,
      );
      assert.equal((failed.rows as Array<Record<string, unknown>>)[0]!.outcome, "uncertain");
      const receipt = await a.waitFor(
        frame => frame.t === "receipt" && frame.actionId === actionId && frame.outcome !== "accepted",
        "uncertain receipt",
        from,
      );
      assert.equal(receipt.outcome, "uncertain");
      assert.equal(receipt.failedWork, true);
      assert.deepEqual(a.frames.slice(from).filter(frame => frame.t === "prompt-error"), [], "no inherited prompt-error");

      // The payload was not tombstoned: a resumed context still lists the row.
      a.ws.terminate();
      a = undefined;
      await waitFor(() => tabContextsOf(server).get(token)?.owner === undefined, "the sender to disconnect", 5_000);
      c = await connectClient(server.origin, server.cookie);
      const resumeFrom = c.frames.length;
      await resumeWith(c, server, token);
      await c.waitFor(frame => frame.t === "overview", "resumed roots", resumeFrom);
      const presentFrom = c.frames.length;
      c.send({ command: "overview/activate", projectId: server.project.projectId, chatId: root.chatId });
      const tail = await c.waitFor(frame => frame.t === "failed-work" && frame.chatId === root.chatId, "resumed failed tail", presentFrom);
      assert.equal((tail.rows as Array<Record<string, unknown>>)[0]!.outcome, "uncertain");
      assert.equal((tail.rows as Array<Record<string, unknown>>)[0]!.text, "vanish now");
    } finally {
      a?.ws.terminate();
      c?.ws.terminate();
      await server.dispose();
    }
  });

  it("an acceptance refusal reaches only the acting socket and queues nothing", async function () {
    this.timeout(120_000);
    const server = await failedServer({ tmpPrefix: "acp-failed-work-" });
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      b = await connectClient(server.origin, server.cookie);
      await launcherTab(b, server);
      const root = await launch(a, server, "one");
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(root.chatId);
      const presentFrom = b.frames.length;
      activate(b, server, root.chatId);
      await b.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === root.chatId, "B presentation", presentFrom);
      await a.sync();
      await b.sync();

      const actionId = "x".repeat(130);
      const fromA = a.frames.length;
      const fromB = b.frames.length;
      send(a, server, root.chatId, "never queued", actionId);

      const refused = await a.waitFor(frame => frame.t === "submission-refused", "submission refused", fromA);
      assert.equal(refused.chatId, root.chatId);
      assert.equal(refused.actionId, actionId);
      assert.equal(refused.reason, "chat/send without a bounded action id");
      await a.sync();
      assert.deepEqual(
        a.frames.slice(fromA).filter(frame => frame.t === "submission-refused"),
        [refused],
        "exactly one refusal reaches the sender",
      );
      assert.deepEqual(b.frames.slice(fromB).filter(frame => frame.t === "submission-refused"), [], "no refusal reaches the other tab");
      for (const client of [a, b]) {
        assert.deepEqual(
          client.frames.slice(client === a ? fromA : fromB).filter(frame => frame.t === "queued-prompts" && frame.live === true),
          [],
          "a refusal queues nothing",
        );
        assert.deepEqual(
          client.frames.slice(client === a ? fromA : fromB).filter(frame => frame.t === "failed-work"),
          [],
          "a refusal creates no failed work",
        );
      }
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("a submitter that disconnects before settlement leaves the row for the other tab and the resumed tab", async function () {
    this.timeout(120_000);
    const server = await failedServer({ tmpPrefix: "acp-failed-work-" });
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    let c: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const token = await bindFresh(a, server);
      b = await connectClient(server.origin, server.cookie);
      await launcherTab(b, server);
      const root = await launch(a, server, "one");
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(root.chatId);
      const presentFrom = b.frames.length;
      activate(b, server, root.chatId);
      await b.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === root.chatId, "B presentation", presentFrom);
      await b.waitFor(frame => frame.t === "queued-prompts" && frame.chatId === root.chatId, "B tail queue", presentFrom);

      let fromB = 0;
      const result = await queueFailedRow(server, a, root.chatId, {
        hold: "hold a",
        refuse: "refuse b",
        actionId: "queued-refuse-disconnect",
        presentedIn: b,
        beforeRefuse: () => { fromB = b!.frames.length; },
        beforeRelease: async () => {
          await b!.waitFor(frame => frame.t === "queued-prompts" && frame.live === true && frame.count === 1, "B sees the queue", fromB);
          // The submitter's socket closes BEFORE the queued delivery settles.
          a!.ws.terminate();
          a = undefined;
          await waitFor(() => tabContextsOf(server).get(token)?.owner === undefined, "the sender to disconnect", 5_000);
        },
      });
      const failedB = result.failed;
      assert.equal((failedB.rows as Array<Record<string, unknown>>)[0]!.text, "refuse b");

      // A new socket resuming the submitter's tab context receives the row in its tail.
      c = await connectClient(server.origin, server.cookie);
      const resumeFrom = c.frames.length;
      await resumeWith(c, server, token);
      await c.waitFor(frame => frame.t === "overview", "resumed roots", resumeFrom);
      const presentResumed = c.frames.length;
      c.send({ command: "overview/activate", projectId: server.project.projectId, chatId: root.chatId });
      const tail = await c.waitFor(
        frame => frame.t === "failed-work" && frame.chatId === root.chatId && hasRow(frame),
        "resumed failed tail",
        presentResumed,
      );
      assert.equal((tail.rows as Array<Record<string, unknown>>)[0]!.text, "refuse b");
      assert.equal("live" in tail, false, "a snapshot tail never announces");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      c?.ws.terminate();
      await server.dispose();
    }
  });
});

type TailFrame = Frame & { t: string };

describe("51-04 snapshot tail carries queue and failed facts (QUEUE-04, D-14)", () => {
  it("rehydrates one queued item and one failed row in a pinned order without replaying a prompt", async function () {
    this.timeout(120_000);
    const server = await failedServer({ tmpPrefix: "acp-failed-work-" });
    let a: WsClient | undefined;
    let c: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const token = await bindFresh(a, server);
      const root = await launch(a, server, "one");
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(root.chatId);

      // First turn holds; the queued delivery fails once released.
      const firstFailed = await queueFailedRow(server, a, root.chatId, {
        hold: "hold one",
        refuse: "refuse two",
        actionId: "tail-refuse-1",
      });
      assert.equal(rowsOf(firstFailed.failed)[0]!.text, "refuse two");

      // A new idle turn starts; a second submission waits behind it.
      await rm(server.releasePath, { force: true });
      send(a, server, root.chatId, "hold three");
      await server.waitForMarker(lines => lines.includes("prompt-start:hold three"), "second gated prompt");
      send(a, server, root.chatId, "refuse four", "tail-refuse-2");
      await a.waitFor(
        frame => frame.t === "queued-prompts" && frame.chatId === root.chatId && frame.live === true && frame.count === 1,
        "queue holds one item",
      );

      a.ws.terminate();
      a = undefined;
      await waitFor(() => tabContextsOf(server).get(token)?.owner === undefined, "the sender to disconnect", 5_000);
      const starts = await promptStarts(server);

      // Resume in place so the whole tail — including tab/restore — is observable.
      c = await connectClient(server.origin, server.cookie);
      const from = c.frames.length;
      c.send({ command: "webview/ready", projectId: server.project.projectId, resumeToken: token, mountedChatId: root.chatId });
      await waitForTabResume(c, from, { label: "resumed token" });
      const queueFrame = await c.waitFor(frame => frame.t === "queued-prompts" && frame.chatId === root.chatId, "queue tail", from);
      const failedFrame = await c.waitFor(frame => frame.t === "failed-work" && frame.chatId === root.chatId, "failed tail", from);
      const restore = await c.waitFor(frame => frame.t === "tab/restore", "tab/restore", from);
      await c.sync();

      assert.equal(queueFrame.count, 1);
      assert.equal("live" in queueFrame, false, "a snapshot tail never marks the queue live");
      assert.equal("live" in failedFrame, false, "a snapshot tail never marks failed work live");
      assert.equal("inserted" in failedFrame, false, "a snapshot tail never announces an insertion");
      const rows = failedFrame.rows as Array<Record<string, unknown>>;
      assert.equal(rows.length, 1);
      assert.equal(rows[0]!.text, "refuse two");

      const tail = c.frames.slice(from).filter(frame => ["queued-prompts", "failed-work", "turn-health", "tab/restore"].includes(String(frame.t))).map(frame => String(frame.t));
      assert.deepEqual(tail, ["queued-prompts", "failed-work", "turn-health", "tab/restore"], "queue then failed work then health then the tab restore");
      assert.equal(restore.draft, undefined, "an untouched draft is not rewritten");

      assert.equal(await promptStarts(server), starts, "a resume replays no accepted work");
    } finally {
      a?.ws.terminate();
      c?.ws.terminate();
      await server.dispose();
    }
  });

  it("keeps a newer typed draft after the failure: tab/restore stays last and nothing writes it", async function () {
    this.timeout(120_000);
    const server = await failedServer({ tmpPrefix: "acp-failed-work-" });
    let a: WsClient | undefined;
    let c: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const token = await bindFresh(a, server);
      const root = await launch(a, server, "one");
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(root.chatId);

      const draftResult = await queueFailedRow(server, a, root.chatId, {
        hold: "hold one",
        refuse: "refuse two",
        actionId: "draft-refuse-1",
      });
      const failedFrame = draftResult.failed;
      assert.equal((failedFrame.rows as Array<Record<string, unknown>>)[0]!.text, "refuse two");

      // The user types again after the failure; that draft must win.
      a.send({ command: "chat/draft", projectId: server.project.projectId, chatId: root.chatId, text: "newer draft" });
      await a.sync();
      a.ws.terminate();
      a = undefined;
      await waitFor(() => tabContextsOf(server).get(token)?.owner === undefined, "the sender to disconnect", 5_000);

      c = await connectClient(server.origin, server.cookie);
      const from = c.frames.length;
      c.send({ command: "webview/ready", projectId: server.project.projectId, resumeToken: token, mountedChatId: root.chatId });
      await waitForTabResume(c, from, { label: "resumed token" });
      const failedTail = await c.waitFor(frame => frame.t === "failed-work" && frame.chatId === root.chatId, "failed tail", from);
      assert.equal((failedTail.rows as Array<Record<string, unknown>>)[0]!.text, "refuse two", "the row carries the failed text itself");
      const restore = await c.waitFor(frame => frame.t === "tab/restore", "tab/restore", from);
      assert.equal(restore.draft, "newer draft", "the newer typed draft survives");
      await c.sync();

      const frames = c.frames.slice(from);
      const tail = frames.filter(frame => ["queued-prompts", "failed-work", "turn-health", "tab/restore"].includes(String(frame.t))).map(frame => String(frame.t));
      assert.deepEqual(tail, ["queued-prompts", "failed-work", "turn-health", "tab/restore"], "tab/restore stays last");
      const after = frames.slice(frames.indexOf(restore) + 1);
      for (const frame of after) {
        assert.equal("draft" in frame, false, `frame ${String(frame.t)} wrote a draft after the restore`);
      }
    } finally {
      a?.ws.terminate();
      c?.ws.terminate();
      await server.dispose();
    }
  });

  it("scopes failed rows to the presented chat and to the bound project", async function () {
    this.timeout(120_000);
    const server = await failedServer({ tmpPrefix: "acp-failed-work-" });
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    let d: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      await bindFresh(a, server);
      const c1 = await launch(a, server, "one");
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(c1.chatId);

      b = await connectClient(server.origin, server.cookie);
      await bindFresh(b, server);
      // A second live root of the same project, created host-side.
      const runtime = server.runtime.server.projects.get(server.project.projectId)!;
      runtime.consent.grant("two", server.agentDefinitionFor("two"));
      const started = await runtime.application()!.service.startConversation(
        { name: "two", agentDefinition: server.agentDefinitionFor("two") },
        { cwdDir: runtime.canonicalDir },
      );
      assert.equal(started.status, "started");
      const c2 = { chatId: (started as { chatId: string }).chatId };
      const c2From = b.frames.length;
      activate(b, server, c2.chatId);
      await b.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === c2.chatId, "B presents c2", c2From);

      const otherProject = await server.selectProject();
      d = await connectClient(server.origin, server.cookie);
      const otherFrom = d.frames.length;
      d.send({ command: "webview/ready", projectId: otherProject.projectId });
      await waitForTabResume(d, otherFrom, { label: "other project token" });

      const fromB = b.frames.length;
      await queueFailedRow(server, a, c1.chatId, {
        hold: "hold one",
        refuse: "refuse two",
        actionId: "scope-refuse-1",
      });
      await b.sync();
      await d.sync();

      assert.deepEqual(
        b.frames.slice(fromB).filter(frame => frame.t === "failed-work" && frame.chatId === c1.chatId),
        [],
        "a connection presenting another chat receives none of c1's rows",
      );
      assert.deepEqual(
        d.frames.slice(otherFrom).filter(frame => frame.t === "failed-work"),
        [],
        "a connection bound to another project receives none of this project's rows",
      );
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      d?.ws.terminate();
      await server.dispose();
    }
  });
});
