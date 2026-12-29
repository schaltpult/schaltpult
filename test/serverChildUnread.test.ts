// 56-12 (SUB-16, PAR-064): child unread and acknowledgement over the wire.
// Child unread is a per-connection read fact exactly like root unread: every
// child append is recorded for this connection whether or not the child is
// displayed; only an authorized, visible, displayed child ack clears that
// child's own unread at or below the acknowledged revision. Late, foreign,
// root-originated and hidden-tab acknowledgements are inert, and the root
// read path is untouched.
//
// Each test starts and disposes its own server in beforeEach/afterEach, so the
// process leak guard drains after every test; a failed setup disposes before
// rethrowing (AGENTS.md: never leak a child).
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import {
  latestOverviewCard,
  promptAndAwaitMarker,
  selectChildIn,
  selectRootIn,
  useChildSession,
  waitForOverviewCard,
  type ChildClient,
  type ChildFrame,
} from "./support/childServerHarness.js";
import { tabNoticesIn } from "./support/tabNotices.js";
import { waitFor } from "./support/waitFor.js";
import { waitForValue } from "./support/waitFor.js";

type Row = {
  childId: string;
  title: string;
  unread: boolean;
  hidden: boolean;
  idleGroup?: unknown;
};

type Card = {
  chatId: string;
  unread: boolean;
  children?: Row[];
  descendantSummary?: string;
};

function rowOf(card: Card | undefined, title: string): Row | undefined {
  return (card?.children ?? []).find(row => row.title === title && row.idleGroup === undefined);
}

async function selectChild(
  client: ChildClient,
  projectId: string,
  chatId: string,
  childId: string,
): Promise<ChildFrame> {
  return (await selectChildIn(client, projectId, chatId, childId, 20_000)).view;
}

async function selectRoot(client: ChildClient, projectId: string, chatId: string): Promise<ChildFrame> {
  return (await selectRootIn(client, projectId, chatId, 20_000)).snapshot;
}

function sendAck(
  client: ChildClient,
  projectId: string,
  chatId: string,
  revision: number,
  childId?: string,
  extra: Record<string, unknown> = {},
): void {
  client.send({ command: "roots/ack", projectId, chatId, revision, ...(childId !== undefined ? { childId } : {}), ...extra });
}

