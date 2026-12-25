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
import { createRootsPresentation } from "../src/server/rootsPresentation.js";
import type { ProjectRuntime } from "../src/server/projectTypes.js";
import type { ChildRowSummary } from "../src/agentOverview/contract.js";
import { startChildServer, type ChildClient, type ChildFrame, type ChildServer } from "./support/childServerHarness.js";
import { tabNoticesIn } from "./support/tabNotices.js";
import { delay } from "./support/ticks.js";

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


function latestCard(client: ChildClient, chatId: string, from = 0): Card | undefined {
  for (let index = client.frames.length - 1; index >= from; index -= 1) {
    const frame = client.frames[index]!;
    if (frame.t !== "overview") continue;
    const snapshot = frame.snapshot as { cards?: Card[] } | undefined;
    const card = snapshot?.cards?.find(entry => entry.chatId === chatId);
    if (card !== undefined) return card;
  }
  return undefined;
}

async function waitForCard(
  client: ChildClient,
  chatId: string,
  predicate: (card: Card) => boolean,
  label: string,
  from = 0,
  timeoutMs = 30_000,
): Promise<Card> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const card = latestCard(client, chatId, from);
    if (card !== undefined && predicate(card)) return card;
    await delay(25);
  }
  throw new Error(`timed out waiting for ${label} (card: ${JSON.stringify(latestCard(client, chatId, from))})`);
}

function rowOf(card: Card | undefined, title: string): Row | undefined {
  return (card?.children ?? []).find(row => row.title === title && row.idleGroup === undefined);
}

async function waitForRow(
  client: ChildClient,
  chatId: string,
  title: string,
  label: string,
  from = 0,
  timeoutMs = 30_000,
): Promise<Row> {
  const card = await waitForCard(client, chatId, candidate => rowOf(candidate, title) !== undefined, label, from, timeoutMs);
  return rowOf(card, title)!;
}

function framesOfType(client: ChildClient, type: string, from: number): ChildFrame[] {
  return client.frames.filter((frame, index) => index >= from && frame.t === type);
}

async function selectChild(
  client: ChildClient,
  projectId: string,
  chatId: string,
  childId: string,
): Promise<ChildFrame> {
  const from = client.frames.length;
  client.send({ command: "child/select", projectId, chatId, childId });
  const view = await client.waitFor(
    frame => frame.t === "view" && frame.view === "show-child" && frame.childId === childId,
    `show-child ${childId}`,
    from,
    20_000,
  );
  await client.waitFor(frame => frame.t === "snapshot" && frame.childId === childId, `child snapshot ${childId}`, from, 20_000);
  return view;
}

