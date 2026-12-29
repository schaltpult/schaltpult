// 56-02 (SUB-02, SUB-04, SUB-05): the tracer for complete child interaction.
// A REAL agent announces a nested child during a root turn; the host projects
// child rows into the browser overview; an authorized local selection mounts
// the restricted child view from the existing child node; returning to the
// root keeps its unfinished draft. Zero ACP calls on the whole path.
//
// Each test starts and disposes its own server in beforeEach/afterEach, so the
// process leak guard drains after every test; a failed setup disposes before
// rethrowing (AGENTS.md: never leak a child).
import assert from "node:assert/strict";
import { framesOf, navigationMarkerLines, useChildSession, waitForRootTurnSettled, type ChildClient, type ChildFrame } from "./support/childServerHarness.js";
import { waitFor, waitForValue } from "./support/waitFor.js";

type CardChildren = { children?: { childId: string; title: string; depth: number; ancestorTitles: string[]; hidden: boolean }[] };

function cardOf(frame: ChildFrame, chatId: string): CardChildren | undefined {
  const snapshot = frame.snapshot as { cards?: { chatId: string; children?: CardChildren["children"] }[] } | undefined;
  return snapshot?.cards?.find(card => card.chatId === chatId);
}

describe("phase 56 child tracer (real server, real agent)", () => {
  const session = useChildSession();

  /** Establish the announced Researcher/Reader pair for a test that does not
   *  announce them itself, and settle the root turn before the test measures. */
  async function announceNestedChildren(): Promise<void> {
    assert.ok(session.client.ws.readyState === session.client.ws.OPEN && typeof session.server.project.projectId === "string", "the fixture connection and server are live");
    const active = session.client;
    const from = active.frames.length;
    active.send({ command: "chat/send", projectId: session.server.project.projectId, chatId: session.chatId, text: "child:nested" });
    await session.server.waitForChildMarker(lines => lines.some(line => line.startsWith("child-announced:Reader")), "nested announcement");
    await waitFor(() => {
      const overviews = framesOf(active.frames, frame => frame.t === "overview", from);
      return (cardOf(overviews[overviews.length - 1] ?? {}, session.chatId)?.children ?? []).length >= 2;
    }, "the nested child rows", 5_000);
    await waitForRootTurnSettled(session.client, "Root stream one.", from);
  }

  it("projects a nested child announced by a real agent as host-projected rows", async function () {
    this.timeout(60_000);
    assert.ok(session.client.ws.readyState === session.client.ws.OPEN && typeof session.server.project.projectId === "string", "the fixture connection and server are live");
    const active = session.client;
    const before = active.frames.length;
    active.send({ command: "chat/send", projectId: session.server.project.projectId, chatId: session.chatId, text: "child:nested" });
    await session.server.waitForChildMarker(lines => lines.some(line => line.startsWith("child-announced:Reader")), "nested announcement");
    // The debounced subagents seam republishes the overview with the rows.
    const rows: CardChildren["children"] = await waitForValue(() => {
      const overviews = framesOf(active.frames, frame => frame.t === "overview", before);
      const last = overviews[overviews.length - 1];
      const children = cardOf(last ?? {}, session.chatId)?.children ?? [];
      return children.length >= 2 ? children : undefined;
    }, "the nested child rows", { timeoutMs: 5_000, intervalMs: 25 });
    assert.deepEqual(rows.map(row => [row.title, row.depth, row.hidden]), [["Researcher", 1, false], ["Reader", 2, false]]);
    assert.deepEqual(rows[0]!.ancestorTitles, []);
    assert.deepEqual(rows[1]!.ancestorTitles, ["Researcher"]);
    const hostIds = rows.map(row => row.childId);
    assert.equal(new Set(hostIds).size, hostIds.length);
    for (const id of hostIds) {
      assert.ok(!["smoke-root", "smoke-child-researcher", "smoke-child-reader"].includes(id), `raw session id leaked as a childId: ${id}`);
    }
  });

  it("mounts the restricted child view from the existing child node and returns to the root draft at zero ACP calls", async function () {
    this.timeout(60_000);
    assert.ok(session.client.ws.readyState === session.client.ws.OPEN && typeof session.server.project.projectId === "string", "the fixture connection and server are live");
    await announceNestedChildren();
    // A root draft typed before navigating must survive the round trip.
    session.client.send({ command: "chat/draft", projectId: session.server.project.projectId, chatId: session.chatId, text: "root draft kept" });
    await session.client.sync();

    const overview = framesOf(session.client.frames, frame => frame.t === "overview").pop();
    const rows = cardOf(overview ?? {}, session.chatId)?.children ?? [];
    const reader = rows.find(row => row.title === "Reader");
    const researcher = rows.find(row => row.title === "Researcher");
    assert.ok(reader !== undefined && researcher !== undefined);
    const markersBefore = navigationMarkerLines(await session.server.childMarkerLines()).length;

    const from = session.client.frames.length;
    session.client.send({ command: "overview/select-child", projectId: session.server.project.projectId, chatId: session.chatId, childId: reader.childId });
    const view = await session.client.waitFor(frame => frame.t === "view" && frame.view === "show-child", "show-child view", from);
    assert.equal(view.chatId, session.chatId);
    assert.equal(view.childId, reader.childId);
    assert.equal(view.designation, "Subagent · Reader");
    assert.equal(view.draft, null);
    const crumbs = view.breadcrumb as { label: string; chatId: string; childId?: string }[];
    assert.equal(crumbs.length, 3);
    assert.deepEqual(crumbs.map(crumb => crumb.childId), [undefined, researcher.childId, reader.childId]);
    assert.equal(view.pinnedNotice, "This subagent's work is assigned by Researcher.");
    for (const key of ["composer", "composerInput", "attachments", "queue", "options", "autoApprove", "availableCommands", "sessionOptions"]) {
      assert.ok(!(key in view), `the show-child view must not carry ${key}`);
    }
    const snapshot = await session.client.waitFor(
      frame => frame.t === "snapshot" && frame.childId === reader.childId,
      "child snapshot",
      from,
    );
    const text = JSON.stringify(snapshot.items);
    assert.ok(text.includes("child stream one"), `child transcript missing its streamed text: ${text}`);
    // The child owns nothing in the root's transcript.
    const rootSnapshot = framesOf(session.client.frames, frame => frame.t === "snapshot" && frame.childId === undefined).pop();
    assert.ok(rootSnapshot !== undefined);
    assert.ok(!JSON.stringify(rootSnapshot.items).includes("child stream one"), "child content leaked into the root snapshot");

    // Breadcrumb crumb for the immediate parent selects the ancestor child.
    const crumbFrom = session.client.frames.length;
    session.client.send({ command: "child/select", projectId: session.server.project.projectId, chatId: session.chatId, childId: researcher.childId });
    const ancestor = await session.client.waitFor(frame => frame.t === "view" && frame.view === "show-child", "ancestor show-child", crumbFrom);
    assert.equal(ancestor.childId, researcher.childId);

    // Selecting the root crumb returns to the root with its draft restored.
    const rootFrom = session.client.frames.length;
    session.client.send({ command: "child/select", projectId: session.server.project.projectId, chatId: session.chatId });
    const rootView = await session.client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "root show-chat", rootFrom);
    assert.equal(rootView.chatId, session.chatId);
    assert.equal(rootView.draft, "root draft kept");
    await session.client.waitFor(frame => frame.t === "snapshot" && frame.childId === undefined && typeof frame.rev === "number", "root snapshot", rootFrom);

    // Zero ACP calls: no session-new/load/resume or prompt line was added.
    assert.equal(navigationMarkerLines(await session.server.childMarkerLines()).length, markersBefore);
  });

  it("refuses a forged or foreign selection with no frame and no root action", async function () {
    this.timeout(60_000);
    assert.ok(session.client.ws.readyState === session.client.ws.OPEN && typeof session.server.project.projectId === "string", "the fixture connection and server are live");
    await announceNestedChildren();
    const overview = framesOf(session.client.frames, frame => frame.t === "overview").pop();
    const rows = cardOf(overview ?? {}, session.chatId)?.children ?? [];
    const reader = rows.find(row => row.title === "Reader");
    assert.ok(reader !== undefined);

    const forged: Record<string, unknown>[] = [
      { command: "overview/select-child", projectId: session.server.project.projectId, chatId: session.chatId, childId: "unknown-child" },
      { command: "overview/select-child", projectId: session.server.project.projectId, chatId: session.chatId, childId: "ig:root" },
      { command: "overview/select-child", projectId: session.server.project.projectId, chatId: session.chatId, childId: reader.childId, extra: true },
    ];
    const from = session.client.frames.length;
    for (const envelope of forged) session.client.send(envelope);
    await session.client.sync();
    assert.deepEqual(framesOf(session.client.frames, frame => frame.t === "view" || frame.t === "snapshot", from), []);
  });
});
