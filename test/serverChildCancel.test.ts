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
  startReadyChild,
  type ChildClient,
  type ChildFrame,
  type ChildServer,
  announcedChildId,
  promptAndAwaitMarker,
  overviewRows as sharedOverviewRows,
  waitForOverviewRow,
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

/** The latest overview snapshot's rows for one root (an empty overview frame
 * is never the answer — the first publish precedes the child announcement). */
const overviewRows = (client: ChildClient, chatId: string, from = 0): Row[] => sharedOverviewRows<Row>(client, chatId, from);

const waitForRow = (
  client: ChildClient,
  chatId: string,
  title: string,
  predicate: (row: Row) => boolean,
  label: string,
  from = 0,
  timeoutMs = 30_000,
): Promise<Row> => waitForOverviewRow<Row>(client, chatId, title, predicate, label, from, timeoutMs);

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

function noticeTexts(client: ChildClient, from = 0): string[] {
  return client.frames
    .filter((frame, index) => index >= from && frame.t === "notice")
    .map(frame => String(frame.text ?? ""));
}

describe("phase 56 child cancel (real server, real agent)", () => {
  let server: ChildServer | undefined;
  let client: ChildClient | undefined;
  let chatId = "";

  const projectId = (): string => {
    assert.ok(server !== undefined);
    return server.project.projectId;
  };

  const send = (command: string, extra: Record<string, unknown> = {}): void => {
    assert.ok(client !== undefined);
    client.send({ command, projectId: projectId(), chatId, ...extra });
  };

  const markers = async (): Promise<string[]> => {
    assert.ok(server !== undefined);
    return server.childMarkerLines();
  };

  const waitMarker = async (predicate: (lines: string[]) => boolean, label: string): Promise<string[]> => {
    assert.ok(server !== undefined);
    await server.waitForChildMarker(predicate, label);
    return server.childMarkerLines();
  };

  /** One root prompt. `settle` waits for the root turn to go ready again — a
   * held child keeps the root turn in flight, so its cases pass false. */
  const prompt = async (text: string, marker: string, settle = true): Promise<void> => {
    assert.ok(server !== undefined && client !== undefined);
    await promptAndAwaitMarker(server, client, send, text, marker, settle);
  };

  const announcedChild = async (title: string, from = 0): Promise<string> => {
    assert.ok(client !== undefined);
    return announcedChildId(client, chatId, title, from, 30_000);
  };

  /** Display a child; returns the frame index the child view was installed at. */
  const selectChild = async (childId: string): Promise<number> => {
    assert.ok(client !== undefined);
    const from = client.frames.length;
    send("child/select", { childId });
    await client.waitFor(
      frame => frame.t === "view" && frame.view === "show-child" && frame.childId === childId,
      `show-child ${childId}`,
      from,
    );
    return from;
  };

  const returnToRoot = async (): Promise<void> => {
    assert.ok(client !== undefined);
    const from = client.frames.length;
    send("child/select");
    await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "root view", from);
  };

  const cancel = (childId: string, extra: Record<string, unknown> = {}): void => {
    send("child/cancel-work", { childId, ...extra });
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

  it("sends exactly one child cancel, keeps pending until the cancelled idle and reports the outcome", async function () {
    this.timeout(120_000);
    assert.ok(client !== undefined);
    await prompt("child:hold", "child-announced:Researcher", false);
    const childId = await announcedChild("Researcher");
    const from = await selectChild(childId);

    const granted = await waitForFacts(client, childId, facts => facts.cancelPermitted === true, "the cancel grant", from);
    assert.equal(granted.cancelPending, false, "nothing is pending before an activation");

    cancel(childId);
    const lines = await waitMarker(
      current => cancelLines(current, RESEARCHER_SESSION).length === 1,
      "one child session cancel",
    );
    const pending = await waitForFacts(client, childId, facts => facts.cancelPending === true, "the pending flag", from);
    assert.equal(pending.cancelPermitted, true, "the grant survives while the request is pending");

    // A repeated activation and a double click are inert: same pending state, no send.
    cancel(childId);
    cancel(childId);
    await delay(400);
    assert.equal(cancelLines(await markers(), RESEARCHER_SESSION).length, 1, "no second send for one episode");
    assert.ok(
      childFactsFrames(client, childId, from).some(facts => facts.cancelPending === true),
      "the one armed request is the only pending fact",
    );

    // The child's own cancelled idle is the only outcome evidence.
    const cleared = await waitForFacts(
      client,
      childId,
      facts => facts.cancelPending === false && facts.cancelPermitted === false,
      "the cancelled idle",
    );
    assert.equal(cleared.cancelPending, false);
    const row = await waitForRow(client, chatId, "Researcher", r => r.workStateTag === "idle", "the idle row", from);
    assert.equal(row.stateLabel, "Idle · cancelled", "the reported cancellation is the row's label");
    assert.equal(cancelLines(lines, RESEARCHER_SESSION).length, 1);
  });

  it("clears pending on an ordinary idle and never claims a cancellation", async function () {
    this.timeout(120_000);
    assert.ok(client !== undefined);
    await prompt("child:hold:end", "child-announced:Researcher", false);
    const childId = await announcedChild("Researcher");
    const from = await selectChild(childId);
    await waitForFacts(client, childId, facts => facts.cancelPermitted === true, "the cancel grant", from);

    cancel(childId);
    await waitMarker(current => cancelLines(current, RESEARCHER_SESSION).length === 1, "one child session cancel");
    const cleared = await waitForFacts(
      client,
      childId,
      facts => facts.cancelPending === false && facts.cancelPermitted === false,
      "the finished idle",
    );
    assert.equal(cleared.cancelPending, false);
    const row = await waitForRow(client, chatId, "Researcher", r => r.workStateTag === "idle", "the idle row", from);
    assert.equal(row.stateLabel, "Idle · finished", "an ordinary finish is never reported as a cancellation");
  });

  it("never authorizes a non-plain or absent grant and answers stale with zero sends", async function () {
    this.timeout(120_000);
    assert.ok(client !== undefined);
    for (const mode of ["array", "string", "boolean", "none", "absent"]) {
      await prompt(`child:grant:${mode}`, `child-grant:${mode}`);
      const childId = await announcedChild("Researcher");
      const from = await selectChild(childId);
      await delay(200); // let any child-facts patch land
      const frames = childFactsFrames(client, childId, from);
      assert.ok(frames.length > 0, `${mode}: the displayed child is patched from host facts`);
      assert.ok(
        frames.every(facts => facts.cancelPermitted !== true),
        `${mode}: a non-plain grant never permits cancel (frames: ${JSON.stringify(frames.map(f => f.cancelPermitted))})`,
      );

      const noticeFrom = client.frames.length;
      const markerCount = cancelLines(await markers(), RESEARCHER_SESSION).length;
      cancel(childId);
      await client.waitFor(frame => frame.t === "notice", `${mode} stale notice`, noticeFrom);
      assert.ok(noticeTexts(client, noticeFrom).includes(messageText("child.stale-action")), `${mode}: the stale-action sentence`);
      await delay(200);
      assert.equal(cancelLines(await markers(), RESEARCHER_SESSION).length, markerCount, `${mode}: zero sends`);
      await returnToRoot();
    }
  });

  it("refuses a forged child cancel with zero sends and no frame", async function () {
    this.timeout(120_000);
    assert.ok(client !== undefined);
    await prompt("child:hold", "child-announced:Researcher", false);
    const childId = await announcedChild("Researcher");
    const from = await selectChild(childId);
    await waitForFacts(client, childId, facts => facts.cancelPermitted === true, "the cancel grant", from);
    const before = cancelLines(await markers(), RESEARCHER_SESSION).length;
    const framesFrom = client.frames.length;

    cancel("child-not-announced"); // unknown child
    cancel(childId, { extra: true }); // an extra key is never part of this command's shape
    send("child/cancel-work"); // no childId at all
    await returnToRoot();
    send("child/cancel-work", { childId }); // outside the chat-surface view
    await delay(400);

    assert.equal(cancelLines(await markers(), RESEARCHER_SESSION).length, before, "a forged cancel never reaches the agent");
    assert.deepEqual(noticeTexts(client, framesFrom), [], "a refused envelope answers with no frame");
  });

  it("cancelling an ancestor never cancels its descendant and the descendant keeps its grant", async function () {
    this.timeout(120_000);
    assert.ok(client !== undefined);
    await prompt("child:nested:hold", "child-announced:Reader", false);
    const researcherId = await announcedChild("Researcher");
    const readerId = await announcedChild("Reader");
    const from = await selectChild(researcherId);
    await waitForFacts(client, researcherId, facts => facts.cancelPermitted === true, "the ancestor grant", from);

    cancel(researcherId);
    await waitMarker(current => cancelLines(current, RESEARCHER_SESSION).length === 1, "one ancestor cancel");
    await waitForFacts(
      client,
      researcherId,
      facts => facts.cancelPending === false && facts.cancelPermitted === false,
      "the ancestor cancelled idle",
    );
    await delay(400);

    assert.equal(cancelLines(await markers(), READER_SESSION).length, 0, "no speculative descendant send");
    const reader = await waitForRow(client, chatId, "Reader", row => row.workStateTag === "running", "Reader still running", from);
    assert.equal(reader.cancelPermitted, true, "the descendant grant is unchanged");
    // The descendant's own cancel is still one authorized activation.
    await returnToRoot();
    const readerFrom = await selectChild(readerId);
    await waitForFacts(client, readerId, facts => facts.cancelPermitted === true, "the descendant grant", readerFrom);
    cancel(readerId);
    await waitMarker(current => cancelLines(current, READER_SESSION).length === 1, "one descendant cancel");
  });

  it("re-authorizes a new observed work episode with a fresh grant", async function () {
    this.timeout(120_000);
    assert.ok(client !== undefined);
    await prompt("child:episode", "child-announced:Researcher", false);
    const childId = await announcedChild("Researcher");
    const from = await selectChild(childId);
    await waitForFacts(client, childId, facts => facts.cancelPermitted === true, "the first grant", from);

    cancel(childId);
    await waitMarker(current => cancelLines(current, RESEARCHER_SESSION).length === 1, "the first episode cancel");
    await waitMarker(current => current.includes("child-episode:1"), "the first cancelled idle");
    await waitForFacts(client, childId, facts => facts.cancelPermitted === false, "the idle clears the grant", from);

    await waitMarker(current => current.includes("child-episode:2"), "the second episode");
    await waitForFacts(client, childId, facts => facts.cancelPermitted === true, "the fresh grant", from);
    cancel(childId);
    const lines = await waitMarker(
      current => cancelLines(current, RESEARCHER_SESSION).length === 2,
      "the second episode cancel",
    );
    assert.equal(cancelLines(lines, RESEARCHER_SESSION).length, 2, "exactly one send per observed episode");
  });

  it("settles the pending child request once when the root is closed and leaves other roots usable", async function () {
    this.timeout(120_000);
    assert.ok(client !== undefined);
    await prompt("child:request", "child-request:Researcher", false);
    const childId = await announcedChild("Researcher");
    const from = client.frames.length;
    await selectChild(childId);
    await client.waitFor(
      frame => frame.t === "interactions" && (frame.interactions as { childId?: string }[] | undefined)
        ?.some(card => card.childId === childId) === true,
      "the child request card",
      from,
    );

    await returnToRoot();
    const closeFrom = client.frames.length;
    send("overview/close-request");
    const decision = await client.waitFor(
      frame => frame.t === "stop/decision" || (frame.t === "stop/stopped" && frame.chatId === chatId),
      "stop decision or direct close",
      closeFrom,
    );
    if (decision.t === "stop/decision") send("overview/close-confirm");
    await client.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === chatId, "the closed root", closeFrom);

    // The browser host terminates an agent that does not advertise session/close,
    // so the agent-side outcome line is not observable here; the settle-once
    // path is the shipped one (test/subagents/cancellation.test.ts,
    // recovery.test.ts). This connection proves it: the card is gone from every
    // frame after the close and the root is retired exactly once.
    await delay(500);
    const cardsAfterClose = client.frames
      .filter((frame, index) => index >= closeFrom && frame.t === "interactions")
      .flatMap(frame => (frame.interactions as { childId?: string }[] | undefined) ?? [])
      .filter(card => card.childId === childId);
    assert.deepEqual(cardsAfterClose, [], "the retired child request is settled once and never reappears");
    assert.equal(
      client.frames.filter((frame, index) => index >= closeFrom && frame.t === "stop/stopped" && frame.chatId === chatId).length,
      1,
      "the root closes exactly once",
    );
    assert.ok(
      !cardRows(client, chatId, closeFrom).some(card => card.chatId === chatId),
      "the closed root leaves the overview",
    );

    // Another root in the same project still answers a prompt. This connection
    // already accepted the agent definition's consent, so the second launch may skip the
    // consent card and present the chat directly.
    assert.ok(server !== undefined);
    const launchFrom = client.frames.length;
    client.send({ command: "welcome/click", projectId: projectId(), name: "subagent" });
    const second = await client.waitFor(
      frame => frame.t === "view" && (frame.view === "consent" || frame.view === "show-chat"),
      "the second launch",
      launchFrom,
    );
    let secondChatId = String(second.chatId ?? "");
    if (second.view === "consent") {
      const acceptedFrom = client.frames.length;
      client.send({ command: "consent/accept", projectId: projectId(), chatId: secondChatId });
      const chat = await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat",
        "the second root",
        acceptedFrom,
      );
      secondChatId = String(chat.chatId);
    }
    await client.waitFor(
      frame => frame.t === "turn" && frame.chatId === secondChatId && frame.ready === true,
      "the second root ready",
      launchFrom,
    );
    client.send({ command: "chat/send", projectId: projectId(), chatId: secondChatId, text: "hello again" });
    await server.waitForChildMarker(
      current => current.filter(line => line === "prompt-start:hello again").length === 1,
      "the second root prompt",
    );
  });

  it("keeps the cancellation failure sentence available for a failed send", () => {
    // The send-failure mapping itself is covered deterministically in
    // test/childCancelAuthority.test.ts; this asserts the one exported
    // sentence the failure path must quote verbatim.
    assert.equal(
      messageText("child.cancel-send-failed"),
      "Could not request cancellation. No outcome was reported; you can try again while work is still active.",
    );
  });
});
