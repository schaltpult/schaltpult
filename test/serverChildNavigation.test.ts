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
import { framesOf, navigationMarkerLines, useChildSession, waitForRootTurnSettled, type ChildClient, type ChildFrame } from "./support/childServerHarness.js";
import { waitForValue } from "./support/waitFor.js";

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

function cardOf(frame: ChildFrame | undefined, chatId: string): CardView | undefined {
  const snapshot = frame?.snapshot as Snapshot | undefined;
  return snapshot?.cards?.find(card => card.chatId === chatId);
}

function latestOverviewCards(client: ChildClient, chatId: string, from = 0): ChildRow[] {
  const overviews = framesOf(client.frames, frame => frame.t === "overview", from);
  const last = overviews[overviews.length - 1];
  return cardOf(last, chatId)?.children ?? [];
}

function row(rows: readonly ChildRow[], title: string): ChildRow {
  const found = rows.find(r => r.title === title);
  assert.ok(found !== undefined, `no row titled ${title} (titles: ${rows.map(r => r.title).join(", ")})`);
  return found;
}

function waitForRowState(
  client: ChildClient,
  chatId: string,
  predicate: (rows: readonly ChildRow[]) => boolean,
  label: string,
  from = 0,
  timeoutMs = 30_000,
): Promise<ChildRow[]> {
  return waitForValue(
    () => {
      const rows = latestOverviewCards(client, chatId, from);
      return rows.length > 0 && predicate(rows) ? rows : undefined;
    },
    () => `${label} (rows: ${JSON.stringify(latestOverviewCards(client, chatId, from))})`,
    { timeoutMs, intervalMs: 25 },
  );
}

function waitForSummary(
  client: ChildClient,
  chatId: string,
  summary: string | undefined,
  label: string,
  from = 0,
): Promise<CardView> {
  return waitForValue(
    () => {
      const overviews = framesOf(client.frames, frame => frame.t === "overview", from);
      const card = cardOf(overviews[overviews.length - 1], chatId);
      return card !== undefined && card.descendantSummary === summary ? card : undefined;
    },
    `descendantSummary ${String(summary)} (${label})`,
    { timeoutMs: 30_000, intervalMs: 25 },
  );
}

