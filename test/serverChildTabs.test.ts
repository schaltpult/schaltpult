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
  startChildServer,
  startReadyChild,
  type ChildClient,
  type ChildFrame,
  type ChildServer,
  announcedChildId,
} from "./support/childServerHarness.js";
import { delay } from "./support/ticks.js";


type Card = {
  kind: "permission" | "elicitation";
  interactionId: string;
  childId?: string;
  requestId?: string | number;
  mode?: string;
  options?: string[];
};

type InteractionsFrame = ChildFrame & {
  interactions?: Card[];
  partialForms?: Record<string, Record<string, unknown>>;
  generation?: number;
};

type SnapshotFrame = ChildFrame & { anchorItemId?: string; pinned?: boolean };

const UNREACHABLE_COPY = composeChildRecovery({ kind: "unreachable" });

const notices = (client: ChildClient, from = 0): ChildFrame[] =>
  client.frames.filter((frame, index) => index >= from && frame.t === "notice");
const noticeTexts = (client: ChildClient, from = 0): string[] =>
  notices(client, from).map(frame => String(frame.text ?? ""));
const interactionsFrames = (client: ChildClient, chatId: string, from = 0): InteractionsFrame[] =>
  client.frames.filter((frame, index) => index >= from && frame.t === "interactions" && frame.chatId === chatId) as InteractionsFrame[];
const latestInteractions = (client: ChildClient, chatId: string, from = 0): InteractionsFrame | undefined =>
  interactionsFrames(client, chatId, from).at(-1);

async function waitForCards(
  client: ChildClient,
  chatId: string,
  from: number,
  predicate: (cards: readonly Card[]) => boolean,
  label: string,
  timeoutMs = 45_000,
): Promise<InteractionsFrame> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const frame = latestInteractions(client, chatId, from);
    if (frame !== undefined && predicate(frame.interactions ?? [])) return frame;
    await delay(25);
  }
  throw new Error(`timed out waiting for ${label} (cards: ${JSON.stringify(latestInteractions(client, chatId, from)?.interactions ?? [])})`);
}

