// 49-07 (D-01/D-02/D-05/D-18): the resume handshake over real sockets.
import assert from "node:assert/strict";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import type { TabResumeReply } from "./support/standaloneApi.js";
import WebSocket from "ws";
import { observationWindow } from "./support/ticks.js";
import { waitFor } from "./support/waitFor.js";
import { launchViaConsent, waitForTabResume } from "./support/standaloneApi.js";
import type { Overview } from "./support/resumeHarness.js";
import {
  agentStarted,
  asInteractions,
  isOverview,
  launch,
  promptOnce,
  resumeServer,
  waitForTabRelease,
} from "./support/resumeHarness.js";

describe("server tab resume (49-07, D-01/D-02)", function () {
  this.timeout(120_000);
  it("frees the tab's place on tab/release, and shows the chat to open first after the return", async function () {
    const server = await resumeServer();
    const clients: WsClient[] = [];
    const ready = async (extra: Record<string, unknown>): Promise<{ client: WsClient; reply: TabResumeReply; from: number }> => {
      const client = await connectClient(server.origin, server.cookie);
      clients.push(client);
      const from = client.frames.length;
      client.send({ command: "webview/ready", projectId: server.projectId, ...extra });
      return { client, from, reply: await waitForTabResume(client, from, { label: "tab/resume" }) };
    };
    try {
      const first = await ready({});
      const { token } = first.reply;
      const one = await launch(first.client, server);
      const two = await launchViaConsent(first.client, server.projectId, "delayed", { fromPresentedChat: true });
      await server.waitForChatReady(two.chatId);
      first.client.send({ command: "chat/draft", projectId: server.projectId, chatId: two.chatId, text: "written last" });
      const closed = new Promise<number>(resolve => first.client.ws.once("close", resolve));
      first.client.send({ command: "tab/release", projectId: server.projectId });
      assert.equal(await closed, 1000);

      // At once: no beacon was sent and no time passed.
      const back = await ready({ resumeToken: token, openChatId: one.chatId });
      assert.equal(back.reply.status, "resumed");
      const show = await back.client.waitFor(frame => frame.t === "view", "the first view", back.from);
      assert.equal(show.chatId, one.chatId, "the other chat, shown last, does not flash up");
      back.client.send({ command: "overview/activate", projectId: server.projectId, chatId: two.chatId });
      const other = await back.client.waitFor(frame => frame.t === "view" && frame.chatId === two.chatId, "the other chat", back.from);
      assert.equal(other.draft, "written last", "what was sent before the release counts");

      const closedAgain = new Promise(resolve => back.client.ws.once("close", resolve));
      back.client.send({ command: "tab/release", projectId: server.projectId });
      await closedAgain;
      const gone = await ready({ resumeToken: token, openChatId: "chat-zzzzzzzz-9" });
      assert.equal(gone.reply.status, "resumed");
      const recorded = await gone.client.waitFor(frame => frame.t === "view", "the recorded view", gone.from);
      assert.equal(recorded.chatId, two.chatId);
      await gone.client.waitFor(frame => JSON.stringify(frame).includes("no longer open"), "the notice", gone.from);
      assert.equal(await agentStarted(server), 2);
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("restores draft, viewport, form values and unread across a refresh on the same token", async function () {
    const server = await resumeServer();
    let clientA: WsClient | undefined;
    let clientB: WsClient | undefined;
    try {
      clientA = await connectClient(server.origin, server.cookie);

      // A token-less first bind is fresh and carries no reason.
      const readyFrom = clientA.frames.length;
      clientA.send({ command: "webview/ready", projectId: server.projectId });
      const fresh = await waitForTabResume(clientA, readyFrom, { label: "fresh tab/resume" });
      assert.equal(fresh.status, "fresh");
      assert.match(fresh.token, /^[A-Za-z0-9_-]{22}$/, "a 22-character base64url token");
      assert.equal("reason" in fresh, false, "a token-less bind reports no reason");
      const token = fresh.token;

      const root = await launch(clientA, server);

      // One prompt appends and then blocks on a root form request.
      const promptFrom = clientA.frames.length;
      clientA.send({ command: "chat/send", projectId: server.projectId, chatId: root.chatId, text: "elicitation:form" });
      const pending = await clientA.waitFor(
        frame => frame.t === "interactions" && asInteractions(frame).interactions.some(card => card.kind === "elicitation" && card.mode === "form"),
        "pending form card",
        promptFrom,
        20_000,
      );
      const card = asInteractions(pending).interactions.find(entry => entry.kind === "elicitation" && entry.mode === "form")!;
      clientA.send({ command: "chat/partial-form", projectId: server.projectId, chatId: root.chatId, interactionId: card.interactionId, values: { note: "sentinel-form-49" } });
      clientA.send({ command: "chat/draft", projectId: server.projectId, chatId: root.chatId, text: "sentinel-draft-49" });
      const append = await clientA.waitFor(
        frame => frame.t === "op" && frame.chatId === root.chatId && (frame.op as { kind?: string }).kind === "append",
        "an append",
        promptFrom,
      );
      const anchorItemId = String((append.op as { item: { id: string } }).item.id);
      clientA.send({ command: "chat/anchor", projectId: server.projectId, chatId: root.chatId, anchorItemId, pinned: false });
      await clientA.sync();

      const spawnsBefore = await agentStarted(server);
      assert.equal(spawnsBefore, 1, "one agent process for the launched chat");

      // A refresh: the old socket closes, the token survives in sessionStorage.
      clientA.ws.terminate();
      clientA = undefined;
      await waitForTabRelease(server, token);

      clientB = await connectClient(server.origin, server.cookie);
      const resumeFrom = clientB.frames.length;
      clientB.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      const resumed = await waitForTabResume(clientB, resumeFrom, { label: "resumed tab/resume" });
      assert.equal(resumed.status, "resumed");
      assert.equal(resumed.token, token, "the same tab context is reused");
      assert.equal("reason" in resumed, false, "a resumed context needs no reason");

      const show = await clientB.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === root.chatId,
        "resumed show-chat",
        resumeFrom,
      );
      assert.equal(show.draft, "sentinel-draft-49", "the retained draft restores");
      assert.equal(show.anchorItemId, anchorItemId, "the saved viewport anchor restores");

      const interactions = asInteractions(await clientB.waitFor(
        frame => frame.t === "interactions" && asInteractions(frame).chatId === root.chatId,
        "resumed interactions",
        resumeFrom,
      ));
      assert.deepEqual(
        interactions.partialForms?.[card.interactionId],
        { note: "sentinel-form-49" },
        "still-pending partial values travel with the context",
      );

      const overview = await clientB.waitFor(
        frame => isOverview(frame) && frame.snapshot.cards.some(entry => entry.chatId === root.chatId),
        "resumed roots snapshot",
        resumeFrom,
      ) as Frame & Overview;
      assert.equal(
        overview.snapshot.cards.find(entry => entry.chatId === root.chatId)?.unread,
        true,
        "an unread root stays unread across the refresh",
      );

      assert.equal(await agentStarted(server), spawnsBefore, "the refresh spawned no second agent");

      // The still-pending request is answerable from the resumed connection.
      clientB.send({
        command: "chat/elicitation-answer",
        projectId: server.projectId,
        chatId: root.chatId,
        interactionId: card.interactionId,
        requestId: card.requestId,
        generation: interactions.generation,
        action: "accept",
        content: { note: "answered after resume" },
      });
      await server.waitForMarker(
        lines => lines.some(line => line.startsWith("elicitation-answer:") && line.includes("answered after resume")),
        "the resumed connection answered the pending form",
      );
    } finally {
      clientA?.ws.terminate();
      clientB?.ws.terminate();
      await server.dispose();
    }
  });

  it("mints a distinct fresh context for duplicate, unknown and foreign tokens and refuses a malformed one", async function () {
    const server = await resumeServer();
    const clients: WsClient[] = [];
    try {
      const source = await connectClient(server.origin, server.cookie);
      clients.push(source);
      const sourceFrom = source.frames.length;
      source.send({ command: "webview/ready", projectId: server.projectId });
      const sourceReply = await waitForTabResume(source, sourceFrom, { label: "source token" });
      const sourceToken = sourceReply.token;
      assert.notEqual(sourceToken, source.tabId, "the context token is never the connection tabId");

      const root = await launch(source, server);
      source.send({ command: "chat/draft", projectId: server.projectId, chatId: root.chatId, text: "source-draft-49" });
      await source.sync();

      // A live source with no beacon is a native Duplicate: fresh + a NEW token.
      const duplicate = await connectClient(server.origin, server.cookie);
      clients.push(duplicate);
      const sourceWatch = source.frames.length;
      const duplicateFrom = duplicate.frames.length;
      duplicate.send({ command: "webview/ready", projectId: server.projectId, resumeToken: sourceToken });
      const duplicateReply = await waitForTabResume(duplicate, duplicateFrom, { label: "duplicate reply" });
      assert.equal(duplicateReply.status, "fresh");
      assert.equal(duplicateReply.reason, "duplicate");
      assert.notEqual(duplicateReply.token, sourceToken, "a duplicate never receives the source token");
      assert.doesNotMatch(duplicateReply.token, new RegExp(`^${source.tabId}$`));
      const duplicateShow = await duplicate.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === root.chatId,
        "duplicate presentation",
        duplicateFrom,
      );
      assert.equal("draft" in duplicateShow, false, "the source's draft never crosses to the duplicate");

      await source.sync();
      assert.equal(
        source.frames.slice(sourceWatch).some(frame => frame.t === "tab/resume"),
        false,
        "B's handshake produces no tab/resume frame on A",
      );
      assert.equal(JSON.stringify(source.frames).includes(sourceToken), true, "A only ever saw its own token");
      assert.equal(
        JSON.stringify(duplicate.frames).includes("source-draft-49"),
        false,
        "no source draft text reaches the duplicate",
      );

      // A token minted in this project presented for another project discloses
      // nothing: that project's store has no such context.
      const foreign = await connectClient(server.origin, server.cookie);
      clients.push(foreign);
      const foreignFrom = foreign.frames.length;
      foreign.send({ command: "webview/ready", projectId: server.otherProjectId, resumeToken: sourceToken });
      const foreignReply = await waitForTabResume(foreign, foreignFrom, { label: "foreign-project reply" });
      assert.equal(foreignReply.status, "fresh");
      assert.equal(foreignReply.reason, "unknown");
      assert.notEqual(foreignReply.token, sourceToken);
      await foreign.sync();
      assert.equal(
        JSON.stringify(foreign.frames).includes("source-draft-49"),
        false,
        "a foreign-project claim discloses no state",
      );

      // A well-formed token this server never minted is unknown, never evicted.
      const never = await connectClient(server.origin, server.cookie);
      clients.push(never);
      const neverFrom = never.frames.length;
      never.send({ command: "webview/ready", projectId: server.projectId, resumeToken: "A".repeat(22) });
      const neverReply = await waitForTabResume(never, neverFrom, { label: "unknown-token reply" });
      assert.equal(neverReply.status, "fresh");
      assert.equal(neverReply.reason, "unknown");

      // A malformed token is refused by authority: no handshake, no bind.
      const malformed = await connectClient(server.origin, server.cookie);
      clients.push(malformed);
      const malformedFrom = malformed.frames.length;
      malformed.send({ command: "webview/ready", projectId: server.projectId, resumeToken: "a".repeat(21) });
      malformed.send({ command: "webview/ready", projectId: server.projectId, resumeToken: `${"a".repeat(11)}/${"b".repeat(10)}` });
      await malformed.sync();
      const malformedFrames = malformed.frames.slice(malformedFrom);
      assert.deepEqual(malformedFrames.filter(frame => frame.t === "tab/resume"), [], "a malformed token resumes nothing");
      assert.deepEqual(malformedFrames.filter(frame => frame.t === "view"), [], "a malformed token presents nothing");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("detaches the old context when a state-free connection follows another project", async function () {
    const server = await resumeServer();
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie);
      const firstFrom = client.frames.length;
      client.send({ command: "webview/ready", projectId: server.projectId });
      const first = await waitForTabResume(client, firstFrom, { label: "first project token" });

      const switchFrom = client.frames.length;
      client.send({ command: "webview/ready", projectId: server.otherProjectId });
      const second = await waitForTabResume(client, switchFrom, { label: "second project token" });
      assert.notEqual(second.token, first.token, "each project owns its own contexts");

      const backFrom = client.frames.length;
      client.send({ command: "webview/ready", projectId: server.projectId, resumeToken: first.token });
      const back = await waitForTabResume(client, backFrom, { label: "back to the first project" });
      assert.equal(back.status, "resumed", "the detached first context is still resumable");
      assert.equal(back.token, first.token);
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("replays an accepted action id from the same context and never from a duplicate", async function () {
    const server = await resumeServer();
    const clients: WsClient[] = [];
    try {
      const source = await connectClient(server.origin, server.cookie);
      clients.push(source);
      const readyFrom = source.frames.length;
      source.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await waitForTabResume(source, readyFrom, { label: "source token" })).token;
      const root = await launch(source, server);

      const runtime = server.runtime.server.projects.get(server.projectId)!;
      const acceptance = () => runtime.application()!.service.acceptance();

      const actionId = "resume-action-49";
      const promptsBefore = (await server.markerLines()).filter(line => line.startsWith("prompt-start:")).length;
      await promptOnce(source, server, root.chatId, "replay-resume-49", actionId);
      assert.equal(
        (await server.markerLines()).filter(line => line.startsWith("prompt-start:")).length,
        promptsBefore + 1,
        "the first send prompts once",
      );
      assert.equal(acceptance().byOwner(token).map(record => record.actionId).includes(actionId), true, "the record is owned by the context token");
      assert.equal(acceptance().byOwner(source.tabId).length, 0, "the connection tabId owns no acceptance");

      source.ws.terminate();
      await waitForTabRelease(server, token);

      const resumed = await connectClient(server.origin, server.cookie);
      clients.push(resumed);
      const resumedFrom = resumed.frames.length;
      resumed.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      const reply = await waitForTabResume(resumed, resumedFrom, { label: "resumed token" });
      assert.equal(reply.status, "resumed");
      await resumed.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === root.chatId, "resumed chat", resumedFrom);

      const replayFrom = resumed.frames.length;
      resumed.send({ command: "chat/send", projectId: server.projectId, chatId: root.chatId, text: "replay-resume-49", actionId });
      await resumed.waitFor(frame => frame.t === "receipt" && frame.actionId === actionId, "the replayed receipt", replayFrom);
      assert.equal(
        (await server.markerLines()).filter(line => line.startsWith("prompt-start:")).length,
        promptsBefore + 1,
        "the same action id replays the record instead of prompting again",
      );
      assert.deepEqual(
        resumed.frames.slice(replayFrom).filter(frame => frame.t === "prompt-error"),
        [],
        "a replay posts no error",
      );

      // A duplicate context owns a different token: the same action id is a
      // distinct submission, never a lookup into the source's record.
      const duplicate = await connectClient(server.origin, server.cookie);
      clients.push(duplicate);
      const duplicateFrom = duplicate.frames.length;
      duplicate.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      const duplicateReply = await waitForTabResume(duplicate, duplicateFrom, { label: "duplicate token" });
      assert.equal(duplicateReply.reason, "duplicate");
      assert.equal(acceptance().byOwner(duplicateReply.token).length, 0, "a duplicate inherits no acceptance record");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("keeps retained stopped work addressable across a refresh and only for its own context", async function () {
    const server = await resumeServer();
    const clients: WsClient[] = [];
    try {
      const source = await connectClient(server.origin, server.cookie);
      clients.push(source);
      const readyFrom = source.frames.length;
      source.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await waitForTabResume(source, readyFrom, { label: "source token" })).token;
      const root = await launch(source, server);

      await promptOnce(source, server, root.chatId, "stop-resume-49");
      source.send({ command: "chat/draft", projectId: server.projectId, chatId: root.chatId, text: "retained-stop-49" });
      await source.sync();

      const stopFrom = source.frames.length;
      source.send({ command: "chat/stop", projectId: server.projectId, chatId: root.chatId });
      await source.waitFor(frame => frame.t === "stop/decision" && frame.chatId === root.chatId, "stop decision", stopFrom);
      source.send({ command: "chat/close-stop", projectId: server.projectId, chatId: root.chatId });
      const stopped = await source.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === root.chatId, "stopped", stopFrom);
      const recordId = String(stopped.recordId);
      assert.ok(recordId.length > 0, "the stopping tab owns a retained record");
      assert.equal(server.runtime.server.projects.get(server.projectId)!.stoppedChats.stoppedWork(token).length, 1, "the record is keyed by the context token");

      source.ws.terminate();
      await waitForTabRelease(server, token);

      const resumed = await connectClient(server.origin, server.cookie);
      clients.push(resumed);
      const resumedFrom = resumed.frames.length;
      resumed.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      assert.equal((await waitForTabResume(resumed, resumedFrom, { label: "resumed token" })).status, "resumed");
      resumed.send({ command: "stop/recover", projectId: server.projectId, recordId });
      const recovered = await resumed.waitFor(frame => frame.t === "stop/recovered", "recovered after resume", resumedFrom);
      assert.equal(recovered.text, "retained-stop-49", "the retained draft is recoverable after the refresh");

      // A fresh duplicate token can never address the source's record.
      const duplicate = await connectClient(server.origin, server.cookie);
      clients.push(duplicate);
      const duplicateFrom = duplicate.frames.length;
      duplicate.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      const duplicateReply = await waitForTabResume(duplicate, duplicateFrom, { label: "duplicate token" });
      assert.equal(duplicateReply.reason, "duplicate");
      duplicate.send({ command: "stop/recover", projectId: server.projectId, recordId });
      await duplicate.sync();
      assert.deepEqual(
        duplicate.frames.slice(duplicateFrom).filter(frame => typeof frame.t === "string" && frame.t.startsWith("stop/")),
        [],
        "a duplicate lists and recovers nothing",
      );
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("releases an evicted context's acceptance payloads and retained stopped work", async function () {
    const server = await resumeServer();
    const clients: WsClient[] = [];
    try {
      const source = await connectClient(server.origin, server.cookie);
      clients.push(source);
      const readyFrom = source.frames.length;
      source.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await waitForTabResume(source, readyFrom, { label: "source token" })).token;
      const root = await launch(source, server);
      const runtime = server.runtime.server.projects.get(server.projectId)!;
      const acceptance = () => runtime.application()!.service.acceptance();

      await promptOnce(source, server, root.chatId, "evict-resume-49", "evict-action-49");
      source.send({ command: "chat/draft", projectId: server.projectId, chatId: root.chatId, text: "evict-retained-49" });
      await source.sync();
      const stopFrom = source.frames.length;
      source.send({ command: "chat/stop", projectId: server.projectId, chatId: root.chatId });
      await source.waitFor(frame => frame.t === "stop/decision" && frame.chatId === root.chatId, "stop decision", stopFrom);
      source.send({ command: "chat/close-stop", projectId: server.projectId, chatId: root.chatId });
      await source.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === root.chatId, "stopped", stopFrom);

      assert.ok(acceptance().pendingTextChars(token) > 0, "the context owns live acceptance text");
      assert.equal(runtime.stoppedChats.stoppedWork(token).length, 1, "the context owns its retained work");

      source.ws.terminate();
      await waitForTabRelease(server, token);
      for (let index = 0; index < 33; index += 1) {
        const filler = await connectClient(server.origin, server.cookie);
        clients.push(filler);
        const from = filler.frames.length;
        filler.send({ command: "webview/ready", projectId: server.projectId });
        const fillerReply = await waitForTabResume(filler, from, { label: "filler token" });
        filler.ws.terminate();
        await waitForTabRelease(server, fillerReply.token);
      }

      assert.equal(acceptance().pendingTextChars(token), 0, "eviction releases the acceptance payloads");
      assert.equal(acceptance().byOwner(token).length, 0, "no payload-retaining record survives");
      assert.deepEqual(runtime.stoppedChats.stoppedWork(token), [], "eviction discards the retained stopped work");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("beacon-marks a live context and fences the still-open old socket on resume", async function () {
    const server = await resumeServer();
    const clients: WsClient[] = [];
    try {
      const a = await connectClient(server.origin, server.cookie);
      clients.push(a);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await waitForTabResume(a, readyFrom, { label: "source token" })).token;
      const root = await launch(a, server);

      // The beacon records that this context's tab is going away.
      assert.equal(await server.beacon({ projectId: server.projectId, token }), 204, "the beacon is accepted");

      // The new socket arrives while A is still open: the beacon wins.
      const b = await connectClient(server.origin, server.cookie);
      clients.push(b);
      const bFrom = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      const reply = await waitForTabResume(b, bFrom, { label: "resumed reply" });
      assert.equal(reply.status, "resumed");
      assert.equal(reply.token, token, "the same tab context");

      const superseded = await a.waitFor(frame => frame.t === "tab/superseded", "superseded frame", readyFrom);
      assert.deepEqual(Object.keys(superseded), ["t"], "the frame carries no identity, draft or receipt");

      // From here on the old connection is fenced: no command, no frame.
      const aAfter = a.frames.length;
      a.send({ command: "chat/draft", projectId: server.projectId, chatId: root.chatId, text: "fenced-draft-49" });
      a.send({ command: "chat/send", projectId: server.projectId, chatId: root.chatId, text: "fenced-send-49" });
      const promptsBefore = (await server.markerLines()).filter(line => line.startsWith("prompt-start:")).length;

      const bBefore = b.frames.length;
      await promptOnce(b, server, root.chatId, "after-handover-49");
      await b.waitFor(
        frame => frame.t === "op" && frame.chatId === root.chatId && (frame.op as { kind?: string }).kind === "append",
        "the owner receives the agent ops",
        bBefore,
      );

      assert.equal(
        (await server.markerLines()).filter(line => line.startsWith("prompt-start:")).length,
        promptsBefore + 1,
        "only the owner's send reached the agent",
      );
      assert.deepEqual(a.frames.slice(aAfter), [], "the superseded connection receives no further frame of any kind");
      assert.equal(
        server.runtime.server.projects.get(server.projectId)!.tabContexts().get(token)!.viewContext.draft().kind,
        "absent",
        "the fenced draft never reached the shared context",
      );

      await b.sync();
      assert.equal(a.ws.readyState, WebSocket.OPEN, "the server never closes the superseded socket");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("refuses a superseded connection's draft without touching the new owner's draft", async function () {
    const server = await resumeServer();
    const clients: WsClient[] = [];
    try {
      const a = await connectClient(server.origin, server.cookie);
      clients.push(a);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await waitForTabResume(a, readyFrom, { label: "source token" })).token;
      const root = await launch(a, server);
      await promptOnce(a, server, root.chatId, "draft-handover-49");
      assert.equal(await server.beacon({ projectId: server.projectId, token }), 204);

      const b = await connectClient(server.origin, server.cookie);
      clients.push(b);
      const bFrom = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      await waitForTabResume(b, bFrom, { label: "resumed" });
      await a.waitFor(frame => frame.t === "tab/superseded", "superseded frame", readyFrom);

      const aAfter = a.frames.length;
      a.send({ command: "chat/draft", projectId: server.projectId, chatId: root.chatId, text: "fenced-draft-49" });
      b.send({ command: "chat/draft", projectId: server.projectId, chatId: root.chatId, text: "owner-draft-49" });
      // The superseded socket is fenced and answers nothing, so no barrier exists.
      await observationWindow(250, "the fenced draft is dropped before the owner's draft is read");

      assert.equal(
        server.runtime.server.projects.get(server.projectId)!.tabContexts().get(token)!.viewContext.draft().kind,
        "present",
        "the owner's draft is stored",
      );
      assert.equal(
        (server.runtime.server.projects.get(server.projectId)!.tabContexts().get(token)!.viewContext.draft() as { text: string }).text,
        "owner-draft-49",
        "the fenced draft never overwrote the owner's",
      );
      assert.deepEqual(a.frames.slice(aAfter), [], "the fenced connection receives nothing");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("supersedes exactly one displaced connection per beacon-backed resume when resumes flap", async function () {
    const server = await resumeServer();
    const clients: WsClient[] = [];
    try {
      const a = await connectClient(server.origin, server.cookie);
      clients.push(a);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await waitForTabResume(a, readyFrom, { label: "source token" })).token;
      const root = await launch(a, server);
      await promptOnce(a, server, root.chatId, "flap-handover-49");

      assert.equal(await server.beacon({ projectId: server.projectId, token }), 204);
      const b = await connectClient(server.origin, server.cookie);
      clients.push(b);
      const bFrom = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      assert.equal((await waitForTabResume(b, bFrom, { label: "b resumed" })).status, "resumed");
      await a.waitFor(frame => frame.t === "tab/superseded", "a superseded", readyFrom);

      assert.equal(await server.beacon({ projectId: server.projectId, token }), 204);
      const c = await connectClient(server.origin, server.cookie);
      clients.push(c);
      const cFrom = c.frames.length;
      c.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      assert.equal((await waitForTabResume(c, cFrom, { label: "c resumed" })).status, "resumed");
      await b.waitFor(frame => frame.t === "tab/superseded", "b superseded", bFrom);
      await c.sync();

      assert.equal(a.frames.filter(frame => frame.t === "tab/superseded").length, 1, "A is superseded exactly once");
      assert.equal(b.frames.filter(frame => frame.t === "tab/superseded").length, 1, "B is superseded exactly once");
      const store = server.runtime.server.projects.get(server.projectId)!.tabContexts();
      assert.equal(store.get(token)!.owner?.tabId, c.tabId, "C owns the context");
      assert.equal(c.frames.filter(frame => frame.t === "tab/superseded").length, 0);
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("keeps the new owner active when the superseded connection later closes", async function () {
    const server = await resumeServer();
    const clients: WsClient[] = [];
    try {
      const a = await connectClient(server.origin, server.cookie);
      clients.push(a);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await waitForTabResume(a, readyFrom, { label: "source token" })).token;
      const root = await launch(a, server);
      await promptOnce(a, server, root.chatId, "late-close-49");
      assert.equal(await server.beacon({ projectId: server.projectId, token }), 204);

      const b = await connectClient(server.origin, server.cookie);
      clients.push(b);
      const bFrom = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      await waitForTabResume(b, bFrom, { label: "resumed" });
      await a.waitFor(frame => frame.t === "tab/superseded", "superseded frame", readyFrom);

      // The displaced tab closes: it never owned the context any more.
      a.ws.terminate();
      clients.splice(clients.indexOf(a), 1);
      await observationWindow(300, "the closed superseded socket is processed by the server");

      const store = server.runtime.server.projects.get(server.projectId)!.tabContexts();
      assert.equal(store.get(token)!.owner?.tabId, b.tabId, "the new owner survives the old socket's close");

      b.send({ command: "chat/draft", projectId: server.projectId, chatId: root.chatId, text: "after-late-close-49" });
      await b.sync();
      assert.equal(store.get(token)!.viewContext.draft().kind, "present", "the new owner's command is still accepted");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("treats a live source without a beacon as a duplicate and never supersedes it", async function () {
    const server = await resumeServer();
    const clients: WsClient[] = [];
    try {
      const a = await connectClient(server.origin, server.cookie);
      clients.push(a);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await waitForTabResume(a, readyFrom, { label: "source token" })).token;
      const root = await launch(a, server);
      const aAfter = a.frames.length;

      const b = await connectClient(server.origin, server.cookie);
      clients.push(b);
      const bFrom = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      const reply = await waitForTabResume(b, bFrom, { label: "duplicate reply" });
      assert.equal(reply.status, "fresh");
      assert.equal(reply.reason, "duplicate");
      await a.sync();

      assert.deepEqual(
        a.frames.slice(aAfter).filter(frame => frame.t === "tab/superseded"),
        [],
        "a native Duplicate never supersedes the source",
      );
      const store = server.runtime.server.projects.get(server.projectId)!.tabContexts();
      assert.equal(store.get(token)!.owner?.tabId, a.tabId, "the source keeps its context");
      assert.notEqual(store.get(reply.token)?.owner?.tabId, undefined, "the duplicate owns its own context");
      void root;
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("keeps a superseded connection silent through a later membership change", async function () {
    const server = await resumeServer();
    const clients: WsClient[] = [];
    try {
      const a = await connectClient(server.origin, server.cookie);
      clients.push(a);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await waitForTabResume(a, readyFrom, { label: "source token" })).token;
      const root = await launch(a, server);
      await promptOnce(a, server, root.chatId, "membership-handover-49");
      assert.equal(await server.beacon({ projectId: server.projectId, token }), 204);

      const b = await connectClient(server.origin, server.cookie);
      clients.push(b);
      const bFrom = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      await waitForTabResume(b, bFrom, { label: "resumed" });
      await a.waitFor(frame => frame.t === "tab/superseded", "superseded frame", readyFrom);
      const aAfter = a.frames.length;

      // The owner stops the idle chat: only the owner may react to the
      // membership change.
      b.send({ command: "chat/stop", projectId: server.projectId, chatId: root.chatId });
      const application = server.runtime.server.projects.get(server.projectId)!.application()!;
      await waitFor(() => application.registry.get(root.chatId) === undefined, "the chat to retire", 10_000);
      await observationWindow(250, "the superseded connection stays silent after the owner stops the chat");

      assert.deepEqual(a.frames.slice(aAfter), [], "a superseded connection emits no stop/ended and keeps its last facts");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("a token-only reload handshake that resolves fresh restores the launcher, never the latest chat", async function () {
    const server = await resumeServer();
    let live: WsClient | undefined;
    let reload: WsClient | undefined;
    try {
      live = await connectClient(server.origin, server.cookie);
      const readyFrom = live.frames.length;
      live.send({ command: "webview/ready", projectId: server.projectId });
      await waitForTabResume(live, readyFrom, { label: "live token" });
      await launch(live, server);

      // A launcher/stopped tab or an evicted context reloads with its token
      // only: the decision is fresh and no chat hint exists (WR-12).
      reload = await connectClient(server.origin, server.cookie);
      const from = reload.frames.length;
      reload.send({
        command: "webview/ready",
        projectId: server.projectId,
        resumeToken: "A".repeat(22),
        reloadRestore: true,
      });
      const reply = await waitForTabResume(reload, from, { label: "fresh reload reply" });
      assert.equal(reply.status, "fresh");
      await reload.waitFor(frame => frame.t === "view" && frame.view === "welcome", "launcher after a fresh reload", from);
      await reload.sync();
      assert.deepEqual(
        reload.frames.slice(from).filter(frame => frame.t === "view" && frame.view === "show-chat"),
        [],
        "the project's latest live chat is not auto-presented",
      );
    } finally {
      live?.ws.terminate();
      reload?.ws.terminate();
      await server.dispose();
    }
  });

});

// 49-09 (D-07/D-08, A-1 shell-install-shell-gating): every resume delivers the
// complete root tail. The chat the client reports as mounted is installed in