describe("phase 56 child navigation (real server, real agent)", () => {
  const session = useChildSession();

  const send = (command: string, extra: Record<string, unknown> = {}): void => {
    assert.ok(session.client.ws.readyState === session.client.ws.OPEN && typeof session.server.project.projectId === "string", "the fixture connection and server are live");
    session.client.send({ command, projectId: session.server.project.projectId, chatId: session.chatId, ...extra });
  };

  /** Announce the nine-row nested shape and settle the root turn, for tests
   *  that begin from an already-announced tree. */
  async function announceManyChildren(): Promise<ChildRow[]> {
    assert.ok(session.client.ws.readyState === session.client.ws.OPEN && typeof session.server.project.projectId === "string", "the fixture connection and server are live");
    const from = session.client.frames.length;
    session.client.send({ command: "chat/send", projectId: session.server.project.projectId, chatId: session.chatId, text: "child:many:6" });
    await session.server.waitForChildMarker(lines => lines.includes("child-announced:Wanderer"), "six announcements");
    const rows = await waitForRowState(session.client, session.chatId, all => all.length >= 8, "nine projected rows", from);
    await waitForRootTurnSettled(session.client, "Many children announced.", from);
    return rows;
  }

  it("toggles host-owned branch and idle-group disclosure and survives a republish", async function () {
    this.timeout(120_000);
    assert.ok(session.client.ws.readyState === session.client.ws.OPEN && typeof session.server.project.projectId === "string", "the fixture connection and server are live");
    const from = session.client.frames.length;
    session.client.send({ command: "chat/send", projectId: session.server.project.projectId, chatId: session.chatId, text: "child:many:6" });
    await session.server.waitForChildMarker(lines => lines.includes("child-announced:Wanderer"), "six announcements");

    const initial = await waitForRowState(session.client, session.chatId, rows => rows.length >= 8, "nine projected rows", from);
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
    let step = session.client.frames.length;
    send("overview/toggle-expand", { childId: planner.childId });
    const collapsed = await waitForRowState(session.client, session.chatId, rows => row(rows, "Reader").hidden, "planner collapse", step);
    assert.equal(row(collapsed, "Planner").hidden, true);
    assert.equal(row(collapsed, "Editor").hidden, true);
    assert.equal(row(collapsed, "Inactive subagents (2)").hidden, true);
    assert.equal(row(collapsed, "Inactive subagents (1)").hidden, false);

    // A second toggle restores the stored-expanded default.
    step = session.client.frames.length;
    send("overview/toggle-expand", { childId: planner.childId });
    const restored = await waitForRowState(session.client, session.chatId, rows => !row(rows, "Reader").hidden, "planner expand", step);
    assert.equal(row(restored, "Planner").hidden, false);

    // The idle group's own `ig:` id expands exactly the grouped rows.
    step = session.client.frames.length;
    send("overview/toggle-idle-group", { childId: group.idleGroup!.groupId });
    const grouped = await waitForRowState(session.client, session.chatId, rows => !row(rows, "Scribe").hidden, "idle group expand", step);
    assert.equal(row(grouped, "Archivist").hidden, false);
    assert.equal(row(grouped, "Wanderer").hidden, true, "the root-level group is a different parent");

    // The records are host state: a republish does not re-expand a user branch.
    step = session.client.frames.length;
    send("chat/draft", { text: "navigation draft" });
    const republished = await waitForRowState(session.client, session.chatId, rows => rows.length >= 8, "republish", step);
    assert.equal(row(republished, "Scribe").hidden, false);
    assert.equal(row(republished, "Reader").hidden, false);

    // Refusals: an unknown group id, a group id on the branch toggle, a foreign
    // chat, and an extra key each post nothing at all.
    const refusedFrom = session.client.frames.length;
    send("overview/toggle-idle-group", { childId: "ig:unknown" });
    send("overview/toggle-idle-group", { childId: "ig:root", extra: true });
    send("overview/toggle-expand", { childId: group.idleGroup!.groupId });
    session.client.send({ command: "overview/toggle-expand", projectId: session.server.project.projectId, chatId: "not-open", childId: planner.childId });
    await timers.delay(400);
    assert.deepEqual(
      framesOf(session.client.frames, frame => frame.t === "overview" || frame.t === "view" || frame.t === "notice", refusedFrom),
      [],
      "a refused toggle must post no frame",
    );
  });

  it("reveals a selected child's whole path and writes no collapse record", async function () {
    this.timeout(120_000);
    assert.ok(session.client.ws.readyState === session.client.ws.OPEN && typeof session.server.project.projectId === "string", "the fixture connection and server are live");
    const rows = await announceManyChildren();
    const planner = row(rows, "Planner");
    const reader = row(rows, "Reader");

    // Collapse the containing branch, then select a child inside it.
    let step = session.client.frames.length;
    send("overview/toggle-expand", { childId: planner.childId });
    await waitForRowState(session.client, session.chatId, all => row(all, "Reader").hidden, "planner collapse", step);
    assert.equal(row(latestOverviewCards(session.client, session.chatId), "Reader").hidden, true);

    step = session.client.frames.length;
    send("overview/select-child", { childId: reader.childId });
    const view = await session.client.waitFor(frame => frame.t === "view" && frame.view === "show-child", "show-child", step);
    assert.equal(view.childId, reader.childId);
    const revealed = await waitForRowState(session.client, session.chatId, all => !row(all, "Reader").hidden, "selected path reveal", step);
    assert.equal(row(revealed, "Planner").hidden, false, "the containing ancestors stay visible");
    assert.equal(row(revealed, "Wanderer").hidden, true, "a collapsed group outside the path stays hidden");

    // Returning to the root re-hides the branch: the reveal was never a record.
    step = session.client.frames.length;
    send("child/select");
    await session.client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "root return", step);
    const back = await waitForRowState(session.client, session.chatId, all => row(all, "Reader").hidden, "branch re-hidden", step);
    assert.equal(row(back, "Planner").hidden, true);

    // Re-expand the containing branch, then prove Reader had no collapse
    // record: one toggle collapses it (a record written by the forced reveal
    // would have expanded it instead).
    step = session.client.frames.length;
    send("overview/toggle-expand", { childId: planner.childId });
    await waitForRowState(session.client, session.chatId, all => !row(all, "Reader").hidden, "planner expand", step);
    step = session.client.frames.length;
    send("overview/toggle-expand", { childId: reader.childId });
    const readerCollapsed = await waitForRowState(session.client, session.chatId, all => row(all, "Editor").hidden, "reader collapse", step);
    assert.equal(row(readerCollapsed, "Reader").hidden, true);
  });

  it("rolls up exact descendant strings and reveals a child owner through Next", async function () {
    this.timeout(120_000);
    assert.ok(session.client.ws.readyState === session.client.ws.OPEN && typeof session.server.project.projectId === "string", "the fixture connection and server are live");
    const markersBefore = (await session.server.childMarkerLines()).length;
    const from = session.client.frames.length;
    session.client.send({ command: "chat/send", projectId: session.server.project.projectId, chatId: session.chatId, text: "child:permission" });

    await session.server.waitForChildMarker(lines => lines.includes("child-permission:Researcher"), "first child request");
    await waitForSummary(session.client, session.chatId, "1 subagent needs input", "one pending child", from);

    await session.server.waitForChildMarker(lines => lines.includes("child-permission:Silent"), "second child request");
    const two = await waitForSummary(session.client, session.chatId, "2 subagents need input", "two pending children", from);
    assert.equal(two.pendingRequests, undefined, "a child request never claims the root issued it");

    // Navigation is zero-RPC: the agent's marker file gains nothing at all.
    const purityFrom = session.client.frames.length;
    const markersAtPurity = (await session.server.childMarkerLines()).length;
    let step = session.client.frames.length;
    send("overview/next-input");
    const first = await session.client.waitFor(frame => frame.t === "view" && frame.view === "show-child", "next child owner", step);
    const researcher = row(latestOverviewCards(session.client, session.chatId), "Researcher");
    assert.equal(first.childId, researcher.childId);

    step = session.client.frames.length;
    send("overview/next-input");
    const second = await session.client.waitFor(frame => frame.t === "view" && frame.view === "show-child", "next child cycle", step);
    assert.notEqual(second.childId, first.childId);
    send("overview/toggle-expand", { childId: researcher.childId });
    send("overview/toggle-idle-group", { childId: "ig:root" });
    await timers.delay(400);
    assert.equal((await session.server.childMarkerLines()).length, markersAtPurity, "no marker line during toggles or Next");

    // The agent settles both requests; the rollup disappears.
    await writeFile(session.server.releasePath, "settle", "utf8");
    await session.server.waitForChildMarker(lines => lines.includes("child-permission:settled"), "children settled");
    await waitForSummary(session.client, session.chatId, undefined, "rollup cleared", purityFrom);

    // No owner left: Next tells the truth and presents nothing.
    step = session.client.frames.length;
    send("overview/next-input");
    await session.client.waitFor(frame => frame.t === "notice", "no-input notice", step);
    assert.deepEqual(
      framesOf(session.client.frames, frame => frame.t === "view", step),
      [],
      "a settled owner presents nothing",
    );
    assert.deepEqual(
      navigationMarkerLines((await session.server.childMarkerLines()).slice(markersAtPurity)),
      [],
      "no ACP session navigation on the whole path",
    );
    // The root prompt ended; the root is ready again for the next case.
    await session.client.waitFor(frame => frame.t === "turn" && frame.ready === true, "root ready");
  });

  it("alternates Next between a root owner and a child owner, never confusing them", async function () {
    this.timeout(120_000);
    assert.ok(session.client.ws.readyState === session.client.ws.OPEN && typeof session.server.project.projectId === "string", "the fixture connection and server are live");
    // chat/send is refused outside the chat view; present the root first.
    let step = session.client.frames.length;
    send("child/select");
    await session.client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "root before send", step);

    const from = session.client.frames.length;
    session.client.send({ command: "chat/send", projectId: session.server.project.projectId, chatId: session.chatId, text: "child:permission:root" });
    await session.server.waitForChildMarker(lines => lines.includes("child-permission:Researcher"), "child request");
    await session.server.waitForChildMarker(lines => lines.includes("root-permission"), "root request");
    // The first send establishes the ACP session; navigation evidence starts
    // after the session exists.
    const markersBefore = (await session.server.childMarkerLines()).length;
    const card = await waitForSummary(session.client, session.chatId, "1 subagent needs input", "child-only rollup", from);
    assert.deepEqual(card.pendingRequests, ["permission"], "the root's own request stays root-scoped");

    const localBefore = (await session.server.childMarkerLines()).length;
    const owners: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      step = session.client.frames.length;
      send("overview/next-input");
      const view = await session.client.waitFor(frame => frame.t === "view" && (frame.view === "show-chat" || frame.view === "show-child"), `next owner ${i + 1}`, step);
      owners.push(view.view === "show-chat" ? "root" : String(view.childId));
    }
    assert.equal(owners[0], "root");
    assert.notEqual(owners[1], "root");
    assert.equal(owners[2], "root");
    assert.equal((await session.server.childMarkerLines()).length, localBefore, "Next never reaches the agent");

    // The child settles; the root owner remains and is still presented.
    await writeFile(session.server.releasePath, "settle", "utf8");
    await session.server.waitForChildMarker(lines => lines.includes("child-permission:settled"), "child settled");
    await waitForSummary(session.client, session.chatId, undefined, "rollup cleared after settle", from);
    step = session.client.frames.length;
    send("overview/next-input");
    const root = await session.client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "root owner after settle", step);
    assert.equal(root.chatId, session.chatId);
    assert.deepEqual(framesOf(session.client.frames, frame => frame.t === "view" && frame.view === "show-child", step), []);
    const added = (await session.server.childMarkerLines()).slice(markersBefore);
    assert.ok(added.includes("child-permission:settled"), "the settle is the fixture's own announcement");
    assert.deepEqual(navigationMarkerLines(added).filter(line => !line.startsWith("prompt-start")), []);
  });
});
