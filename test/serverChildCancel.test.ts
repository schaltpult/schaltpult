// 56-07 (SUB-08/SUB-09, AC-11, UI-SPEC §10): observed-work cancellation on a
// REAL server + REAL agent. `child/cancel-work` is authorized by the shared
// validator's announced-child membership, revalidated inside the aggregate
// against every grant fact, and produces exactly ONE session/cancel for the
// child's own session. Pending is distinct from outcome: only an authoritative
// idle clears it and only idle+cancelled is reported as a cancellation. A
// non-plain grant never authorizes, an ancestor cancel never touches a
// descendant, and closing the root retires the tree once.
//
// Each test starts and disposes its own server in beforeEach/afterEach, so the
// process leak guard drains after every test; a failed setup disposes before
// rethrowing (AGENTS.md: never leaked children).
import assert from "node:assert/strict";
import { messageText } from "../src/messages/catalog.js";
import {
  announcedChildId,
  noticeTexts,
  promptAndAwaitMarker,
  selectChildIn,
  selectRootIn,
  useChildSession,
  waitForOverviewRow,
  type ChildClient,
  type ChildFrame,
} from "./support/childServerHarness.js";
import { delay } from "./support/ticks.js";

/** The fixture's child session ids (host mints its own opaque childIds). */
const RESEARCHER_SESSION = "smoke-child-researcher";
const READER_SESSION = "smoke-child-reader";

type FactsFrame = ChildFrame & {
  t: "child-facts";
  chatId?: string;
  childId?: string;
  cancelPermitted?: boolean;
  cancelPending?: boolean;
};

type Row = {
  childId: string;
  title: string;
  stateLabel?: string;
  workStateTag: string;
  cancelPermitted: boolean;
  needsInput: boolean;
};

/** Both carriers of the displayed child's facts: the activation `view` payload
 * and every later diffed `child-facts` patch. */
function childFactsFrames(client: ChildClient, childId: string, from = 0): FactsFrame[] {
  return client.frames.filter(
    (frame, index) => index >= from && frame.childId === childId &&
      (frame.t === "child-facts" || (frame.t === "view" && frame.view === "show-child")),
  ) as FactsFrame[];
}

async function waitForFacts(
  client: ChildClient,
  childId: string,
  predicate: (facts: FactsFrame) => boolean,
  label: string,
  from = 0,
  timeoutMs = 30_000,
): Promise<FactsFrame> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const frames = childFactsFrames(client, childId, from);
    const latest = frames[frames.length - 1];
    if (latest !== undefined && predicate(latest)) return latest;
    await delay(25);
  }
  throw new Error(`timed out waiting for ${label} (last: ${JSON.stringify(childFactsFrames(client, childId, from).at(-1))})`);
}

function cardRows(client: ChildClient, chatId: string, from = 0): { chatId: string }[] {
  const cards: { chatId: string }[] = [];
  for (let index = client.frames.length - 1; index >= from; index -= 1) {
    const frame = client.frames[index]!;
    if (frame.t !== "overview") continue;
    const snapshot = frame.snapshot as { cards?: { chatId: string }[] } | undefined;
    cards.push(...(snapshot?.cards ?? []));
    break;
  }
  return cards;
}

function cancelLines(lines: readonly string[], sessionId: string): string[] {
  return lines.filter(line => line === `session-cancel:${sessionId}`);
}

