// 56-05 (SUB-04, SUB-14, AC-05/AC-06/AC-09): the nested-overview navigation
// suite on the real server + real agent harness. It proves that expansion and
// idle-group toggles, the forced selected-path reveal, the exact rollup strings
// and Next-input across descendants are all host-owned, that the next snapshot
// is the only truth, and that none of those commands touches the agent.
//
// Each test starts and disposes its own server in beforeEach/afterEach, so the
// process leak guard drains after every test; a failed setup disposes before
// rethrowing (AGENTS.md: never leak a child).
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { navigationMarkerLines, startReadyChild, waitForRootTurnSettled, type ChildClient, type ChildFrame, type ChildServer } from "./support/childServerHarness.js";

const timers = { delay: (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms)) };

type ChildRow = {
  childId: string;
  title: string;
  depth: number;
  hidden: boolean;
  needsInput: boolean;
  ancestorTitles: string[];
  idleGroup?: { groupId: string; label: string; count: number };
};

type CardView = {
  chatId: string;
  children?: ChildRow[];
  descendantSummary?: string;
  pendingRequests?: string[];
};

type Snapshot = { cards?: CardView[]; counts?: { needsInput?: number } };

function frames(framesIn: readonly ChildFrame[], predicate: (frame: ChildFrame) => boolean, from = 0): ChildFrame[] {
  return framesIn.filter((frame, index) => index >= from && predicate(frame));
}

function cardOf(frame: ChildFrame | undefined, chatId: string): CardView | undefined {
  const snapshot = frame?.snapshot as Snapshot | undefined;
  return snapshot?.cards?.find(card => card.chatId === chatId);
}

function latestOverviewCards(client: ChildClient, chatId: string, from = 0): ChildRow[] {
  const overviews = frames(client.frames, frame => frame.t === "overview", from);
  const last = overviews[overviews.length - 1];
  return cardOf(last, chatId)?.children ?? [];
}

function row(rows: readonly ChildRow[], title: string): ChildRow {
  const found = rows.find(r => r.title === title);
  assert.ok(found !== undefined, `no row titled ${title} (titles: ${rows.map(r => r.title).join(", ")})`);
  return found;
}

async function waitForRowState(
  client: ChildClient,
  chatId: string,
  predicate: (rows: readonly ChildRow[]) => boolean,
  label: string,
  from = 0,
  timeoutMs = 30_000,
): Promise<ChildRow[]> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const rows = latestOverviewCards(client, chatId, from);
    if (rows.length > 0 && predicate(rows)) return rows;
    await timers.delay(25);
  }
  throw new Error(`timed out waiting for ${label} (rows: ${JSON.stringify(latestOverviewCards(client, chatId, from))})`);
}

async function waitForSummary(
  client: ChildClient,
  chatId: string,
  summary: string | undefined,
  label: string,
  from = 0,
): Promise<CardView> {
  const started = Date.now();
  while (Date.now() - started < 30_000) {
    const overviews = frames(client.frames, frame => frame.t === "overview", from);
    const card = cardOf(overviews[overviews.length - 1], chatId);
    if (card !== undefined && card.descendantSummary === summary) return card;
    await timers.delay(25);
  }
  throw new Error(`timed out waiting for descendantSummary ${String(summary)} (${label})`);
}

