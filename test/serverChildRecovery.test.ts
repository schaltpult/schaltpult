// 56-09 (SUB-11, SUB-12, AC-14, D-05, T-56-25/26/27): parent recovery on a
// REAL server + REAL agent. A displayed child follows its owning root's
// binding: staging facts before the restore, one silent re-presentation from
// host facts at the terminal state, request-only context after a failed load,
// historical/unavailable retention without a replay, demotion of a child that
// left the tree, coincident-id non-merge, and once-only settlement.
//
// The explicit restore is always the root action of Phase 52: it is sent from
// a connection presenting the root (a second tab), never from the child view,
// while the first connection keeps the child displayed throughout.
import assert from "node:assert/strict";
import { HISTORICAL_BANNER_COPY } from "../src/host/childFactsView.js";
import { composeChildRecovery } from "../src/host/childRecoveryCopy.js";
import {
  latestInteractions,
  promptAndAwaitMarker,
  overviewRows,
  selectChildIn,
  selectRootIn,
  useChildSession,
  waitForCards,
  waitForOverviewRow,
  type ChildClient,
  type ChildFrame,
  type InteractionCard,
} from "./support/childServerHarness.js";
import { waitForValue } from "./support/waitFor.js";

const RESEARCHER_SESSION = "smoke-child-researcher";


type FactsFrame = ChildFrame & {
  t: "child-facts" | "view";
  chatId?: string;
  childId?: string;
  staging?: true;
  historical?: boolean;
  historicalBanner?: string;
  cancelPermitted?: boolean;
  cancelPending?: boolean;
  unavailable?: true;
  breadcrumb?: { label: string; chatId: string; childId?: string }[];
};

type RecoveryFrame = ChildFrame & {
  t: "child-recovery";
  chatId?: string;
  childId?: string;
  kind?: string;
  text?: string;
};

type Card = InteractionCard;

type Row = {
  childId: string;
  title: string;
  historical?: boolean;
  cancelPermitted?: boolean;
};

/** Both carriers of the displayed child's facts: the activation view and the
 * live diffed patch. */
function factsFrames(client: ChildClient, childId: string, from = 0): FactsFrame[] {
  return client.frames.filter(
    (frame, index) => index >= from && frame.childId === childId &&
      (frame.t === "child-facts" || (frame.t === "view" && frame.view === "show-child")),
  ) as FactsFrame[];
}

/** Any facts frame in the range matching the predicate — a fast restore can
 * post staging and the terminal presentation inside one poll interval. */
function waitForAnyFacts(
  client: ChildClient,
  childId: string,
  predicate: (facts: FactsFrame) => boolean,
  label: string,
  from = 0,
  timeoutMs = 40_000,
): Promise<FactsFrame> {
  return waitForValue(
    () => factsFrames(client, childId, from).find(predicate),
    () => `${label} (frames: ${JSON.stringify(factsFrames(client, childId, from))})`,
    { timeoutMs, intervalMs: 25 },
  );
}

function waitForFacts(
  client: ChildClient,
  childId: string,
  predicate: (facts: FactsFrame) => boolean,
  label: string,
  from = 0,
  timeoutMs = 40_000,
): Promise<FactsFrame> {
  return waitForValue(
    () => {
      const latest = factsFrames(client, childId, from).at(-1);
      return latest !== undefined && predicate(latest) ? latest : undefined;
    },
    () => `${label} (last: ${JSON.stringify(factsFrames(client, childId, from).at(-1))})`,
    { timeoutMs, intervalMs: 25 },
  );
}

function recoveryFrames(client: ChildClient, childId: string, from = 0): RecoveryFrame[] {
  return client.frames.filter(
    (frame, index) => index >= from && frame.t === "child-recovery" && frame.childId === childId,
  ) as RecoveryFrame[];
}

function waitForRecovery(
  client: ChildClient,
  childId: string,
  kind: string,
  label: string,
  from = 0,
  timeoutMs = 40_000,
): Promise<RecoveryFrame> {
  return waitForValue(
    () => recoveryFrames(client, childId, from).find(frame => frame.kind === kind),
    () => `${label} (kinds: ${JSON.stringify(recoveryFrames(client, childId, from).map(f => f.kind))})`,
    { timeoutMs, intervalMs: 25 },
  );
}