describe("phase 56 child tabs (real server, real agent)", () => {
  let server: ChildServer | undefined;
  let client: ChildClient | undefined;
  let chatId = "";

  const projectId = (): string => {
    assert.ok(server !== undefined);
    return server.project.projectId;
  };

  const send = (target: ChildClient | undefined, command: string, extra: Record<string, unknown> = {}): void => {
    assert.ok(target !== undefined);
    target.send({ command, projectId: projectId(), ...(command === "webview/ready" ? {} : { chatId }), ...extra });
  };

  const prompt = async (text: string, marker: string): Promise<void> => {
    assert.ok(server !== undefined && client !== undefined);
    const before = (await server.childMarkerLines()).filter(line => line.startsWith(marker)).length;
    send(client, "chat/send", { text });
    await server.waitForChildMarker(
      lines => lines.filter(line => line.startsWith(marker)).length > before,
      `${marker} #${before + 1}`,
    );
  };

  const announcedChild = async (title: string, from = 0): Promise<string> => {
    assert.ok(client !== undefined);
    return announcedChildId(client, chatId, title, from, 45_000);
  };

  const selectChild = async (target: ChildClient, childId: string): Promise<number> => {
    const from = target.frames.length;
    send(target, "child/select", { childId });
    await target.waitFor(frame => frame.t === "view" && frame.view === "show-child" && frame.childId === childId, `show-child ${childId}`, from);
    await target.waitFor(frame => frame.t === "snapshot" && frame.childId === childId, `child snapshot ${childId}`, from);
    return from;
  };

  const returnToRoot = async (target: ChildClient): Promise<number> => {
    const from = target.frames.length;
    send(target, "child/select");
    await target.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "root view", from);
    await target.waitFor(frame => frame.t === "snapshot" && frame.childId === undefined, "root snapshot", from);
    return from;
  };

  const formCard = (frame: InteractionsFrame, childId: string): Card =>
    (frame.interactions ?? []).find(card => card.kind === "elicitation" && card.mode === "form" && card.childId === childId)!;

  const tokenOf = (target: ChildClient): string => {
    const frame = target.frames.find(candidate => candidate.t === "tab/resume");
    assert.ok(frame !== undefined, "the launch minted a tab token");
    return String(frame.token);
  };

  const resume = async (token: string): Promise<ChildClient> => {
    assert.ok(server !== undefined);
    const refreshed = await server.connect();
    await server.resumeWith(refreshed, token);
    return refreshed;
  };

  beforeEach(async function () {
    this.timeout(180_000);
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

  it("keeps independent root and child viewports per tab and restores both after a refresh", async function () {
    this.timeout(180_000);
    assert.ok(client !== undefined && server !== undefined);
    await prompt("child:forms", "child-forms:pending");
    const researcher = await announcedChild("Researcher");
    const silent = await announcedChild("Silent");
    const token = tokenOf(client);

    // Tab A: child X's viewport, then the root's own reading position.
    await selectChild(client, researcher);
    send(client, "child/viewport", { childId: researcher, anchorItemId: "child-anchor-x", pinned: false });
    await delay(150);
    await returnToRoot(client);
    send(client, "chat/anchor", { anchorItemId: "root-anchor-a", pinned: false });
    await delay(150);
    // Refresh restores the displayed surface, so display the child again; the
    // root's own viewport is proven after the refresh by returning to it.
    await selectChild(client, researcher);

    // Tab B: child Y's viewport, never A's.
    const other = await server.connect();
    await server.bindFresh(other);
    await selectChild(other, silent);
    send(other, "child/viewport", { childId: silent, anchorItemId: "child-anchor-y", pinned: true });
    await delay(150);

    // Refresh A: the root install carries A's root viewport, then the displayed
    // child is presented with the CHILD viewport — never the root's.
    client.ws.close();
    const refreshed = await resume(token);
    client = refreshed;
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
    await delay(300);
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
    assert.ok(client !== undefined && server !== undefined);
    await prompt("child:forms", "child-forms:pending");
    const researcher = await announcedChild("Researcher");
    const silent = await announcedChild("Silent");

    // Tab A holds values for X and for Y, and displays X.
    const xFrom = await selectChild(client, researcher);
    const xFrame = await waitForCards(client, chatId, xFrom, cards => cards.some(card => card.childId === researcher && card.mode === "form"), "the Researcher form");
    const xCard = formCard(xFrame, researcher);
    send(client, "chat/partial-form", { childId: researcher, interactionId: xCard.interactionId, values: { note: "stale-x" } });
    await delay(150);
    send(client, "child/viewport", { childId: researcher, anchorItemId: "a-x-anchor", pinned: false });
    await returnToRoot(client);
    const yFrom = await selectChild(client, silent);
    const yFrame = await waitForCards(client, chatId, yFrom, cards => cards.some(card => card.childId === silent && card.mode === "form"), "the Silent form");
    const yCard = formCard(yFrame, silent);
    send(client, "chat/partial-form", { childId: silent, interactionId: yCard.interactionId, values: { note: "keep-y" } });
    await delay(150);
    await selectChild(client, researcher);

    // Tab B displays the same child and answers its form. It holds no values.
    const other = await server.connect();
    await server.bindFresh(other);
    const otherFrom = await selectChild(other, researcher);
    const otherFrame = await waitForCards(other, chatId, otherFrom, cards => cards.some(card => card.interactionId === xCard.interactionId), "the other tab's form");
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
    await waitForCards(other, chatId, otherFrom, cards => !cards.some(card => card.interactionId === xCard.interactionId), "the settled form");
    await server.waitForChildMarker(lines => lines.some(line => line.startsWith("child-forms-answer:Researcher")), "the agent answer");

    // A held values → exactly one host sentence in A's row-local sink.
    await delay(400);
    const aNotices = noticeTexts(client, xFrom).filter(text => text === messageText("child.partial-invalidated"));
    assert.equal(aNotices.length, 1, "one invalidation notice for the settled form");
    assert.equal(notices(client, xFrom).find(frame => frame.text === messageText("child.partial-invalidated"))?.childId, researcher, "addressed to the child row");
    // B answered it itself: no notice back to the actor.
    assert.equal(noticeTexts(other, otherFrom).includes(messageText("child.partial-invalidated")), false, "the settling tab gets nothing");

    // A's stale value is gone; its OTHER child's value and viewport remain.
    const afterFrom = await returnToRoot(client);
    const reselect = await selectChild(client, researcher);
    const settledView = await waitForCards(client, chatId, reselect, cards => !cards.some(card => card.interactionId === xCard.interactionId), "the settled Researcher view");
    assert.equal(settledView.partialForms?.[xCard.interactionId], undefined, "the stale value is dropped");
    void afterFrom;
    await returnToRoot(client);
    const keepFrom = await selectChild(client, silent);
    const kept = await waitForCards(client, chatId, keepFrom, cards => cards.some(card => card.interactionId === yCard.interactionId), "the untouched Silent form");
    assert.deepEqual(kept.partialForms?.[yCard.interactionId], { note: "keep-y" }, "another child's value is untouched");
    const reselected = await selectChild(client, researcher);
    void reselected;
    assert.equal(
      client.frames.filter(frame => (frame as SnapshotFrame).childId === researcher && frame.t === "snapshot").at(-1)?.anchorItemId,
      "a-x-anchor",
      "the child's viewport is untouched by the settlement",
    );
    other.ws.close();
  });

  it("never tells the settling tab its own answered form was answered in another tab", async function () {
    this.timeout(180_000);
    assert.ok(client !== undefined && server !== undefined);
    await prompt("child:forms", "child-forms:pending");
    const researcher = await announcedChild("Researcher");

    // The same tab types into the form (so it holds a partial value) and then
    // answers it: CR-01 made the synchronous settlement fact notify its own tab.
    const xFrom = await selectChild(client, researcher);
    const xFrame = await waitForCards(client, chatId, xFrom, cards => cards.some(card => card.childId === researcher && card.mode === "form"), "the Researcher form");
    const xCard = formCard(xFrame, researcher);
    send(client, "chat/partial-form", { childId: researcher, interactionId: xCard.interactionId, values: { note: "typed-x" } });
    await delay(150);
    send(client, "chat/elicitation-answer", {
      childId: researcher,
      interactionId: xCard.interactionId,
      requestId: xCard.requestId,
      generation: xFrame.generation ?? 0,
      action: "accept",
      content: { note: "answered" },
    });
    await waitForCards(client, chatId, xFrom, cards => !cards.some(card => card.interactionId === xCard.interactionId), "the settled form");
    await server.waitForChildMarker(lines => lines.some(line => line.startsWith("child-forms-answer:Researcher")), "the agent answer");
    await delay(400);
    assert.equal(
      noticeTexts(client, xFrom).includes(messageText("child.partial-invalidated")),
      false,
      "the answering tab never gets the 'answered in another tab' sentence",
    );
  });

  it("resumes a retained historical child as itself and a vanished child as the root with one warning", async function () {
    this.timeout(240_000);
    assert.ok(client !== undefined && server !== undefined);
    // SUB_RESTORE=empty: an explicit root reconnect succeeds without replaying
    // any child, so the previous generation's children are not restored.
    await server.dispose();
    server = await startChildServer({ env: { SUB_RESUME: "1", SUB_RESTORE: "empty" } });
    client?.ws.close();
    client = await server.connect();
    const launched = await server.launch(client, "subagent");
    chatId = launched.chatId;
    await client.waitFor(frame => frame.t === "turn" && frame.ready === true, "chat ready");

    await prompt("child:stream:3", "child-stream:3");
    await client.waitFor(frame => frame.t === "turn" && frame.ready === true, "child stream ready");
    const researcher = await announcedChild("Researcher");
    const token = tokenOf(client);

    // A displays the child and leaves: its surface records the child scope.
    await selectChild(client, researcher);
    await delay(150);
    client.ws.close();

    // Another tab crashes the agent and explicitly reconnects the root; the
    // restore answer replays nothing.
    const other = await server.connect();
    await server.bindFresh(other);
    await other.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "root tab", 0, 30_000);
    send(other, "chat/send", { text: "child:crash" });
    await server.waitForChildMarker(lines => lines.includes("child-crash"), "the crash trigger");
    // The reconnect is accepted only once the crash fact reached the host.
    for (let attempt = 0; attempt < 10; attempt += 1) {
      send(other, "chat/reconnect");
      await delay(400);
      if ((await server.childMarkerLines()).some(line => line.startsWith("restore:empty:1"))) break;
    }
    await server.waitForChildMarker(lines => lines.some(line => line.startsWith("restore:empty:1")), "the empty restore answer");

    // A refresh restores the child scope from host facts: a retained historical
    // child is presented as itself, never silently swapped for the root.
    const refreshed = await resume(token);
    client = refreshed;
    const firstFrom = 0;
    const root = await refreshed.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId, "the root install", firstFrom);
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
    client = again;
    const from = 0;
    const rootAgain = await again.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId, "the second root install", from);
    assert.equal(rootAgain.view, "show-chat");
    await delay(300);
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
    assert.ok(client !== undefined && server !== undefined);
    await prompt("child:forms", "child-forms:pending");
    const researcher = await announcedChild("Researcher");
    await selectChild(client, researcher);
    await returnToRoot(client);

    send(client, "child/viewport", { childId: "c-not-announced", anchorItemId: "bad-1", pinned: false });
    send(client, "child/viewport", { childId: researcher, anchorItemId: "bad-2", pinned: false, values: { note: "x" } });
    send(client, "child/viewport", { childId: researcher, anchorItemId: "bad-3", pinned: "yes" });
    send(client, "child/viewport", { childId: researcher, anchorItemId: "a".repeat(257), pinned: false });
    send(client, "child/viewport", { chatId: "chat-missing", childId: researcher, anchorItemId: "bad-4", pinned: false });
    client.send({ command: "child/viewport", projectId: "p-foreign", chatId, childId: researcher, anchorItemId: "bad-5", pinned: false });
    send(client, "child/viewport", { childId: researcher, anchorItemId: "bad-6", pinned: false, tabId: "foreign-tab" });
    await delay(300);

    // No refusal stored a viewport: a fresh child view carries no anchor.
    const from = await selectChild(client, researcher);
    const snapshot = client.frames.filter(frame => frame.t === "snapshot" && frame.childId === researcher).at(-1) as SnapshotFrame | undefined;
    assert.ok(snapshot !== undefined);
    assert.equal(snapshot.anchorItemId === "bad-1" || snapshot.anchorItemId === "bad-2" || snapshot.anchorItemId === "bad-3"
      || snapshot.anchorItemId === "bad-4" || snapshot.anchorItemId === "bad-5" || snapshot.anchorItemId === "bad-6", false);
    void from;
  });
});