describe("phase 56 child cancel (real server, real agent)", () => {
  const session = useChildSession();

  const projectId = (): string => session.server.project.projectId;

  const send = (command: string, extra: Record<string, unknown> = {}): void => {
    session.client.send({ command, projectId: projectId(), chatId: session.chatId, ...extra });
  };

  const markers = async (): Promise<string[]> => session.server.childMarkerLines();

  const waitMarker = async (predicate: (lines: string[]) => boolean, label: string): Promise<string[]> => {
    await session.server.waitForChildMarker(predicate, label);
    return session.server.childMarkerLines();
  };

  /** One root prompt. `settle` waits for the root turn to go ready again — a
   * held child keeps the root turn in flight, so its cases pass false. */
  const prompt = async (text: string, marker: string, settle = true): Promise<void> => {
    await promptAndAwaitMarker(session.server, session.client, send, text, marker, settle);
  };

  const announcedChild = async (title: string, from = 0): Promise<string> =>
    announcedChildId(session.client, session.chatId, title, from, 30_000);

  /** Display a child; returns the frame index the child view was installed at. */
  const selectChild = async (childId: string): Promise<number> =>
    (await selectChildIn(session.client, projectId(), session.chatId, childId)).from;

  const returnToRoot = async (): Promise<void> => {
    await selectRootIn(session.client, projectId(), session.chatId);
  };

  const cancel = (childId: string, extra: Record<string, unknown> = {}): void => {
    send("child/cancel-work", { childId, ...extra });
  };

  it("sends exactly one child cancel, keeps pending until the cancelled idle and reports the outcome", async function () {
    this.timeout(120_000);
    assert.equal(session.client.ws.readyState, session.client.ws.OPEN, "the client socket is open");
    await prompt("child:hold", "child-announced:Researcher", false);
    const childId = await announcedChild("Researcher");
    const from = await selectChild(childId);

    const granted = await waitForFacts(session.client, childId, facts => facts.cancelPermitted === true, "the cancel grant", from);
    assert.equal(granted.cancelPending, false, "nothing is pending before an activation");

    cancel(childId);
    const lines = await waitMarker(
      current => cancelLines(current, RESEARCHER_SESSION).length === 1,
      "one child session cancel",
    );
    const pending = await waitForFacts(session.client, childId, facts => facts.cancelPending === true, "the pending flag", from);
    assert.equal(pending.cancelPermitted, true, "the grant survives while the request is pending");

    // A repeated activation and a double click are inert: same pending state, no send.
    cancel(childId);
    cancel(childId);
    await delay(400);
    assert.equal(cancelLines(await markers(), RESEARCHER_SESSION).length, 1, "no second send for one episode");
    assert.ok(
      childFactsFrames(session.client, childId, from).some(facts => facts.cancelPending === true),
      "the one armed request is the only pending fact",
    );

    // The child's own cancelled idle is the only outcome evidence.
    const cleared = await waitForFacts(
      session.client,
      childId,
      facts => facts.cancelPending === false && facts.cancelPermitted === false,
      "the cancelled idle",
    );
    assert.equal(cleared.cancelPending, false);
    const row = await waitForOverviewRow<Row>(session.client, session.chatId, "Researcher", r => r.workStateTag === "idle", "the idle row", from);
    assert.equal(row.stateLabel, "Idle · cancelled", "the reported cancellation is the row's label");
    assert.equal(cancelLines(lines, RESEARCHER_SESSION).length, 1);
  });

  it("clears pending on an ordinary idle and never claims a cancellation", async function () {
    this.timeout(120_000);
    assert.equal(session.client.ws.readyState, session.client.ws.OPEN, "the client socket is open");
    await prompt("child:hold:end", "child-announced:Researcher", false);
    const childId = await announcedChild("Researcher");
    const from = await selectChild(childId);
    await waitForFacts(session.client, childId, facts => facts.cancelPermitted === true, "the cancel grant", from);

    cancel(childId);
    await waitMarker(current => cancelLines(current, RESEARCHER_SESSION).length === 1, "one child session cancel");
    const cleared = await waitForFacts(
      session.client,
      childId,
      facts => facts.cancelPending === false && facts.cancelPermitted === false,
      "the finished idle",
    );
    assert.equal(cleared.cancelPending, false);
    const row = await waitForOverviewRow<Row>(session.client, session.chatId, "Researcher", r => r.workStateTag === "idle", "the idle row", from);
    assert.equal(row.stateLabel, "Idle · finished", "an ordinary finish is never reported as a cancellation");
  });

  it("never authorizes a non-plain or absent grant and answers stale with zero sends", async function () {
    this.timeout(120_000);
    assert.equal(session.client.ws.readyState, session.client.ws.OPEN, "the client socket is open");
    for (const mode of ["array", "string", "boolean", "none", "absent"]) {
      await prompt(`child:grant:${mode}`, `child-grant:${mode}`);
      const childId = await announcedChild("Researcher");
      const from = await selectChild(childId);
      await delay(200); // let any child-facts patch land
      const frames = childFactsFrames(session.client, childId, from);
      assert.ok(frames.length > 0, `${mode}: the displayed child is patched from host facts`);
      assert.ok(
        frames.every(facts => facts.cancelPermitted !== true),
        `${mode}: a non-plain grant never permits cancel (frames: ${JSON.stringify(frames.map(f => f.cancelPermitted))})`,
      );

      const noticeFrom = session.client.frames.length;
      const markerCount = cancelLines(await markers(), RESEARCHER_SESSION).length;
      cancel(childId);
      await session.client.waitFor(frame => frame.t === "notice", `${mode} stale notice`, noticeFrom);
      assert.ok(noticeTexts(session.client, noticeFrom).includes(messageText("child.stale-action")), `${mode}: the stale-action sentence`);
      await delay(200);
      assert.equal(cancelLines(await markers(), RESEARCHER_SESSION).length, markerCount, `${mode}: zero sends`);
      await returnToRoot();
    }
  });

  it("refuses a forged child cancel with zero sends and no frame", async function () {
    this.timeout(120_000);
    assert.equal(session.client.ws.readyState, session.client.ws.OPEN, "the client socket is open");
    await prompt("child:hold", "child-announced:Researcher", false);
    const childId = await announcedChild("Researcher");
    const from = await selectChild(childId);
    await waitForFacts(session.client, childId, facts => facts.cancelPermitted === true, "the cancel grant", from);
    const before = cancelLines(await markers(), RESEARCHER_SESSION).length;
    const framesFrom = session.client.frames.length;

    cancel("child-not-announced"); // unknown child
    cancel(childId, { extra: true }); // an extra key is never part of this command's shape
    send("child/cancel-work"); // no childId at all
    await returnToRoot();
    send("child/cancel-work", { childId }); // outside the chat-surface view
    await delay(400);

    assert.equal(cancelLines(await markers(), RESEARCHER_SESSION).length, before, "a forged cancel never reaches the agent");
    assert.deepEqual(noticeTexts(session.client, framesFrom), [], "a refused envelope answers with no frame");
  });

  it("cancelling an ancestor never cancels its descendant and the descendant keeps its grant", async function () {
    this.timeout(120_000);
    assert.equal(session.client.ws.readyState, session.client.ws.OPEN, "the client socket is open");
    await prompt("child:nested:hold", "child-announced:Reader", false);
    const researcherId = await announcedChild("Researcher");
    const readerId = await announcedChild("Reader");
    const from = await selectChild(researcherId);
    await waitForFacts(session.client, researcherId, facts => facts.cancelPermitted === true, "the ancestor grant", from);

    cancel(researcherId);
    await waitMarker(current => cancelLines(current, RESEARCHER_SESSION).length === 1, "one ancestor cancel");
    await waitForFacts(
      session.client,
      researcherId,
      facts => facts.cancelPending === false && facts.cancelPermitted === false,
      "the ancestor cancelled idle",
    );
    await delay(400);

    assert.equal(cancelLines(await markers(), READER_SESSION).length, 0, "no speculative descendant send");
    const reader = await waitForOverviewRow<Row>(session.client, session.chatId, "Reader", row => row.workStateTag === "running", "Reader still running", from);
    assert.equal(reader.cancelPermitted, true, "the descendant grant is unchanged");
    // The descendant's own cancel is still one authorized activation.
    await returnToRoot();
    const readerFrom = await selectChild(readerId);
    await waitForFacts(session.client, readerId, facts => facts.cancelPermitted === true, "the descendant grant", readerFrom);
    cancel(readerId);
    await waitMarker(current => cancelLines(current, READER_SESSION).length === 1, "one descendant cancel");
  });

  it("re-authorizes a new observed work episode with a fresh grant", async function () {
    this.timeout(120_000);
    assert.equal(session.client.ws.readyState, session.client.ws.OPEN, "the client socket is open");
    await prompt("child:episode", "child-announced:Researcher", false);
    const childId = await announcedChild("Researcher");
    const from = await selectChild(childId);
    await waitForFacts(session.client, childId, facts => facts.cancelPermitted === true, "the first grant", from);

    cancel(childId);
    await waitMarker(current => cancelLines(current, RESEARCHER_SESSION).length === 1, "the first episode cancel");
    await waitMarker(current => current.includes("child-episode:1"), "the first cancelled idle");
    await waitForFacts(session.client, childId, facts => facts.cancelPermitted === false, "the idle clears the grant", from);

    await waitMarker(current => current.includes("child-episode:2"), "the second episode");
    await waitForFacts(session.client, childId, facts => facts.cancelPermitted === true, "the fresh grant", from);
    cancel(childId);
    const lines = await waitMarker(
      current => cancelLines(current, RESEARCHER_SESSION).length === 2,
      "the second episode cancel",
    );
    assert.equal(cancelLines(lines, RESEARCHER_SESSION).length, 2, "exactly one send per observed episode");
  });

  it("settles the pending child request once when the root is closed and leaves other roots usable", async function () {
    this.timeout(120_000);
    assert.equal(session.client.ws.readyState, session.client.ws.OPEN, "the client socket is open");
    await prompt("child:request", "child-request:Researcher", false);
    const childId = await announcedChild("Researcher");
    const from = session.client.frames.length;
    await selectChild(childId);
    await session.client.waitFor(
      frame => frame.t === "interactions" && (frame.interactions as { childId?: string }[] | undefined)
        ?.some(card => card.childId === childId) === true,
      "the child request card",
      from,
    );

    await returnToRoot();
    const closeFrom = session.client.frames.length;
    send("overview/close-request");
    const decision = await session.client.waitFor(
      frame => frame.t === "stop/decision" || (frame.t === "stop/stopped" && frame.chatId === session.chatId),
      "stop decision or direct close",
      closeFrom,
    );
    if (decision.t === "stop/decision") send("overview/close-confirm");
    await session.client.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === session.chatId, "the closed root", closeFrom);

    // The browser host terminates an agent that does not advertise session/close,
    // so the agent-side outcome line is not observable here; the settle-once
    // path is the shipped one (test/subagents/cancellation.test.ts,
    // recovery.test.ts). This connection proves it: the card is gone from every
    // frame after the close and the root is retired exactly once.
    await delay(500);
    const cardsAfterClose = session.client.frames
      .filter((frame, index) => index >= closeFrom && frame.t === "interactions")
      .flatMap(frame => (frame.interactions as { childId?: string }[] | undefined) ?? [])
      .filter(card => card.childId === childId);
    assert.deepEqual(cardsAfterClose, [], "the retired child request is settled once and never reappears");
    assert.equal(
      session.client.frames.filter((frame, index) => index >= closeFrom && frame.t === "stop/stopped" && frame.chatId === session.chatId).length,
      1,
      "the root closes exactly once",
    );
    assert.ok(
      !cardRows(session.client, session.chatId, closeFrom).some(card => card.chatId === session.chatId),
      "the closed root leaves the overview",
    );

    // Another root in the same project still answers a prompt. This connection
    // already accepted the agent definition's consent, so the second launch may skip the
    // consent card and present the chat directly.
    assert.equal(typeof session.server.project.projectId, "string", "the fixture selected a project");
    const launchFrom = session.client.frames.length;
    session.client.send({ command: "welcome/click", projectId: projectId(), name: "subagent" });
    const second = await session.client.waitFor(
      frame => frame.t === "view" && (frame.view === "consent" || frame.view === "show-chat"),
      "the second launch",
      launchFrom,
    );
    let secondChatId = String(second.chatId ?? "");
    if (second.view === "consent") {
      const acceptedFrom = session.client.frames.length;
      session.client.send({ command: "consent/accept", projectId: projectId(), chatId: secondChatId });
      const chat = await session.client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat",
        "the second root",
        acceptedFrom,
      );
      secondChatId = String(chat.chatId);
    }
    await session.client.waitFor(
      frame => frame.t === "turn" && frame.chatId === secondChatId && frame.ready === true,
      "the second root ready",
      launchFrom,
    );
    session.client.send({ command: "chat/send", projectId: projectId(), chatId: secondChatId, text: "hello again" });
    await session.server.waitForChildMarker(
      current => current.filter(line => line === "prompt-start:hello again").length === 1,
      "the second root prompt",
    );
  });
});
