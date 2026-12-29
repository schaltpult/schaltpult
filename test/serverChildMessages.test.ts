// 56-08 (SUB-10, SUB-05, SUB-07, T-56-22/23/24): directed messages, counterpart
// navigation, the child-target refusal and the work-state matrix on a REAL
// server + REAL agent. A directed message renders as its own non-actionable row
// with host-built participant words; a whole-message upsert replaces by message
// id and a chunk appends. `directed/open` re-reads the root store entry and
// resolves the counterpart through the live announced tree at zero ACP calls.
// Every authority command that names a child is refused with the host sentence
// and no effect, and every work-state discriminator renders its own host label.
//
// Each test starts and disposes its own server in before/after hooks, so the
// process leak guard drains after every test; a failed setup disposes before
// rethrowing (AGENTS.md: never leak a child).
import assert from "node:assert/strict";
import { refusesChildTarget } from "../src/server/commandAuthority.js";
import { AUTHORITY_COMMANDS } from "../src/protocol/commandTable.js";
import { messageText } from "../src/messages/catalog.js";
import {
  navigationMarkerLines,
  noticeFrames,
  promptAndAwaitMarker,
  selectRootIn,
  useChildSession,
  waitForOverviewRow,
  type ChildClient,
  type ChildFrame,
} from "./support/childServerHarness.js";
import { waitFor } from "./support/waitFor.js";

/** The fixture's raw child session ids (host mints its own opaque childIds). */
const GHOST_SESSION = "smoke-child-ghost";

type DirectedItem = {
  messageId?: string;
  type?: string;
  content?: string;
  label?: string;
  references?: { state?: string };
  link?: { linkable?: boolean; linkTitle?: string };
  participants?: Record<string, string>;
};

type DirectedOp = {
  kind?: string;
  item?: DirectedItem;
  patch?: DirectedItem;
};

type Row = {
  childId: string;
  title: string;
  stateLabel?: string;
  workStateTag: string;
  errorTag?: boolean;
  idleGroupId?: string;
};

/** Every directed-message op (append or patch) the host posted, in order. */
function directedOps(client: ChildClient, from = 0): DirectedOp[] {
  const out: DirectedOp[] = [];
  for (let index = from; index < client.frames.length; index += 1) {
    const frame = client.frames[index]!;
    if (frame.t !== "op") continue;
    const op = frame.op as DirectedOp | undefined;
    if (op === undefined) continue;
    const item = op.kind === "append" ? op.item : op.kind === "patch" ? op.patch : undefined;
    if (item?.type === "sessionMessage") out.push(op);
  }
  return out;
}

/** The latest post for one message id (append item or patch body). */
function directedItem(client: ChildClient, messageId: string, from = 0): DirectedItem | undefined {
  const ops = directedOps(client, from).filter(op => (op.item ?? op.patch)?.messageId === messageId);
  const last = ops[ops.length - 1];
  return last === undefined ? undefined : last.item ?? last.patch;
}

function appendsFor(client: ChildClient, messageId: string, from = 0): number {
  return directedOps(client, from)
    .filter(op => op.kind === "append" && op.item?.messageId === messageId).length;
}

function viewFrames(client: ChildClient, from = 0): ChildFrame[] {
  return client.frames.filter((frame, index) => index >= from && frame.t === "view" && frame.view === "show-child");
}

function lastFrameOf(client: ChildClient, type: string, from = 0): ChildFrame | undefined {
  for (let index = client.frames.length - 1; index >= from; index -= 1) {
    const frame = client.frames[index]!;
    if (frame.t === type) return frame;
  }
  return undefined;
}

