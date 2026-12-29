// 56-13 (SUB-15, T-56-38/T-56-39/T-56-40): the multi-tab child half on a REAL
// server + REAL agent. Two tabs of the same project inspect two different
// children; each keeps its own partial form values and reading position, a
// browser refresh restores the displayed child, its values and its viewport
// from host facts, and a settlement in one tab invalidates the other tab's
// stale partial with one host sentence — without moving any other tab's view.
//
// Each test starts and disposes its own server; a failed setup disposes before
// rethrowing (AGENTS.md: never leak a child).
import assert from "node:assert/strict";
import { messageText } from "../src/messages/catalog.js";
import { composeChildRecovery } from "../src/host/childRecoveryCopy.js";
import {
  announcedChildId,
  latestInteractions,
  noticeFrames,
  noticeTexts,
  promptAndAwaitMarker,
  selectChildIn,
  selectRootIn,
  startChildServer,
  useChildSession,
  waitForCards,
  type ChildClient,
  type ChildFrame,
  type InteractionCard,
  type InteractionsFrame,
} from "./support/childServerHarness.js";
import { delay } from "./support/ticks.js";
import { waitFor, waitForAsync } from "./support/waitFor.js";

type Card = InteractionCard;

type SnapshotFrame = ChildFrame & { anchorItemId?: string; pinned?: boolean };

const UNREACHABLE_COPY = composeChildRecovery({ kind: "unreachable" });
/** Pause between reconnect attempts while the host waits for the crash fact. */
const RECONNECT_RETRY_MS = 200;