describe("phase 56 child navigation (real server, real agent)", () => {
  let server: ChildServer | undefined;
  let client: ChildClient | undefined;
  let chatId = "";

  const send = (command: string, extra: Record<string, unknown> = {}): void => {
    assert.ok(server !== undefined && client !== undefined);
    client.send({ command, projectId: server.project.projectId, chatId, ...extra });
  };

  beforeEach(async function () {
    this.timeout(120_000);
    ({ server, client, chatId } = await startReadyChild());
  });

  afterEach(async () => {
    const activeClient = client;
    const activeServer = server;
    client = undefined;
    server = undefined;
    activeClient?.ws.close();
    await activeServer?.dispose();
  });

  /** Announce the nine-row nested shape and settle the root turn, for tests
   *  that begin from an already-announced tree. */
  async function announceManyChildren(): Promise<ChildRow[]> {
    assert.ok(server !== undefined && client !== undefined);
    const from = client.frames.length;
    client.send({ command: "chat/send", projectId: server.project.projectId, chatId, text: "child:many:6" });
    await server.waitForChildMarker(lines => lines.includes("child-announced:Wanderer"), "six announcements");
    const rows = await waitForRowState(client, chatId, all => all.length >= 8, "nine projected rows", from);
    await waitForRootTurnSettled(client, "Many children announced.", from);
    return rows;
  }

  it("toggles host-owned branch and idle-group disclosure and survives a republish", async function () {
    this.timeout(120_000);
    assert.ok(server !== undefined && client !== undefined);
    const from = client.frames.length;
    client.send({ command: "chat/send", projectId: server.project.projectId, chatId, text: "child:many:6" });
    await server.waitForChildMarker(lines => lines.includes("child-announced:Wanderer"), "six announcements");

    const initial = await waitForRowState(client, chatId, rows => rows.length >= 8, "nine projected rows", from);
    assert.deepEqual(initial.map(r => r.title).sort(), [
      "Archivist", "Editor", "Inactive subagents (1)", "Inactive subagents (2)",
      "Planner", "Reader", "Scribe", "Wanderer",
    ]);
    const planner = row(initial, "Planner");
    assert.equal(row(initial, "Editor").depth, 3);
    assert.deepEqual(row(initial, "Reader").ancestorTitles, ["Planner"]);
    const group = row(initial, "Inactive subagents (2)");
    assert.deepEqual(group.idleGroup, { groupId: "ig:" + planner.childId, label: "Inactive subagents (2)", count: 2 });
    // Defaults: branches expanded, groups collapsed.
    assert.equal(row(initial, "Reader").hidden, false);
    assert.equal(row(initial, "Scribe").hidden, true);
    assert.equal(row(initial, "Wanderer").hidden, true);

    // A user collapse hides the whole branch in the next snapshot.
    let step = client.frames.length;
    send("overview/toggle-expand", { childId: planner.childId });
    const collapsed = await waitForRowState(client, chatId, rows => row(rows, "Reader").hidden, "planner collapse", step);
    assert.equal(row(collapsed, "Planner").hidden, true);
    assert.equal(row(collapsed, "Editor").hidden, true);
    assert.equal(row(collapsed, "Inactive subagents (2)").hidden, true);
    assert.equal(row(collapsed, "Inactive subagents (1)").hidden, false);

    // A second toggle restores the stored-expanded default.
    step = client.frames.length;
    send("overview/toggle-expand", { childId: planner.childId });
    const restored = await waitForRowState(client, chatId, rows => !row(rows, "Reader").hidden, "planner expand", step);
    assert.equal(row(restored, "Planner").hidden, false);

    // The idle group's own `ig:` id expands exactly the grouped rows.
    step = client.frames.length;
    send("overview/toggle-idle-group", { childId: group.idleGroup!.groupId });
    const grouped = await waitForRowState(client, chatId, rows => !row(rows, "Scribe").hidden, "idle group expand", step);
    assert.equal(row(grouped, "Archivist").hidden, false);
    assert.equal(row(grouped, "Wanderer").hidden, true, "the root-level group is a different parent");

    // The records are host state: a republish does not re-expand a user branch.
    step = client.frames.length;
    send("chat/draft", { text: "navigation draft" });
    const republished = await waitForRowState(client, chatId, rows => rows.length >= 8, "republish", step);
    assert.equal(row(republished, "Scribe").hidden, false);
    assert.equal(row(republished, "Reader").hidden, false);

    // Refusals: an unknown group id, a group id on the branch toggle, a foreign
    // chat, and an extra key each post nothing at all.
    const refusedFrom = client.frames.length;
    send("overview/toggle-idle-group", { childId: "ig:unknown" });
    send("overview/toggle-idle-group", { childId: "ig:root", extra: true });
    send("overview/toggle-expand", { childId: group.idleGroup!.groupId });
    client.send({ command: "overview/toggle-expand", projectId: server.project.projectId, chatId: "not-open", childId: planner.childId });
    await timers.delay(400);
    assert.deepEqual(
      frames(client.frames, frame => frame.t === "overview" || frame.t === "view" || frame.t === "notice", refusedFrom),
      [],
      "a refused toggle must post no frame",
    );
  });

  it("reveals a selected child's whole path and writes no collapse record", async function () {
    this.timeout(120_000);
    assert.ok(server !== undefined && client !== undefined);
    const rows = await announceManyChildren();
    const planner = row(rows, "Planner");
    const reader = row(rows, "Reader");

    // Collapse the containing branch, then select a child inside it.
    let step = client.frames.length;
    send("overview/toggle-expand", { childId: planner.childId });
    await waitForRowState(client, chatId, all => row(all, "Reader").hidden, "planner collapse", step);
    assert.equal(row(latestOverviewCards(client, chatId), "Reader").hidden, true);

    step = client.frames.length;
    send("overview/select-child", { childId: reader.childId });
    const view = await client.waitFor(frame => frame.t === "view" && frame.view === "show-child", "show-child", step);
    assert.equal(view.childId, reader.childId);
    const revealed = await waitForRowState(client, chatId, all => !row(all, "Reader").hidden, "selected path reveal", step);
    assert.equal(row(revealed, "Planner").hidden, false, "the containing ancestors stay visible");
    assert.equal(row(revealed, "Wanderer").hidden, true, "a collapsed group outside the path stays hidden");

    // Returning to the root re-hides the branch: the reveal was never a record.
    step = client.frames.length;
    send("child/select");
    await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "root return", step);
    const back = await waitForRowState(client, chatId, all => row(all, "Reader").hidden, "branch re-hidden", step);
    assert.equal(row(back, "Planner").hidden, true);

    // Re-expand the containing branch, then prove Reader had no collapse
    // record: one toggle collapses it (a record written by the forced reveal
    // would have expanded it instead).
    step = client.frames.length;
    send("overview/toggle-expand", { childId: planner.childId });
    await waitForRowState(client, chatId, all => !row(all, "Reader").hidden, "planner expand", step);
    step = client.frames.length;
    send("overview/toggle-expand", { childId: reader.childId });
    const readerCollapsed = await waitForRowState(client, chatId, all => row(all, "Editor").hidden, "reader collapse", step);
    assert.equal(row(readerCollapsed, "Reader").hidden, true);
  });

  it("rolls up exact descendant strings and reveals a child owner through Next", async function () {
    this.timeout(120_000);
    assert.ok(server !== undefined && client !== undefined);
    const markersBefore = (await server.childMarkerLines()).length;
    const from = client.frames.length;
    client.send({ command: "chat/send", projectId: server.project.projectId, chatId, text: "child:permission" });

    await server.waitForChildMarker(lines => lines.includes("child-permission:Researcher"), "first child request");
    await waitForSummary(client, chatId, "1 subagent needs input", "one pending child", from);

    await server.waitForChildMarker(lines => lines.includes("child-permission:Silent"), "second child request");
    const two = await waitForSummary(client, chatId, "2 subagents need input", "two pending children", from);
    assert.equal(two.pendingRequests, undefined, "a child request never claims the root issued it");

    // Navigation is zero-RPC: the agent's marker file gains nothing at all.
    const purityFrom = client.frames.length;
    const markersAtPurity = (await server.childMarkerLines()).length;
    let step = client.frames.length;
    send("overview/next-input");
    const first = await client.waitFor(frame => frame.t === "view" && frame.view === "show-child", "next child owner", step);
    const researcher = row(latestOverviewCards(client, chatId), "Researcher");
    assert.equal(first.childId, researcher.childId);

    step = client.frames.length;
    send("overview/next-input");
    const second = await client.waitFor(frame => frame.t === "view" && frame.view === "show-child", "next child cycle", step);
    assert.notEqual(second.childId, first.childId);
    send("overview/toggle-expand", { childId: researcher.childId });
    send("overview/toggle-idle-group", { childId: "ig:root" });
    await timers.delay(400);
    assert.equal((await server.childMarkerLines()).length, markersAtPurity, "no marker line during toggles or Next");

    // The agent settles both requests; the rollup disappears.
    await writeFile(server.releasePath, "settle", "utf8");
    await server.waitForChildMarker(lines => lines.includes("child-permission:settled"), "children settled");
    await waitForSummary(client, chatId, undefined, "rollup cleared", purityFrom);

    // No owner left: Next tells the truth and presents nothing.
    step = client.frames.length;
    send("overview/next-input");
    await client.waitFor(frame => frame.t === "notice", "no-input notice", step);
    assert.deepEqual(
      frames(client.frames, frame => frame.t === "view", step),
      [],
      "a settled owner presents nothing",
    );
    assert.deepEqual(
      navigationMarkerLines((await server.childMarkerLines()).slice(markersAtPurity)),
      [],
      "no ACP session navigation on the whole path",
    );
    // The root prompt ended; the root is ready again for the next case.
    await client.waitFor(frame => frame.t === "turn" && frame.ready === true, "root ready");
  });

  it("alternates Next between a root owner and a child owner, never confusing them", async function () {
    this.timeout(120_000);
    assert.ok(server !== undefined && client !== undefined);
    // chat/send is refused outside the chat view; present the root first.
    let step = client.frames.length;
    send("child/select");
    await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "root before send", step);

    const from = client.frames.length;
    client.send({ command: "chat/send", projectId: server.project.projectId, chatId, text: "child:permission:root" });
    await server.waitForChildMarker(lines => lines.includes("child-permission:Researcher"), "child request");
    await server.waitForChildMarker(lines => lines.includes("root-permission"), "root request");
    // The first send establishes the ACP session; navigation evidence starts
    // after the session exists.
    const markersBefore = (await server.childMarkerLines()).length;
    const card = await waitForSummary(client, chatId, "1 subagent needs input", "child-only rollup", from);
    assert.deepEqual(card.pendingRequests, ["permission"], "the root's own request stays root-scoped");

    const localBefore = (await server.childMarkerLines()).length;
    const owners: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      step = client.frames.length;
      send("overview/next-input");
      const view = await client.waitFor(frame => frame.t === "view" && (frame.view === "show-chat" || frame.view === "show-child"), `next owner ${i + 1}`, step);
      owners.push(view.view === "show-chat" ? "root" : String(view.childId));
    }
    assert.equal(owners[0], "root");
    assert.notEqual(owners[1], "root");
    assert.equal(owners[2], "root");
    assert.equal((await server.childMarkerLines()).length, localBefore, "Next never reaches the agent");

    // The child settles; the root owner remains and is still presented.
    await writeFile(server.releasePath, "settle", "utf8");
    await server.waitForChildMarker(lines => lines.includes("child-permission:settled"), "child settled");
    await waitForSummary(client, chatId, undefined, "rollup cleared after settle", from);
    step = client.frames.length;
    send("overview/next-input");
    const root = await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "root owner after settle", step);
    assert.equal(root.chatId, chatId);
    assert.deepEqual(frames(client.frames, frame => frame.t === "view" && frame.view === "show-child", step), []);
    const added = (await server.childMarkerLines()).slice(markersBefore);
    assert.ok(added.includes("child-permission:settled"), "the settle is the fixture's own announcement");
    assert.deepEqual(navigationMarkerLines(added).filter(line => !line.startsWith("prompt-start")), []);
  });
});