describe("phase 56 child messages and forbidden intents (real server, real agent)", () => {
  const session = useChildSession(180_000);

  const send = (command: string, extra: Record<string, unknown> = {}): void => {
    session.client.send({ command, projectId: session.server.project.projectId, chatId: session.chatId, ...extra });
  };

  const markers = async (): Promise<string[]> => session.server.childMarkerLines();

  /** Send one prompt and wait for the marker it must produce (only lines
   * appended AFTER the send count — the fixture log is shared by the file). */
  const prompt = async (text: string, marker: string): Promise<void> => {
    const before = (await markers()).length;
    const actionId = `action-${marker.replace(/[^A-Za-z0-9_-]/g, "-")}-${before}`;
    await promptAndAwaitMarker(
      session.server, session.client,
      (command, extra) => send(command, { ...extra, actionId }),
      text, marker, false,
    );
  };

  /** A local root selection: harmless when already root, and the recovery step
   *  between tests that each start from the root transcript. */
  const backToRoot = async (): Promise<void> => {
    await selectRootIn(session.client, session.server.project.projectId, session.chatId);
  };

  const announcedChild = async (title: string, from = 0): Promise<string> => {
    const row = await waitForOverviewRow<Row>(session.client, session.chatId, title, () => true, `the ${title} row`, from);
    return row.childId;
  };

  // One server and one agent per test: the process-leak guard drains after
  // every test, so nothing may outlive it (56-07 precedent).
  it("renders directed reports as host-labeled rows: one upsert replaces, a chunk appends, links only where references and membership hold", async function () {
    this.timeout(120_000);
    assert.equal(session.client.ws.readyState, session.client.ws.OPEN, "the client socket is open");
    const from = session.client.frames.length;
    await prompt("child:message", "child-message:done");
    const messageIds = ["smoke-dm-1", "smoke-dm-conflict", "smoke-dm-unknown", "smoke-dm-peer"];
    await waitFor(
      () => messageIds.every(id => directedItem(session.client, id, from) !== undefined),
      "all child directed messages",
      20_000,
    );

    // One append per message id: the same-id upsert and the chunk patch it.
    assert.equal(appendsFor(session.client, "smoke-dm-1", from), 1, "one row per directed message id");
    const report = directedItem(session.client, "smoke-dm-1", from);
    assert.ok(report !== undefined, "the directed report is on the root transcript");
    assert.equal(report.content, "Researcher report v2 (appended)");
    assert.equal(report.label, "From Researcher", "the host builds the participant words");
    assert.equal(report.link?.linkable, true, "an announced counterpart is a live link");
    assert.equal(report.participants?.sender, "smoke-child-researcher");
    assert.equal(report.participants?.recipient, "smoke-root");

    // Equal sender/recipient references never establish a link.
    const conflict = directedItem(session.client, "smoke-dm-conflict", from);
    assert.ok(conflict !== undefined);
    assert.equal(conflict.references?.state, "unlinked");
    assert.equal(conflict.link?.linkable, false);
    assert.equal(conflict.content, "Conflicting references");

    // An unannounced participant keeps its content and loses the link.
    const unknown = directedItem(session.client, "smoke-dm-unknown", from);
    assert.ok(unknown !== undefined);
    assert.equal(unknown.references?.state, "disabled");
    assert.equal(unknown.link?.linkable, false);
    assert.equal(unknown.content, "Unannounced report");
    assert.equal(unknown.label, `From ${GHOST_SESSION}`, "an unannounced peer renders as its raw id, never a roster name");

    // A child↔child exchange on the root store is anchored to neither side.
    const peer = directedItem(session.client, "smoke-dm-peer", from);
    assert.ok(peer !== undefined);
    assert.equal(peer.link?.linkable, false);
    assert.equal(peer.label, "Inter-session message");
  });

  it("revalidates counterpart navigation at click time and is inert for every unresolvable case", async function () {
    this.timeout(120_000);
    assert.equal(session.client.ws.readyState, session.client.ws.OPEN, "the client socket is open");
    await prompt("child:message", "child-message:done");
    await waitFor(
      () => ["smoke-dm-1", "smoke-dm-conflict", "smoke-dm-unknown", "smoke-dm-peer"]
        .every(id => directedItem(session.client, id, 0) !== undefined),
      "the child directed messages",
      20_000,
    );
    const from = session.client.frames.length;
    const markerBaseline = navigationMarkerLines(await markers());

    // Every inert case runs from the root view: no frame, no navigation.
    send("directed/open", { messageId: "smoke-dm-not-a-message" });
    send("directed/open", { messageId: "x".repeat(129) });
    send("directed/open", { messageId: "smoke-dm-1", extra: true });
    send("directed/open", { messageId: "smoke-dm-conflict" });
    send("directed/open", { messageId: "smoke-dm-unknown" });
    send("directed/open", { messageId: "smoke-dm-peer" });
    await session.client.sync();
    assert.equal(viewFrames(session.client, from).length, 0, "no inert id presents a child frame");
    assert.deepEqual(navigationMarkerLines(await markers()), markerBaseline, "navigation makes zero ACP calls");

    // The announced counterpart is presented from the host's own lookup.
    send("directed/open", { messageId: "smoke-dm-1" });
    const view = await session.client.waitFor(
      frame => frame.t === "view" && frame.view === "show-child",
      "the presented counterpart",
      from,
      20_000,
    );
    const childId = String(view.childId);
    assert.ok(childId.length > 0);
    assert.deepEqual(navigationMarkerLines(await markers()), markerBaseline, "the presentation is selection only");

    // From the child view the root-only intent is refused with no view change.
    const childViewFrom = session.client.frames.length;
    send("directed/open", { messageId: "smoke-dm-1" });
    await waitFor(
      () => noticeFrames(session.client, childViewFrom).some(frame => frame.text === messageText("child.target-refused")),
      "the child-view refusal sentence",
      20_000,
    );
    assert.equal(viewFrames(session.client, childViewFrom).length, 0, "a child-view directed/open presents nothing");
    assert.ok(
      noticeFrames(session.client, childViewFrom).some(frame => frame.text === messageText("child.target-refused")),
      "the refusal shows the host sentence",
    );

    // Returning to the root is a local selection, still at zero RPCs.
    const rootFrom = session.client.frames.length;
    send("child/select");
    await session.client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "the root view", rootFrom, 20_000);
    assert.deepEqual(navigationMarkerLines(await markers()), markerBaseline, "the return is selection only");
  });

  it("refuses every authority command that names a child with the host sentence and zero effect", async function () {
    this.timeout(180_000);
    assert.equal(session.client.ws.readyState, session.client.ws.OPEN, "the client socket is open");
    const sweepClient = session.client;
    // A root draft that must survive the whole sweep untouched.
    send("chat/draft", { text: "kept draft" });
    await prompt("child:announce", "child-announced:Researcher");
    const childId = await announcedChild("Researcher");
    const childFrom = session.client.frames.length;
    send("child/select", { childId });
    await session.client.waitFor(
      frame => frame.t === "view" && frame.view === "show-child" && frame.childId === childId,
      "the child view",
      childFrom,
      20_000,
    );

    const sweepFrom = session.client.frames.length;
    const markerBaseline = navigationMarkerLines(await markers());
    const queueBefore = lastFrameOf(session.client, "queued-prompts", 0);
    const turnBefore = lastFrameOf(session.client, "turn", 0);
    const overviewBefore = lastFrameOf(session.client, "overview", 0);
    const childCardBefore = JSON.stringify(overviewBefore?.snapshot);

    // The authority's own predicate is the single classification: the overview
    // family (56-05), the answer surfaces and captured family (56-06/56-11),
    // the child ack (56-12) and the child viewport (56-13) all own their child
    // claim elsewhere, so a command added later cannot drift out of the sweep.
    const forbidden = [...AUTHORITY_COMMANDS].filter(command => refusesChildTarget(command));
    assert.ok(forbidden.length > 60, "the sweep enumerates the live authority set");
    for (const command of forbidden) {
      // A bounded child id is the ONLY client field; every other field is a
      // plain project/chat identity so the sweep is about the child target.
      send(command, { childId });
    }

    await waitFor(
      () => noticeFrames(sweepClient, sweepFrom)
        .filter(frame => frame.text === messageText("child.target-refused")).length >= forbidden.length,
      "one notice per refused command",
      30_000,
    );
    const refused = noticeFrames(session.client, sweepFrom).filter(frame => frame.text === messageText("child.target-refused"));
    assert.equal(refused.length, forbidden.length, "exactly one child-target notice per refused command");
    assert.ok(
      refused.every(frame => frame.tone === "warning"),
      "the sentence uses the warning notice sink (UI-SPEC §13.4)",
    );

    // No protocol frame, no root-tree frame, no turn or queue change.
    assert.deepEqual(navigationMarkerLines(await markers()), markerBaseline, "no refusal reached the agent");
    assert.deepEqual(lastFrameOf(session.client, "queued-prompts", 0), queueBefore, "the queue is untouched");
    assert.deepEqual(lastFrameOf(session.client, "turn", 0), turnBefore, "the turn lifecycle is untouched");
    assert.deepEqual(lastFrameOf(session.client, "overview", 0), overviewBefore, "the overview (title and rows) is untouched");
    assert.equal(
      JSON.stringify(lastFrameOf(session.client, "overview", 0)?.snapshot),
      childCardBefore,
      "the root card is byte-identical",
    );

    // The root draft survived the displayed-child detour.
    const rootFrom = session.client.frames.length;
    send("child/select");
    const root = await session.client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "the root view", rootFrom, 20_000);
    assert.equal(root.draft, "kept draft");
  });

  it("refuses root-shaped commands while a child is displayed with the same sentence and no effect", async function () {
    this.timeout(120_000);
    assert.equal(session.client.ws.readyState, session.client.ws.OPEN, "the client socket is open");
    await backToRoot();
    send("chat/draft", { text: "kept draft" });
    await prompt("child:announce", "child-announced:Researcher");
    const childId = await announcedChild("Researcher");
    const childFrom = session.client.frames.length;
    send("child/select", { childId });
    await session.client.waitFor(
      frame => frame.t === "view" && frame.view === "show-child" && frame.childId === childId,
      "the child view",
      childFrom,
      20_000,
    );

    const markerBaseline = navigationMarkerLines(await markers());
    const rootOnly: [string, Record<string, unknown>][] = [
      ["chat/draft", { text: "must not land" }],
      ["chat/send", { text: "must not send" }],
      ["chat/queue-clear", {}],
      ["chat/stop", {}],
    ];
    for (const [command, extra] of rootOnly) {
      const stepClient = session.client;
      const stepFrom = stepClient.frames.length;
      send(command, extra);
      await waitFor(() => noticeFrames(stepClient, stepFrom).length > 0, `${command} to be refused`, 5_000);
      const notices = noticeFrames(session.client, stepFrom);
      assert.equal(notices.length, 1, `${command} answers with exactly one sentence`);
      assert.equal(notices[0]?.text, messageText("child.target-refused"), command);
      assert.equal(notices[0]?.childId, childId, `${command} lands in the displayed child's row`);
    }
    assert.deepEqual(navigationMarkerLines(await markers()), markerBaseline, "no root-shaped refusal reached the agent");

    // The refused draft never reached the host and the root draft is intact.
    const rootFrom = session.client.frames.length;
    send("child/select");
    const root = await session.client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "the root view", rootFrom, 20_000);
    assert.equal(root.draft, "kept draft");
  });

  it("renders every work-state discriminator as its own host label and never infers one", async function () {
    this.timeout(180_000);
    assert.equal(session.client.ws.readyState, session.client.ws.OPEN, "the client socket is open");
    await backToRoot();
    const labels: { step: string; label: string; tag: string; error?: boolean }[] = [
      { step: "child-states:1:requires_action", label: "Needs input", tag: "needs-input" },
      { step: "child-states:2:idle-end_turn", label: "Idle · finished", tag: "idle" },
      { step: "child-states:3:idle-error", label: "Idle · error", tag: "idle", error: true },
      { step: "child-states:4:idle-cancelled", label: "Idle · cancelled", tag: "idle" },
      { step: "child-states:5:idle-max_tokens", label: "Idle · max tokens", tag: "idle" },
      { step: "child-states:6:late-stream", label: "Idle · max tokens", tag: "idle" },
      { step: "child-states:7:unknown", label: "Unknown", tag: "unknown" },
      { step: "child-states:8:unrecognized", label: "Unrecognized", tag: "unrecognized" },
      { step: "child-states:9:idle-unrecognized-reason", label: "Idle · exploded", tag: "idle" },
      { step: "child-states:10:cleared", label: "Unconfirmed", tag: "unconfirmed" },
      { step: "child-states:11:sibling-idle-and-late-stream", label: "Unconfirmed", tag: "unconfirmed" },
    ];

    await prompt("child:states", "child-states:0:running");
    const running = await waitForOverviewRow<Row>(session.client, session.chatId, "Researcher", row => row.stateLabel === "Running", "the running row");
    assert.equal(running.workStateTag, "running");

    for (const expected of labels) {
      assert.equal(session.client.ws.readyState, session.client.ws.OPEN, "the client socket is open");
      const from = session.client.frames.length;
      await prompt("child:step", expected.step);
      const row = await waitForOverviewRow<Row>(
        session.client,
        session.chatId,
        "Researcher",
        candidate => candidate.stateLabel === expected.label && candidate.workStateTag === expected.tag,
        `the ${expected.label} label`,
        from,
      );
      assert.equal(row.errorTag === true, expected.error === true, `${expected.step} error flag`);
    }
  });
});