describe("phase 56 child tabs (real server, real agent)", () => {
  const session = useChildSession(180_000);

  const projectId = (): string => session.server.project.projectId;

  const send = (target: ChildClient | undefined, command: string, extra: Record<string, unknown> = {}): void => {
    assert.ok(target !== undefined);
    target.send({ command, projectId: projectId(), ...(command === "webview/ready" ? {} : { chatId: session.chatId }), ...extra });
  };

  const prompt = async (text: string, marker: string): Promise<void> => {
    await promptAndAwaitMarker(session.server, session.client, (command, extra) => send(session.client, command, extra ?? {}), text, marker, false);
  };

  const announcedChild = async (title: string, from = 0): Promise<string> =>
    announcedChildId(session.client, session.chatId, title, from, 45_000);

  const selectChild = async (target: ChildClient, childId: string): Promise<number> =>
    (await selectChildIn(target, projectId(), session.chatId, childId)).from;

  const returnToRoot = async (target: ChildClient): Promise<number> =>
    (await selectRootIn(target, projectId(), session.chatId)).from;

  const formCard = (frame: InteractionsFrame, childId: string): Card =>
    (frame.interactions ?? []).find(card => card.kind === "elicitation" && card.mode === "form" && card.childId === childId)!;

  const tokenOf = (target: ChildClient): string => {
    const frame = target.frames.find(candidate => candidate.t === "tab/resume");
    assert.ok(frame !== undefined, "the launch minted a tab token");
    return String(frame.token);
  };

  const resume = async (token: string): Promise<ChildClient> => {
    assert.equal(typeof session.server.project.projectId, "string", "the fixture selected a project");
    const refreshed = await session.server.connect();
    await session.server.resumeWith(refreshed, token);
    return refreshed;
  };

  it("keeps independent root and child viewports per tab and restores both after a refresh", async function () {
    this.timeout(180_000);
    assert.ok(session.client.ws.readyState === session.client.ws.OPEN && typeof session.server.project.projectId === "string", "the fixture connection and server are live");
    await prompt("child:forms", "child-forms:pending");
    const researcher = await announcedChild("Researcher");
    const silent = await announcedChild("Silent");
    const token = tokenOf(session.client);

    // Tab A: child X's viewport, then the root's own reading position.
    await selectChild(session.client, researcher);
    send(session.client, "child/viewport", { childId: researcher, anchorItemId: "child-anchor-x", pinned: false });
    await session.client.sync();
    await returnToRoot(session.client);
    send(session.client, "chat/anchor", { anchorItemId: "root-anchor-a", pinned: false });
    await session.client.sync();
    // Refresh restores the displayed surface, so display the child again; the
    // root's own viewport is proven after the refresh by returning to it.
    await selectChild(session.client, researcher);

    // Tab B: child Y's viewport, never A's.
    const other = await session.server.connect();
    await session.server.bindFresh(other);
    await selectChild(other, silent);
    send(other, "child/viewport", { childId: silent, anchorItemId: "child-anchor-y", pinned: true });
    await other.sync();

    // Refresh A: the root install carries A's root viewport, then the displayed
    // child is presented with the CHILD viewport — never the root's.
    session.client.ws.close();
    const refreshed = await resume(token);
    session.client = refreshed;
    // `resume()` consumed the tab/resume answer; the install frames precede it
    // only because both arrive in the same socket turn, so scan the whole log.
    const from = 0;
    const rootView = await refreshed.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "resumed root", from);
    assert.equal(rootView.anchorItemId, "root-anchor-a", "the root install restores the root viewport");
    const childView = await refreshed.waitFor(
      frame => frame.t === "view" && frame.view === "show-child" && frame.childId === researcher,
      "the resumed child",
      from,
    );
    assert.equal(childView.childId, researcher, "the refresh restores the displayed child");
    const childSnapshot = (await refreshed.waitFor(
      frame => frame.t === "snapshot" && frame.childId === researcher,
      "the resumed child snapshot",
      from,
    )) as SnapshotFrame;
    assert.equal(childSnapshot.anchorItemId, "child-anchor-x", "the child snapshot carries the child's own viewport");
    assert.equal(childSnapshot.pinned, false);
    await returnToRoot(refreshed);
    const restoredRoot = refreshed.frames.filter(frame => frame.t === "view" && frame.view === "show-chat").at(-1);
    assert.equal(restoredRoot?.anchorItemId, "root-anchor-a", "the root viewport survived too");

    // Tab B is untouched by A's refresh, and its own child keeps its viewport.
    const otherFrom = other.frames.length;
    await other.sync();
    assert.equal(other.frames.slice(otherFrom).some(frame => frame.t === "view"), false, "no frame moves the other tab");
    await returnToRoot(other);
    await selectChild(other, silent);
    const otherSnapshot = other.frames.filter(frame => frame.t === "snapshot" && frame.childId === silent).at(-1) as SnapshotFrame;
    assert.equal(otherSnapshot.anchorItemId, "child-anchor-y");
    assert.equal(otherSnapshot.pinned, true);
    other.ws.close();
  });

  it("invalidation in another tab reaches only tabs that held values and leaves other children untouched", async function () {
    this.timeout(180_000);
    assert.ok(session.client.ws.readyState === session.client.ws.OPEN && typeof session.server.project.projectId === "string", "the fixture connection and server are live");
    await prompt("child:forms", "child-forms:pending");
    const researcher = await announcedChild("Researcher");
    const silent = await announcedChild("Silent");

    // Tab A holds values for X and for Y, and displays X.
    const xFrom = await selectChild(session.client, researcher);
    const xFrame = await waitForCards(session.client, session.chatId, xFrom, cards => cards.some(card => card.childId === researcher && card.mode === "form"), "the Researcher form");
    const xCard = formCard(xFrame, researcher);
    send(session.client, "chat/partial-form", { childId: researcher, interactionId: xCard.interactionId, values: { note: "stale-x" } });
    await session.client.sync();
    send(session.client, "child/viewport", { childId: researcher, anchorItemId: "a-x-anchor", pinned: false });
    await returnToRoot(session.client);
    const yFrom = await selectChild(session.client, silent);
    const yFrame = await waitForCards(session.client, session.chatId, yFrom, cards => cards.some(card => card.childId === silent && card.mode === "form"), "the Silent form");
    const yCard = formCard(yFrame, silent);
    send(session.client, "chat/partial-form", { childId: silent, interactionId: yCard.interactionId, values: { note: "keep-y" } });
    await session.client.sync();
    await selectChild(session.client, researcher);

    // Tab B displays the same child and answers its form. It holds no values.
    const other = await session.server.connect();
    await session.server.bindFresh(other);
    const otherFrom = await selectChild(other, researcher);
    const otherFrame = await waitForCards(other, session.chatId, otherFrom, cards => cards.some(card => card.interactionId === xCard.interactionId), "the other tab's form");
    assert.equal(otherFrame.partialForms?.[xCard.interactionId], undefined, "the other tab holds no value for it");
    const generation = otherFrame.generation ?? 0;
    send(other, "chat/elicitation-answer", {
      childId: researcher,
      interactionId: xCard.interactionId,
      requestId: xCard.requestId,
      generation,
      action: "accept",
      content: { note: "answered" },
    });
    await waitForCards(other, session.chatId, otherFrom, cards => !cards.some(card => card.interactionId === xCard.interactionId), "the settled form");
    await session.server.waitForChildMarker(lines => lines.some(line => line.startsWith("child-forms-answer:Researcher")), "the agent answer");

    // A held values → exactly one host sentence in A's row-local sink.
    await waitFor(
      () => noticeTexts(session.client, xFrom).includes(messageText("child.partial-invalidated")),
      "the invalidation notice",
      20_000,
    );
    await other.sync();
    const aNotices = noticeTexts(session.client, xFrom).filter(text => text === messageText("child.partial-invalidated"));
    assert.equal(aNotices.length, 1, "one invalidation notice for the settled form");
    assert.equal(noticeFrames(session.client, xFrom).find(frame => frame.text === messageText("child.partial-invalidated"))?.childId, researcher, "addressed to the child row");
    // B answered it itself: no notice back to the actor.
    assert.equal(noticeTexts(other, otherFrom).includes(messageText("child.partial-invalidated")), false, "the settling tab gets nothing");

    // A's stale value is gone; its OTHER child's value and viewport remain.
    const afterFrom = await returnToRoot(session.client);
    const reselect = await selectChild(session.client, researcher);
    const settledView = await waitForCards(session.client, session.chatId, reselect, cards => !cards.some(card => card.interactionId === xCard.interactionId), "the settled Researcher view");
    assert.equal(settledView.partialForms?.[xCard.interactionId], undefined, "the stale value is dropped");
    void afterFrom;
    await returnToRoot(session.client);
    const keepFrom = await selectChild(session.client, silent);
    const kept = await waitForCards(session.client, session.chatId, keepFrom, cards => cards.some(card => card.interactionId === yCard.interactionId), "the untouched Silent form");
    assert.deepEqual(kept.partialForms?.[yCard.interactionId], { note: "keep-y" }, "another child's value is untouched");
    const reselected = await selectChild(session.client, researcher);
    void reselected;
    assert.equal(
      session.client.frames.filter(frame => (frame as SnapshotFrame).childId === researcher && frame.t === "snapshot").at(-1)?.anchorItemId,
      "a-x-anchor",
      "the child's viewport is untouched by the settlement",
    );
    other.ws.close();
  });

  it("never tells the settling tab its own answered form was answered in another tab", async function () {
    this.timeout(180_000);
    assert.ok(session.client.ws.readyState === session.client.ws.OPEN && typeof session.server.project.projectId === "string", "the fixture connection and server are live");
    await prompt("child:forms", "child-forms:pending");
    const researcher = await announcedChild("Researcher");

    // The same tab types into the form (so it holds a partial value) and then
    // answers it: CR-01 made the synchronous settlement fact notify its own tab.
    const xFrom = await selectChild(session.client, researcher);
    const xFrame = await waitForCards(session.client, session.chatId, xFrom, cards => cards.some(card => card.childId === researcher && card.mode === "form"), "the Researcher form");
    const xCard = formCard(xFrame, researcher);
    send(session.client, "chat/partial-form", { childId: researcher, interactionId: xCard.interactionId, values: { note: "typed-x" } });
    await session.client.sync();
    send(session.client, "chat/elicitation-answer", {
      childId: researcher,
      interactionId: xCard.interactionId,
      requestId: xCard.requestId,
      generation: xFrame.generation ?? 0,
      action: "accept",
      content: { note: "answered" },
    });
    await waitForCards(session.client, session.chatId, xFrom, cards => !cards.some(card => card.interactionId === xCard.interactionId), "the settled form");
    await session.server.waitForChildMarker(lines => lines.some(line => line.startsWith("child-forms-answer:Researcher")), "the agent answer");
    await session.client.sync();
    assert.equal(
      noticeTexts(session.client, xFrom).includes(messageText("child.partial-invalidated")),
      false,
      "the answering tab never gets the 'answered in another tab' sentence",
    );
  });

  it("resumes a retained historical child as itself and a vanished child as the root with one warning", async function () {
    this.timeout(240_000);
    assert.ok(session.client.ws.readyState === session.client.ws.OPEN && typeof session.server.project.projectId === "string", "the fixture connection and server are live");
    // SUB_RESTORE=empty: an explicit root reconnect succeeds without replaying
    // any child, so the previous generation's children are not restored.
    await session.server.dispose();
    session.server = await startChildServer({ env: { SUB_RESUME: "1", SUB_RESTORE: "empty" } });
    session.client?.ws.close();
    session.client = await session.server.connect();
    const launched = await session.server.launch(session.client, "subagent");
    session.chatId = launched.chatId;
    await session.client.waitFor(frame => frame.t === "turn" && frame.ready === true, "chat ready");

    await prompt("child:stream:3", "child-stream:3");
    await session.client.waitFor(frame => frame.t === "turn" && frame.ready === true, "child stream ready");
    const researcher = await announcedChild("Researcher");
    const token = tokenOf(session.client);

    // A displays the child and leaves: its surface records the child scope.
    await selectChild(session.client, researcher);
    await session.client.sync();
    session.client.ws.close();

    // Another tab crashes the agent and explicitly reconnects the root; the
    // restore answer replays nothing.
    const other = await session.server.connect();
    await session.server.bindFresh(other);
    await other.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "root tab", 0, 30_000);
    send(other, "chat/send", { text: "child:crash" });
    await session.server.waitForChildMarker(lines => lines.includes("child-crash"), "the crash trigger");
    // The reconnect is accepted only once the crash fact reached the host.
    const tabServer = session.server;
    await waitForAsync(async () => {
      send(other, "chat/reconnect");
      // Give the host a beat to accept the reconnect after the crash fact.
      await delay(RECONNECT_RETRY_MS);
      return (await tabServer.childMarkerLines()).some(line => line.startsWith("restore:empty:1"));
    }, "the empty restore answer", 4_500);
    await session.server.waitForChildMarker(lines => lines.some(line => line.startsWith("restore:empty:1")), "the empty restore answer");

    // A refresh restores the child scope from host facts: a retained historical
    // child is presented as itself, never silently swapped for the root.
    const refreshed = await resume(token);
    session.client = refreshed;
    const firstFrom = 0;
    const root = await refreshed.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === session.chatId, "the root install", firstFrom);
    assert.equal(root.view, "show-chat");
    const restoredChild = await refreshed.waitFor(
      frame => frame.t === "view" && frame.view === "show-child" && frame.childId === researcher,
      "the retained historical child",
      firstFrom,
    );
    assert.equal(restoredChild.childId, researcher);
    await refreshed.waitFor(frame => frame.t === "snapshot" && frame.childId === researcher, "the historical snapshot", firstFrom);

    // A bounded child id the host never announced is validated at presentation
    // and never stored as a real child; a refresh then shows the root with one
    // explicit warning instead of redirecting silently.
    const ghostFrom = refreshed.frames.length;
    send(refreshed, "child/select", { childId: "c-vanished-child" });
    await refreshed.waitFor(frame => frame.t === "view" && frame.view === "show-child" && frame.childId === "c-vanished-child", "the unreachable child view", ghostFrom);
    refreshed.ws.close();
    const again = await resume(token);
    session.client = again;
    const from = 0;
    const rootAgain = await again.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === session.chatId, "the second root install", from);
    assert.equal(rootAgain.view, "show-chat");
    await again.sync();
    assert.equal(
      again.frames.slice(from).some(frame => frame.t === "view" && frame.view === "show-child"),
      false,
      "a vanished child never silently presents",
    );
    const warning = again.frames.slice(from).filter(frame => frame.t === "notice" && frame.text === UNREACHABLE_COPY);
    assert.equal(warning.length, 1, "one explicit warning notice");
    assert.equal(warning[0]?.tone, "warning");
    other.ws.close();
  });

  it("refuses unknown, unannounced, extra-key, foreign-chat and foreign-project child viewports without storing anything", async function () {
    this.timeout(120_000);
    assert.ok(session.client.ws.readyState === session.client.ws.OPEN && typeof session.server.project.projectId === "string", "the fixture connection and server are live");
    await prompt("child:forms", "child-forms:pending");
    const researcher = await announcedChild("Researcher");
    await selectChild(session.client, researcher);
    await returnToRoot(session.client);

    send(session.client, "child/viewport", { childId: "c-not-announced", anchorItemId: "bad-1", pinned: false });
    send(session.client, "child/viewport", { childId: researcher, anchorItemId: "bad-2", pinned: false, values: { note: "x" } });
    send(session.client, "child/viewport", { childId: researcher, anchorItemId: "bad-3", pinned: "yes" });
    send(session.client, "child/viewport", { childId: researcher, anchorItemId: "a".repeat(257), pinned: false });
    send(session.client, "child/viewport", { chatId: "chat-missing", childId: researcher, anchorItemId: "bad-4", pinned: false });
    session.client.send({ command: "child/viewport", projectId: "p-foreign", chatId: session.chatId, childId: researcher, anchorItemId: "bad-5", pinned: false });
    send(session.client, "child/viewport", { childId: researcher, anchorItemId: "bad-6", pinned: false, tabId: "foreign-tab" });
    await session.client.sync();

    // No refusal stored a viewport: a fresh child view carries no anchor.
    const from = await selectChild(session.client, researcher);
    const snapshot = session.client.frames.filter(frame => frame.t === "snapshot" && frame.childId === researcher).at(-1) as SnapshotFrame | undefined;
    assert.ok(snapshot !== undefined);
    assert.equal(snapshot.anchorItemId === "bad-1" || snapshot.anchorItemId === "bad-2" || snapshot.anchorItemId === "bad-3"
      || snapshot.anchorItemId === "bad-4" || snapshot.anchorItemId === "bad-5" || snapshot.anchorItemId === "bad-6", false);
    void from;
  });
});