async function selectRoot(client: ChildClient, projectId: string, chatId: string): Promise<ChildFrame> {
  const from = client.frames.length;
  client.send({ command: "child/select", projectId, chatId });
  await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "root show-chat", from, 20_000);
  return client.waitFor(frame => frame.t === "snapshot" && frame.childId === undefined, "root snapshot", from, 20_000);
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
  let server: ChildServer | undefined;
  let client: ChildClient | undefined;
  let other: ChildClient | undefined;
  let chatId = "";

  const projectId = (): string => {
    assert.ok(server !== undefined);
    return server.project.projectId;
  };

  /** The projectId captured at launch — a later select must not silently
   * change which project this test's commands name. */
  let activeProjectId = "";

  async function promptRoot(text: string, marker: string): Promise<void> {
    assert.ok(server !== undefined && client !== undefined);
    const before = (await server.childMarkerLines()).length;
    client.send({ command: "chat/send", projectId: activeProjectId, chatId, text });
    await server.waitForChildMarker(
      lines => lines.length > before && lines.slice(before).includes(marker),
      marker,
      40_000,
    );
  }

  beforeEach(async function () {
    this.timeout(120_000);
    server = await startChildServer();
    try {
      client = await server.connect();
      const launched = await server.launch(client, "subagent");
      chatId = launched.chatId;
      activeProjectId = server.project.projectId;
      await client.waitFor(frame => frame.t === "turn" && frame.ready === true, "chat ready");
    } catch (error) {
      client?.ws.close();
      client = undefined;
      const started = server;
      server = undefined;
      await started.dispose();
      throw error;
    }
  });

  afterEach(async () => {
    const activeClient = client;
    const activeOther = other;
    const activeServer = server;
    client = undefined;
    other = undefined;
    server = undefined;
    activeClient?.ws.close();
    activeOther?.ws.close();
    await activeServer?.dispose();
  });

  it("records unseen for two streaming children with no display and projects the rollup on both connections", async function () {
    this.timeout(90_000);
    assert.ok(server !== undefined && client !== undefined);
    other = await server.connect();
    await server.bindFresh(other);

    await promptRoot("child:recovery", "child-recovery:ready");

    const first = await waitForCard(
      client,
      chatId,
      card => rowOf(card, "Researcher")?.unread === true && rowOf(card, "Reader")?.unread === true,
      "both children unread on this connection",
    );
    assert.equal(first.descendantSummary, "2 with new activity", "the parent rollup counts both children");

    const second = await waitForCard(
      other,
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
    const afterAck = await waitForCard(
      other,
      chatId,
      card => rowOf(card, "Researcher")?.unread === false,
      "the second connection's ack",
    );
    assert.equal(rowOf(afterAck, "Reader")?.unread, true, "the sibling stays unread");
    assert.equal(afterAck.descendantSummary, "1 with new activity");

    const untouched = latestCard(client, chatId);
    assert.equal(rowOf(untouched, "Researcher")?.unread, true, "the other connection was never acknowledged");
    assert.equal(rowOf(untouched, "Reader")?.unread, true);
    assert.equal(untouched?.descendantSummary, "2 with new activity");
  });

  it("a displayed child ack clears only that child, re-projects the rollup and posts no notice", async function () {
    this.timeout(90_000);
    assert.ok(client !== undefined);

    await promptRoot("child:recovery", "child-recovery:ready");
    const card = await waitForCard(
      client,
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

    const acked = await waitForCard(
      client,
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
    assert.ok(client !== undefined);

    await promptRoot("child:recovery", "child-recovery:ready");
    const card = await waitForCard(
      client,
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
    assert.ok(server !== undefined);
    client.send({ command: "chat/send", projectId: activeProjectId, chatId, text: "hold child:stream:3" });
    await server.waitForChildMarker(lines => lines.includes("prompt-hold"), "the held prompt");
    await selectChild(client, activeProjectId, chatId, researcher.childId);
    await writeFile(server.releasePath, "go");
    await server.waitForChildMarker(lines => lines.includes("child-stream:3"), "child-stream:3");
    await delay(300);

    sendAck(client, activeProjectId, chatId, 1, researcher.childId);
    await delay(300);
    const stale = latestCard(client, chatId);
    assert.equal(rowOf(stale, "Researcher")?.unread, true, "a late ack never clears newer content");
    assert.equal(stale?.descendantSummary, "2 with new activity");

    sendAck(client, activeProjectId, chatId, 4, researcher.childId);
    const cleared = await waitForCard(
      client,
      chatId,
      candidate => rowOf(candidate, "Researcher")?.unread === false,
      "the newest revision",
    );
    assert.equal(rowOf(cleared, "Reader")?.unread, true);
    assert.equal(cleared.descendantSummary, "1 with new activity");
  });

  it("refuses beyond-live, foreign, root-view, unknown, extra-key and foreign-project acks without changing state", async function () {
    this.timeout(120_000);
    assert.ok(server !== undefined && client !== undefined);

    await promptRoot("child:recovery", "child-recovery:ready");
    const card = await waitForCard(
      client,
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
    await delay(300);

    const inert = latestCard(client, chatId, baseline);
    assert.equal(rowOf(inert, "Researcher")?.unread, true, "every refused ack is inert");
    assert.equal(rowOf(inert, "Reader")?.unread, true);
    assert.equal(inert?.descendantSummary, "2 with new activity");

    // The same child, correctly displayed, is acknowledged.
    await selectChild(client, activeProjectId, chatId, researcher.childId);
    sendAck(client, activeProjectId, chatId, 1, researcher.childId);
    const acked = await waitForCard(
      client,
      chatId,
      candidate => rowOf(candidate, "Researcher")?.unread === false,
      "the correct ack after refusals",
    );
    assert.equal(rowOf(acked, "Reader")?.unread, true);
  });

  it("keeps the root and child slots disjoint in both directions", async function () {
    this.timeout(90_000);
    assert.ok(client !== undefined);

    await promptRoot("child:recovery", "child-recovery:ready");
    await waitForCard(
      client,
      chatId,
      candidate => rowOf(candidate, "Researcher")?.unread === true && candidate.unread === true,
      "the root and child unread slots",
    );

    // The root ack names the root's live revision; every child keeps its own.
    const rootSnapshot = await selectRoot(client, activeProjectId, chatId);
    const rootRev = typeof rootSnapshot.rev === "number" ? rootSnapshot.rev : 1;
    sendAck(client, activeProjectId, chatId, rootRev);
    const rootAcked = await waitForCard(
      client,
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
    const childAcked = await waitForCard(
      client,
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
    assert.ok(client !== undefined);

    await promptRoot("child:recovery", "child-recovery:ready");
    const card = await waitForCard(
      client,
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
    await waitForCard(client, chatId, candidate => rowOf(candidate, "Researcher")?.unread === false, "the child ack");

    await selectRoot(client, activeProjectId, chatId);
    const reFrom = client.frames.length;
    await selectChild(client, activeProjectId, chatId, researcher.childId);
    const reposted = client.frames.find(
      (frame, index) => index >= reFrom && frame.t === "snapshot" && frame.childId === researcher.childId,
    )!;
    assert.equal(reposted.firstUnseenItemId, null, "an acknowledged child presents no marker");
  });
});

type FakeRoot = { chatId: string };

/** A structural runtime double for the read-model prune: the roots
 * presentation reads only facts.all and registry.get. */
function fakeRuntime(root: FakeRoot) {
  const facts = [{
    chatId: root.chatId,
    agentName: "demo-agent",
    cwd: "/work",
    ordinal: 1,
    pendingInteractions: [],
    state: { lifecycle: { phase: "ready" }, turn: { phase: "idle" }, creatingSession: false, turnIdentity: { status: "absent" } },
  }];
  const entries = new Map([[root.chatId, {
    chatId: root.chatId,
    agentName: "demo-agent",
    cwd: "/work",
    chat: {
      state: () => ({ background: [], lifecycle: { phase: "ready" }, turn: { phase: "idle" }, creatingSession: false }),
      queuedProjection: () => ({ count: 0, items: [] }),
      pendingInteractions: () => [],
      connectionIdentity: () => undefined,
      sessionTitle: () => undefined,
    },
  }]]);
  return {
    application: () => ({ facts: { all: () => facts }, registry: { get: (chatId: string) => entries.get(chatId) } }),
    titles: () => ({ titleOf: () => undefined }),
  } as unknown as Pick<ProjectRuntime, "application" | "titles">;
}

function childRow(childId: string, unread: boolean): ChildRowSummary {
  return {
    childId,
    title: childId,
    workStateTag: "running",
    errorTag: false,
    unread,
    needsInput: false,
    cancelPermitted: false,
    depth: 1,
    ancestorTitles: [],
    ancestorIds: [],
    hidden: false,
  };
}

describe("phase 56 child read model pruning (pure)", () => {
  it("prunes retired child keys with the live child set and never the root read states", () => {
    const presentation = createRootsPresentation({
      runtime: fakeRuntime({ chatId: "one" }),
      childRows: (_chatId, unreadOf) => [childRow("a", unreadOf("a"))],
    });

    presentation.noteAppend("one", 1, "root-message");
    presentation.noteChildAppend("one", "a", 1, "child-a-message");
    presentation.noteChildAppend("one", "b", 1, "child-b-message");
    const snapshot = presentation.snapshot() as {
      cards: readonly { children?: readonly ChildRowSummary[]; descendantSummary?: string }[];
    };
    const card = snapshot.cards[0]!;

    assert.equal(card.children?.[0]?.unread, true, "the live child row follows the read model");
    assert.equal(card.descendantSummary, "1 with new activity");
    assert.equal(presentation.childFirstUnseen("one", "a")?.itemId, "child-a-message");
    assert.equal(presentation.childFirstUnseen("one", "b"), undefined, "a retired child's read state is pruned");
    assert.equal(presentation.firstUnseen("one")?.itemId, "root-message", "the root read states survive the child prune");
  });
});