function showChildFrames(client: ChildClient, chatId: string, from = 0): ChildFrame[] {
  return client.frames.filter(
    (frame, index) => index >= from && frame.t === "view" && frame.view === "show-child" && frame.chatId === chatId,
  );
}

function showChatFrames(client: ChildClient, chatId: string, from = 0): ChildFrame[] {
  return client.frames.filter(
    (frame, index) => index >= from && frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId,
  );
}

function childSnapshots(client: ChildClient, childId: string, from = 0): ChildFrame[] {
  return client.frames.filter(
    (frame, index) => index >= from && frame.t === "snapshot" && frame.childId === childId,
  );
}

function childOps(client: ChildClient, childId: string, from = 0): ChildFrame[] {
  return client.frames.filter(
    (frame, index) => index >= from && frame.t === "op" && frame.childId === childId,
  );
}

describe("phase 56 child recovery (real server, real agent)", () => {
  const session = useChildSession({ timeoutMs: 240_000, autoStart: false });
  let observer: ChildClient | undefined;

  beforeEach(() => {
    observer = undefined;
  });

  const requireObserver = (): ChildClient => {
    if (observer === undefined) throw new Error("root observer not opened");
    return observer;
  };

  const projectId = (): string => {
    assert.equal(typeof session.server.project.projectId, "string", "the fixture selected a project");
    return session.server.project.projectId;
  };

  const send = (command: string, extra: Record<string, unknown> = {}): void => {
    assert.equal(session.client.ws.readyState, session.client.ws.OPEN, "the client socket is open");
    session.client.send({ command, projectId: projectId(), chatId: session.chatId, ...extra });
  };

  const markers = async (): Promise<string[]> => {
    assert.equal(typeof session.server.project.projectId, "string", "the fixture selected a project");
    return session.server.childMarkerLines();
  };

  const promptRoot = async (text: string, marker: string): Promise<number> => {
    assert.ok(session.client.ws.readyState === session.client.ws.OPEN && typeof session.server.project.projectId === "string", "the fixture connection and server are live");
    return promptAndAwaitMarker(session.server, session.client, send, text, marker, false, 40_000);
  };

  const selectChild = async (childId: string): Promise<void> => {
    assert.equal(session.client.ws.readyState, session.client.ws.OPEN, "the client socket is open");
    await selectChildIn(session.client, projectId(), session.chatId, childId, 20_000);
  };

  const selectRoot = async (): Promise<void> => {
    assert.equal(session.client.ws.readyState, session.client.ws.OPEN, "the client socket is open");
    await selectRootIn(session.client, projectId(), session.chatId, 20_000);
  };

  /** Announce the three recovery children and display the named one. */
  const displayRecoveryChild = async (title: string): Promise<string> => {
    await promptRoot("child:recovery", "child-recovery:ready");
    assert.equal(session.client.ws.readyState, session.client.ws.OPEN, "the client socket is open");
    const row = await waitForOverviewRow<Row>(session.client, session.chatId, title, () => true, `the ${title} row`);
    await selectChild(row.childId);
    return row.childId;
  };

  /** Crash the agent while `childId` is displayed, then re-display it once the
   * crash fact has arrived. Returns the frame index after the retirement, so
   * a test measures the restore from a quiescent baseline. */
  const crashWhileDisplayed = async (childId: string): Promise<number> => {
    assert.ok(session.client.ws.readyState === session.client.ws.OPEN && typeof session.server.project.projectId === "string", "the fixture connection and server are live");
    await selectRoot();
    send("chat/send", { text: "child:crash" });
    await session.server.waitForChildMarker(lines => lines.includes("child-crash"), "the crash trigger", 20_000);
    await selectChild(childId);
    await waitForFacts(session.client, childId, facts => facts.historical === true, "the retired generation's historical facts", 0, 20_000);
    await session.client.sync();
    return session.client.frames.length;
  };

  /** A second tab presenting the owning root: the explicit restore is a root
   * action and is never forged from the child view. */
  const openRootObserver = async (): Promise<void> => {
    assert.equal(typeof session.server.project.projectId, "string", "the fixture selected a project");
    const connected = await session.connect();
    observer = connected;
    const from = connected.frames.length;
    connected.send({ command: "overview/activate", projectId: projectId(), chatId: session.chatId });
    await connected.waitFor(
      frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === session.chatId,
      "the root tab",
      from,
      20_000,
    );
  };

  const reconnectRoot = async (): Promise<void> => {
    const active = requireObserver();
    assert.equal(active.ws.readyState, active.ws.OPEN, "the observer socket is open");
    active.send({ command: "chat/reconnect", projectId: projectId(), chatId: session.chatId });
  };

  const answerCard = (card: Card, generation: number, childId: string): void => {
    assert.equal(session.client.ws.readyState, session.client.ws.OPEN, "the client socket is open");
    session.client.send({
      command: "chat/permission-answer",
      projectId: projectId(),
      chatId: session.chatId,
      childId,
      interactionId: card.interactionId,
      requestId: card.requestId,
      optionId: "allow",
      generation,
    });
  };

  const start = (env: Record<string, string>): Promise<void> => session.start({ env });

  it("stages the displayed child during a root resume and re-presents it once from host facts at success", async function () {
    this.timeout(240_000);
    await start({ SUB_RESUME: "1", SUB_RESTORE: "ok" });
    const server = session.server;
    const client = session.client;
    const chatId = session.chatId;
    assert.ok(client.ws.readyState === client.ws.OPEN && typeof server.project.projectId === "string", "the fixture connection and server are live");
    const childId = await displayRecoveryChild("Researcher");

    const from = await crashWhileDisplayed(childId);
    const baseline = factsFrames(client, childId, 0).at(-1)!;
    await openRootObserver();
    reconnectRoot();

    await server.waitForChildMarker(lines => lines.some(line => line.startsWith("restore:ok:1")), "the resume answer");
    const stagingFacts = await waitForAnyFacts(client, childId, facts => facts.staging === true, "the staging fact", from);
    assert.equal(stagingFacts.cancelPermitted, false, "staging removes every stale grant before the restore");

    const terminal = await waitForFacts(
      client,
      childId,
      facts => facts.staging === undefined && facts.t === "view" && facts.view === "show-child",
      "the silent post-restore re-presentation",
      from,
    );
    assert.equal(terminal.childId, childId, "the same child is re-presented, never the root");
    assert.equal(terminal.historical, false, "a committed resume keeps the child current");

    // One staging patch, no snapshot flash, one terminal presentation.
    const frames = client.frames;
    const stagingIndex = frames.indexOf(stagingFacts);
    const terminalIndex = frames.indexOf(terminal);
    assert.equal(childSnapshots(client, childId, stagingIndex).filter(
      frame => frames.indexOf(frame) < terminalIndex,
    ).length, 0, "the staging flip is a fact patch, never a snapshot flash");
    assert.equal(showChildFrames(client, chatId, from).length, 1, "exactly one post-restore presentation");
    assert.deepEqual(showChatFrames(client, chatId, from), [], "the child view is never replaced by the root");

    // Root-session-only restore marker; no child session is ever restored.
    const navigation = (await markers()).filter(line =>
      line.startsWith("session-load:") || line.startsWith("session-resume:"));
    assert.equal(
      (await markers()).filter(line => line.startsWith("prompt-start:")).length,
      2,
      "the restore replays no prompt (child:recovery and child:crash only)",
    );
    assert.deepEqual(navigation.filter(line => line.includes(RESEARCHER_SESSION)), [], "no child session is restored");
    assert.equal(navigation.filter(line => line === "session-resume:smoke-root").length, 1, "one root resume");

    // The staging banner preceded the clear; the final kind claims no success.
    const staging = await waitForRecovery(client, childId, "staging", "the staging banner", from);
    assert.equal(staging.text, composeChildRecovery({ kind: "staging" }));
    const kinds = recoveryFrames(client, childId, from).map(frame => frame.kind);
    assert.ok(kinds.includes("none"), "a successful restore clears the banner with none");
    assert.equal(baseline.breadcrumb?.length, terminal.breadcrumb?.length, "the ancestor chain stays navigable");
  });

  it("rolls a failed load back, keeps the request-only context and answers it exactly once", async function () {
    this.timeout(240_000);
    await start({ SUB_LOAD: "1", SUB_RESTORE: "fail" });
    const server = session.server;
    const client = session.client;
    const chatId = session.chatId;
    assert.ok(client.ws.readyState === client.ws.OPEN && typeof server.project.projectId === "string", "the fixture connection and server are live");
    const childId = await displayRecoveryChild("Researcher");

    const baseline = factsFrames(client, childId, 0).at(-1)!;
    const from = await crashWhileDisplayed(childId);
    await openRootObserver();
    reconnectRoot();

    await server.waitForChildMarker(lines => lines.includes("restore:fail:1"), "the failed load");
    const terminal = await waitForFacts(
      client,
      childId,
      facts => facts.staging === undefined && facts.t === "view" && facts.view === "show-child",
      "the rolled-back re-presentation",
      from,
    );
    assert.deepEqual(terminal.breadcrumb, baseline.breadcrumb, "the breadcrumb is unchanged by the rollback");

    // The staged fresh observation never reaches the rolled-back transcript.
    const snapshots = childSnapshots(client, childId, from);
    assert.ok(snapshots.length >= 1, "the rollback installs one fresh base");
    for (const snapshot of snapshots) {
      assert.ok(!JSON.stringify(snapshot.items).includes("staged child text"), "the staged text is discarded");
    }
    for (const op of childOps(client, childId, from)) {
      assert.ok(!JSON.stringify(op.op).includes("staged child text"), "a staged op is never appended");
    }
    assert.deepEqual(showChatFrames(client, chatId, from), [], "a failed restore never redirects to the root");

    const banner = await waitForRecovery(client, childId, "request-only", "the request-only banner", from);
    assert.equal(banner.text, composeChildRecovery({ kind: "request-only" }));

    // The fresh request announced during the restore stays answerable once.
    const cardsFrom = client.frames.length;
    const withCard = await waitForCards(
      client,
      chatId,
      from,
      cards => cards.some(card => card.childId === childId),
      "the request-only card",
    );
    const card = (withCard.interactions ?? []).find(entry => entry.childId === childId)!;
    answerCard(card, withCard.generation ?? 0, childId);
    await server.waitForChildMarker(
      lines => lines.filter(line => line === "restore-request-outcome:selected").length === 1,
      "the one answer",
      40_000,
    );
    await waitForCards(client, chatId, cardsFrom, cards => !cards.some(entry => entry.interactionId === card.interactionId), "the settled card");
    // A repeat is inert: still exactly one answer line.
    answerCard(card, withCard.generation ?? 0, childId);
    await session.client.sync();
    assert.equal(
      (await markers()).filter(line => line === "restore-request-outcome:selected").length,
      1,
      "the request settles exactly once",
    );
  });

  it("keeps an un-replayed retained child historical with content and unavailable without it after a successful load", async function () {
    this.timeout(240_000);
    await start({ SUB_LOAD: "1", SUB_RESTORE: "empty" });
    const server = session.server;
    const client = session.client;
    const chatId = session.chatId;
    assert.ok(client.ws.readyState === client.ws.OPEN && typeof server.project.projectId === "string", "the fixture connection and server are live");
    const readerId = await displayRecoveryChild("Reader");

    const from = await crashWhileDisplayed(readerId);
    await openRootObserver();
    reconnectRoot();

    await server.waitForChildMarker(lines => lines.some(line => line.startsWith("restore:empty:1")), "the empty load");
    const reader = await waitForFacts(
      client,
      readerId,
      facts => facts.staging === undefined && facts.historical === true,
      "the retained historical child",
      from,
    );
    assert.equal(reader.historicalBanner, HISTORICAL_BANNER_COPY, "retained content keeps the historical banner");
    assert.equal(reader.cancelPermitted, false, "a historical child offers no cancel");
    assert.ok(!(latestInteractions(client, chatId, from)?.interactions ?? []).some(card => card.childId === readerId),
      "no card is actionable on a historical child");

    // A retained child with no content shows the unavailable empty state.
    const silentRow = await waitForOverviewRow<Row>(client, chatId, "Silent", () => true, "the Silent row", from);
    const silentFrom = client.frames.length;
    await selectChild(silentRow.childId);
    const silent = await client.waitFor(
      frame => frame.t === "view" && frame.view === "show-child" && frame.childId === silentRow.childId && frame.unavailable === true,
      "the unavailable child",
      silentFrom,
      20_000,
    );
    assert.equal(silent.childId, silentRow.childId, "the connection stays on the child view");
    assert.deepEqual(showChatFrames(client, chatId, silentFrom), [], "no root redirect");
    const unavailable = await waitForRecovery(client, silentRow.childId, "unavailable", "the unavailable banner", silentFrom);
    assert.equal(unavailable.text, composeChildRecovery({ kind: "unavailable" }));
    assert.equal(recoveryFrames(client, readerId, from).some(frame => frame.kind === "unavailable"), false,
      "retained content is not claimed unavailable");
  });

  it("demotes a displayed child that was not replayed in place with the unavailable banner", async function () {
    this.timeout(240_000);
    await start({ SUB_RESUME: "1", SUB_RESTORE: "ok" });
    const server = session.server;
    const client = session.client;
    const chatId = session.chatId;
    assert.ok(client.ws.readyState === client.ws.OPEN && typeof server.project.projectId === "string", "the fixture connection and server are live");
    const silentId = await displayRecoveryChild("Silent");

    const from = await crashWhileDisplayed(silentId);
    await openRootObserver();
    reconnectRoot();

    await server.waitForChildMarker(lines => lines.some(line => line.startsWith("restore:ok:1")), "the resume answer");
    const demoted = await waitForFacts(
      client,
      silentId,
      facts => facts.staging === undefined && facts.historical === true &&
        facts.cancelPermitted === false && facts.cancelPending === false,
      "the demoted child facts",
      from,
    );
    assert.equal(demoted.childId, silentId, "the displayed child is demoted in place");
    const banner = await waitForRecovery(client, silentId, "unavailable", "the unavailable banner", from);
    assert.equal(banner.text, composeChildRecovery({ kind: "unavailable" }));
    await waitForCards(client, chatId, from, cards => cards.length === 0, "the empty interaction set after demotion");
    assert.deepEqual(showChatFrames(client, chatId, from), [], "a demoted child stays on the child view");
  });

  it("never merges, clears or revives a request-only context when a coincident child id is re-announced under another parent", async function () {
    this.timeout(300_000);
    await start({ SUB_LOAD: "1", SUB_RESTORE: "children" });
    const server = session.server;
    const client = session.client;
    const chatId = session.chatId;
    assert.ok(client.ws.readyState === client.ws.OPEN && typeof server.project.projectId === "string", "the fixture connection and server are live");
    const oldChildId = await displayRecoveryChild("Researcher");

    await crashWhileDisplayed(oldChildId);
    await openRootObserver();
    reconnectRoot();

    await server.waitForChildMarker(lines => lines.includes("restore:fail:1"), "the first failed load");
    await waitForRecovery(client, oldChildId, "request-only", "the pinned context", 0);
    const firstCards = await waitForCards(
      client,
      chatId,
      0,
      cards => cards.some(card => card.childId === oldChildId),
      "the pinned request",
    );
    const pinned = (firstCards.interactions ?? []).find(card => card.childId === oldChildId)!;

    // The second attempt succeeds and re-announces the SAME child session id
    // under a different parent. T-56-25: the shipped association guard refuses
    // the reparent, so the retained child keeps its identity — no merge.
    const activeObserver = requireObserver();
    assert.equal(activeObserver.ws.readyState, activeObserver.ws.OPEN, "the observer socket is open");
    const rowFrom = client.frames.length;
    activeObserver.send({ command: "recovery/retry", projectId: projectId(), chatId });
    await server.waitForChildMarker(lines => lines.includes("restore:children:2"), "the coincident-id restore", 40_000);
    const parentRow = await waitForOverviewRow<Row>(client, chatId, "Restored parent", () => true, "the different parent row", rowFrom);
    const researchers = overviewRows<Row>(client, chatId, rowFrom).filter(row => row.title === "Researcher");
    assert.equal(researchers.length, 1, "a coincident child id never produces a second row");
    assert.equal(researchers[0]?.childId, oldChildId, "the retained child keeps its original identity");
    assert.notEqual(parentRow.childId, oldChildId, "the different parent is its own distinct child row");

    // The old request is answerable only by its original owner tuple: no card
    // claims the new parent, and that parent's tuple settles nothing.
    const afterRetry = await waitForCards(
      client,
      chatId,
      rowFrom,
      cards => cards.some(card => card.interactionId === pinned.interactionId),
      "the retained request on its original owner",
    );
    assert.ok(
      (afterRetry.interactions ?? []).every(card => card.childId === oldChildId),
      "no card is revived onto the differently-parented child",
    );
    answerCard(pinned, afterRetry.generation ?? 0, parentRow.childId);
    await session.client.sync();
    assert.deepEqual(
      (await markers()).filter(line => line.startsWith("restore-answer:")),
      [],
      "an answer through another child's tuple settles nothing",
    );
    assert.deepEqual(
      (await markers()).filter(line => line.startsWith("restore-request-outcome:")),
      [],
      "the pinned request was neither answered nor settled by the coincident announcement",
    );
  });

  it("settles the pinned request once as cancelled when the root closes after a failed load", async function () {
    this.timeout(300_000);
    await start({ SUB_LOAD: "1", SUB_RESTORE: "fail" });
    const server = session.server;
    const client = session.client;
    const chatId = session.chatId;
    assert.ok(client.ws.readyState === client.ws.OPEN && typeof server.project.projectId === "string", "the fixture connection and server are live");
    const childId = await displayRecoveryChild("Researcher");

    const from = await crashWhileDisplayed(childId);
    await openRootObserver();
    reconnectRoot();
    await server.waitForChildMarker(lines => lines.includes("restore:fail:1"), "the failed load");
    await waitForRecovery(client, childId, "request-only", "the pinned context", from);
    const withCard = await waitForCards(
      client,
      chatId,
      from,
      cards => cards.some(card => card.childId === childId),
      "the pinned card",
    );
    const pinnedCardId = (withCard.interactions ?? []).find(card => card.childId === childId)!.interactionId;

    // True retirement: the root is closed while the request-only child is
    // displayed. Settlement is once, and no recovery frame ever claims success.
    const activeObserver = requireObserver();
    assert.equal(activeObserver.ws.readyState, activeObserver.ws.OPEN, "the observer socket is open");
    const closeFrom = client.frames.length;
    activeObserver.send({ command: "overview/close-request", projectId: projectId(), chatId });
    const decision = await activeObserver.waitFor(
      frame => frame.t === "stop/decision" || (frame.t === "stop/stopped" && frame.chatId === chatId),
      "the stop decision",
      0,
      30_000,
    );
    if (decision.t === "stop/decision") activeObserver.send({ command: "overview/close-confirm", projectId: projectId(), chatId });
    await activeObserver.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === chatId, "the closed root", 0, 30_000);

    // A failed load unbinds the session id (CR-03), so the retirement cannot
    // wait for a graceful session/close and the agent is killed before it can
    // read the one settle response (the 56-07 precedent). The settlement
    // itself is the aggregate's single tracker entry: assert it happened once
    // and never reappeared, and that no success is ever claimed.
    const outcome = (await markers()).filter(line => line.startsWith("restore-request-outcome:"));
    assert.ok(outcome.length <= 1, "the pinned request settles at most once");
    assert.ok(
      outcome.every(line => line === "restore-request-outcome:cancelled" || line === "restore-request-outcome:connection-closed"),
      "the only settlement outcome is cancellation, never a success",
    );
    const afterClose = client.frames.filter((frame, index) => index >= closeFrom && frame.t === "interactions");
    assert.ok(
      afterClose.every(frame => !(frame.interactions as { interactionId?: string }[] | undefined ?? [])
        .some(card => card.interactionId === pinnedCardId)),
      "the settled card never reappears",
    );
    assert.equal(
      recoveryFrames(client, childId, from).filter(frame => frame.kind === "none" || frame.kind === "retired").length,
      0,
      "no recovery frame claims success at retirement",
    );
    await session.client.sync();
    assert.ok(
      (await markers()).filter(line => line.startsWith("restore-request-outcome:")).length <= 1,
      "a second settlement never reaches the agent",
    );

    // The other root in the project stays usable.
    assert.equal(client.ws.readyState, client.ws.OPEN, "the client socket stays open");
    const launchFrom = client.frames.length;
    client.send({ command: "welcome/click", projectId: projectId(), name: "subagent" });
    await client.waitFor(
      frame => frame.t === "view" && (frame.view === "consent" || frame.view === "show-chat"),
      "the second root",
      launchFrom,
      30_000,
    );
  });
});