describe("phase 56 child unread and acknowledgement (real server, real agent)", () => {
  const session = useChildSession(120_000);

  const projectId = (): string => {
    assert.equal(typeof session.server.project.projectId, "string", "the fixture selected a project");
    return session.server.project.projectId;
  };

  async function promptRoot(text: string, marker: string): Promise<void> {
    assert.ok(session.client.ws.readyState === session.client.ws.OPEN && typeof session.server.project.projectId === "string", "the fixture connection and server are live");
    await promptAndAwaitMarker(
      session.server, session.client,
      (command, extra) => session.client.send({ command, projectId: projectId(), chatId: session.chatId, ...extra }),
      text, marker, false, 40_000,
    );
  }

  it("records unseen for two streaming children with no display and projects the rollup on both connections", async function () {
    this.timeout(90_000);
    const server = session.server;
    const client = session.client;
    const chatId = session.chatId;
    const activeProjectId = projectId();
    assert.ok(client.ws.readyState === client.ws.OPEN && typeof server.project.projectId === "string", "the fixture connection and server are live");
    const other = await session.connect();
    await server.bindFresh(other);

    await promptRoot("child:recovery", "child-recovery:ready");

    const first = await waitForOverviewCard<Card>(client,
      chatId,
      card => rowOf(card, "Researcher")?.unread === true && rowOf(card, "Reader")?.unread === true,
      "both children unread on this connection",
    );
    assert.equal(first.descendantSummary, "2 with new activity", "the parent rollup counts both children");

    const second = await waitForOverviewCard<Card>(other,
      chatId,
      card => rowOf(card, "Researcher")?.unread === true && rowOf(card, "Reader")?.unread === true,
      "both children unread on the second connection",
    );
    assert.equal(second.descendantSummary, "2 with new activity");

    // The second connection acknowledges its own Researcher: only its own
    // slot changes, and the first connection keeps both.
    const researcher = rowOf(second, "Researcher")!;
    await selectChild(other, activeProjectId, chatId, researcher.childId);
    sendAck(other, activeProjectId, chatId, 1, researcher.childId);
    const afterAck = await waitForOverviewCard<Card>(other,
      chatId,
      card => rowOf(card, "Researcher")?.unread === false,
      "the second connection's ack",
    );
    assert.equal(rowOf(afterAck, "Reader")?.unread, true, "the sibling stays unread");
    assert.equal(afterAck.descendantSummary, "1 with new activity");

    const untouched = latestOverviewCard<Card>(client, chatId);
    assert.equal(rowOf(untouched, "Researcher")?.unread, true, "the other connection was never acknowledged");
    assert.equal(rowOf(untouched, "Reader")?.unread, true);
    assert.equal(untouched?.descendantSummary, "2 with new activity");
  });

  it("a displayed child ack clears only that child, re-projects the rollup and posts no notice", async function () {
    this.timeout(90_000);
    const server = session.server;
    const client = session.client;
    const chatId = session.chatId;
    const activeProjectId = projectId();
    assert.ok(client.ws.readyState === client.ws.OPEN && typeof server.project.projectId === "string", "the fixture connection and server are live");

    await promptRoot("child:recovery", "child-recovery:ready");
    const card = await waitForOverviewCard<Card>(client,
      chatId,
      candidate => rowOf(candidate, "Researcher")?.unread === true,
      "the unread children",
    );
    const researcher = rowOf(card, "Researcher")!;
    assert.equal(rowOf(card, "Reader")?.unread, true);
    assert.equal(card.unread, true, "the root's own unseen append keeps it unread");

    await selectChild(client, activeProjectId, chatId, researcher.childId);
    const from = client.frames.length;
    sendAck(client, activeProjectId, chatId, 1, researcher.childId);

    const acked = await waitForOverviewCard<Card>(client,
      chatId,
      candidate => rowOf(candidate, "Researcher")?.unread === false,
      "the child ack",
      from,
    );
    assert.equal(rowOf(acked, "Reader")?.unread, true, "the sibling keeps its unread");
    assert.equal(acked.descendantSummary, "1 with new activity");
    assert.equal(acked.unread, true, "a child ack never clears the root");
    assert.deepEqual(tabNoticesIn(client.frames, from), [], "a correct ack never posts a tab notice");
  });

  it("an ack older than a newer append leaves the child unread until the newer revision is acknowledged", async function () {
    this.timeout(90_000);
    const server = session.server;
    const client = session.client;
    const chatId = session.chatId;
    const activeProjectId = projectId();
    assert.ok(client.ws.readyState === client.ws.OPEN && typeof server.project.projectId === "string", "the fixture connection and server are live");

    await promptRoot("child:recovery", "child-recovery:ready");
    const card = await waitForOverviewCard<Card>(client,
      chatId,
      candidate => rowOf(candidate, "Researcher")?.unread === true,
      "the unread child",
    );
    const researcher = rowOf(card, "Researcher")!;
    await selectChild(client, activeProjectId, chatId, researcher.childId);

    // Three newer chunks arrive while the child is displayed: revisions 2..4.
    // The root prompt is issued from the root view and held until the child is
    // displayed again, so the test owns the display window.
    await selectRoot(client, activeProjectId, chatId);
    assert.equal(typeof server.project.projectId, "string", "the fixture selected a project");
    client.send({ command: "chat/send", projectId: activeProjectId, chatId, text: "hold child:stream:3" });
    await server.waitForChildMarker(lines => lines.includes("prompt-hold"), "the held prompt");
    await selectChild(client, activeProjectId, chatId, researcher.childId);
    const streamFrom = client.frames.length;
    await writeFile(server.releasePath, "go");
    await server.waitForChildMarker(lines => lines.includes("child-stream:3"), "child-stream:3");
    await waitFor(
      () => client.frames.slice(streamFrom).some(frame => JSON.stringify(frame).includes("child chunk 3")),
      "the three streamed child chunks",
      10_000,
    );
    await client.sync();

    sendAck(client, activeProjectId, chatId, 1, researcher.childId);
    await client.sync();
    const stale = latestOverviewCard<Card>(client, chatId);
    assert.equal(rowOf(stale, "Researcher")?.unread, true, "a late ack never clears newer content");
    assert.equal(stale?.descendantSummary, "2 with new activity");

    sendAck(client, activeProjectId, chatId, 4, researcher.childId);
    const cleared = await waitForOverviewCard<Card>(client,
      chatId,
      candidate => rowOf(candidate, "Researcher")?.unread === false,
      "the newest revision",
    );
    assert.equal(rowOf(cleared, "Reader")?.unread, true);
    assert.equal(cleared.descendantSummary, "1 with new activity");
  });

  it("refuses beyond-live, foreign, root-view, unknown, extra-key and foreign-project acks without changing state", async function () {
    this.timeout(120_000);
    const server = session.server;
    const client = session.client;
    const chatId = session.chatId;
    const activeProjectId = projectId();
    assert.ok(client.ws.readyState === client.ws.OPEN && typeof server.project.projectId === "string", "the fixture connection and server are live");

    await promptRoot("child:recovery", "child-recovery:ready");
    const card = await waitForOverviewCard<Card>(client,
      chatId,
      candidate => rowOf(candidate, "Researcher")?.unread === true,
      "the unread child",
    );
    const researcher = rowOf(card, "Researcher")!;
    const baseline = client.frames.length;

    // Beyond the child's live revision.
    sendAck(client, activeProjectId, chatId, 99, researcher.childId);
    // An extra key is an unknown shape, never an ack.
    sendAck(client, activeProjectId, chatId, 1, researcher.childId, { destination: "elsewhere" });
    // An unannounced child id.
    sendAck(client, activeProjectId, chatId, 1, "child-that-was-never-announced");
    // A foreign project naming this chat.
    const foreign = await server.selectProject();
    assert.notEqual(foreign.projectId, activeProjectId);
    sendAck(client, foreign.projectId, chatId, 1, researcher.childId);
    // The root view cannot acknowledge a child.
    await selectRoot(client, activeProjectId, chatId);
    sendAck(client, activeProjectId, chatId, 1, researcher.childId);
    // Nor can a displayed sibling acknowledge a child it does not display.
    const reader = rowOf(card, "Reader")!;
    await selectChild(client, activeProjectId, chatId, reader.childId);
    sendAck(client, activeProjectId, chatId, 1, researcher.childId);
    await client.sync();

    const inert = latestOverviewCard<Card>(client, chatId, baseline);
    assert.equal(rowOf(inert, "Researcher")?.unread, true, "every refused ack is inert");
    assert.equal(rowOf(inert, "Reader")?.unread, true);
    assert.equal(inert?.descendantSummary, "2 with new activity");

    // The same child, correctly displayed, is acknowledged.
    await selectChild(client, activeProjectId, chatId, researcher.childId);
    sendAck(client, activeProjectId, chatId, 1, researcher.childId);
    const acked = await waitForOverviewCard<Card>(client,
      chatId,
      candidate => rowOf(candidate, "Researcher")?.unread === false,
      "the correct ack after refusals",
    );
    assert.equal(rowOf(acked, "Reader")?.unread, true);
  });

  it("keeps the root and child slots disjoint in both directions", async function () {
    this.timeout(90_000);
    const server = session.server;
    const client = session.client;
    const chatId = session.chatId;
    const activeProjectId = projectId();
    assert.ok(client.ws.readyState === client.ws.OPEN && typeof server.project.projectId === "string", "the fixture connection and server are live");

    await promptRoot("child:recovery", "child-recovery:ready");
    await waitForOverviewCard<Card>(client,
      chatId,
      candidate => rowOf(candidate, "Researcher")?.unread === true && candidate.unread === true,
      "the root and child unread slots",
    );

    // The root ack names the root's live revision; every child keeps its own.
    const rootSnapshot = await selectRoot(client, activeProjectId, chatId);
    const rootRev = typeof rootSnapshot.rev === "number" ? rootSnapshot.rev : 1;
    sendAck(client, activeProjectId, chatId, rootRev);
    const rootAcked = await waitForOverviewCard<Card>(client,
      chatId,
      candidate => candidate.unread === false,
      "the root ack",
    );
    assert.equal(rowOf(rootAcked, "Researcher")?.unread, true, "a root ack never clears a child");
    assert.equal(rootAcked.descendantSummary, "2 with new activity");

    // The child ack leaves the already-cleared root at zero and the sibling
    // unread.
    const researcher = rowOf(rootAcked, "Researcher")!;
    await selectChild(client, activeProjectId, chatId, researcher.childId);
    sendAck(client, activeProjectId, chatId, 1, researcher.childId);
    const childAcked = await waitForOverviewCard<Card>(client,
      chatId,
      candidate => rowOf(candidate, "Researcher")?.unread === false,
      "the child ack",
    );
    assert.equal(childAcked.unread, false, "a child ack never re-opens or changes the root");
    assert.equal(rowOf(childAcked, "Reader")?.unread, true);
    assert.equal(childAcked.descendantSummary, "1 with new activity");
  });

  it("carries this connection's first-unseen marker into the child presentation and clears it after the ack", async function () {
    this.timeout(90_000);
    const server = session.server;
    const client = session.client;
    const chatId = session.chatId;
    const activeProjectId = projectId();
    assert.ok(client.ws.readyState === client.ws.OPEN && typeof server.project.projectId === "string", "the fixture connection and server are live");

    await promptRoot("child:recovery", "child-recovery:ready");
    const card = await waitForOverviewCard<Card>(client,
      chatId,
      candidate => rowOf(candidate, "Researcher")?.unread === true,
      "the unread child",
    );
    const researcher = rowOf(card, "Researcher")!;

    const from = client.frames.length;
    await selectChild(client, activeProjectId, chatId, researcher.childId);
    const presented = client.frames.find(
      (frame, index) => index >= from && frame.t === "snapshot" && frame.childId === researcher.childId,
    )!;
    assert.equal(typeof presented.firstUnseenItemId, "string", "the child snapshot carries the first unseen item");

    sendAck(client, activeProjectId, chatId, 1, researcher.childId);
    await waitForOverviewCard<Card>(client, chatId, candidate => rowOf(candidate, "Researcher")?.unread === false, "the child ack");

    await selectRoot(client, activeProjectId, chatId);
    const reFrom = client.frames.length;
    await selectChild(client, activeProjectId, chatId, researcher.childId);
    const reposted = client.frames.find(
      (frame, index) => index >= reFrom && frame.t === "snapshot" && frame.childId === researcher.childId,
    )!;
    assert.equal(reposted.firstUnseenItemId, null, "an acknowledged child presents no marker");
  });
});
