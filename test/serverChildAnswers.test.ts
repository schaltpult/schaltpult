// 56-06 (SUB-06, AC-07, AM-03/AM-05): child permissions, forms and URLs on a
// REAL server + REAL agent. A child request is a live card in the displayed
// child's transcript and is answered only under its typed original owner
// (root chat, child id, generation, request id with its wire kind, interaction
// id). Settlement is exactly once: a second tab, a duplicate answer or a
// root-shaped answer is inert, and no elicitation is ever auto-answered.
//
// Each test starts and disposes its own server in beforeEach/afterEach, so the
// process leak guard drains after every test; a failed setup disposes before
// rethrowing (AGENTS.md: never leak a child).
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import {
  startReadyChild,
  type ChildClient,
  type ChildFrame,
  type ChildServer,
  announcedChildId,
  promptAndAwaitMarker,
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

/** 56-06 §13.3: the one stale-action sentence. */
export const STALE_ACTION_COPY = "That action is no longer available for this subagent. Open an ancestor to continue.";
export const CHILD_TARGET_REFUSED_COPY = "This action is not available for a subagent.";

function interactionsFrames(client: ChildClient, chatId: string, from = 0): InteractionsFrame[] {
  return client.frames.filter(
    (frame, index) => index >= from && frame.t === "interactions" && frame.chatId === chatId,
  ) as InteractionsFrame[];
}

/** The latest interactions push at or after `from` (child-scoped while a child
 * is displayed: the host never posts the root set into a child view). */
function latestInteractions(client: ChildClient, chatId: string, from = 0): InteractionsFrame | undefined {
  const frames = interactionsFrames(client, chatId, from);
  return frames[frames.length - 1];
}

async function waitForCards(
  client: ChildClient,
  chatId: string,
  from: number,
  predicate: (cards: readonly Card[]) => boolean,
  label: string,
  timeoutMs = 30_000,
): Promise<InteractionsFrame> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const frame = latestInteractions(client, chatId, from);
    if (frame !== undefined && predicate(frame.interactions ?? [])) return frame;
    await delay(25);
  }
  const frame = latestInteractions(client, chatId, from);
  throw new Error(`timed out waiting for ${label} (cards: ${JSON.stringify(frame?.interactions ?? [])})`);
}

function noticeTexts(client: ChildClient, from = 0): string[] {
  return client.frames
    .filter((frame, index) => index >= from && frame.t === "notice")
    .map(frame => String(frame.text ?? ""));
}

describe("phase 56 child answers (real server, real agent)", () => {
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

  /** Send one root prompt and wait for its marker. `settle` waits for the root
   * turn to go ready again, so a following prompt is accepted rather than
   * queued behind a still-running one. */
  const prompt = async (text: string, marker: string, settle = true): Promise<void> => {
    assert.ok(server !== undefined && client !== undefined);
    await promptAndAwaitMarker(server, client, send, text, marker, settle);
  };

  const release = async (): Promise<void> => {
    assert.ok(server !== undefined);
    await writeFile(server.releasePath, "go");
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

  /** Display a child; returns the frame index the child view was installed at. */
  const selectChild = async (target: ChildClient, childId: string): Promise<number> => {
    const from = target.frames.length;
    target.send({ command: "child/select", projectId: projectId(), chatId, childId });
    await target.waitFor(
      frame => frame.t === "view" && frame.view === "show-child" && frame.childId === childId,
      `show-child ${childId}`,
      from,
    );
    await target.waitFor(frame => frame.t === "snapshot" && frame.childId === childId, `child snapshot ${childId}`, from);
    return from;
  };

  /** The host-minted child id of one announced row (host facts only). */
  const announcedChild = async (title: string, from = 0): Promise<string> => {
    assert.ok(client !== undefined);
    return announcedChildId(client, chatId, title, from, 30_000);
  };

  /** Return this connection to the root view (a child view never sends a root prompt). */
  const returnToRoot = async (target: ChildClient = client!): Promise<void> => {
    const from = target.frames.length;
    target.send({ command: "child/select", projectId: projectId(), chatId });
    await target.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "root view", from);
    await target.waitFor(frame => frame.t === "snapshot" && frame.childId === undefined, "root snapshot", from);
  };

  const answer = (card: Card, extra: Record<string, unknown> = {}): void => {
    assert.ok(client !== undefined);
    const generation = latestInteractions(client, chatId)?.generation ?? 0;
    send("chat/permission-answer", {
      childId: card.childId,
      interactionId: card.interactionId,
      requestId: card.requestId,
      optionId: "allow",
      generation,
      ...extra,
    });
  };

  const answerElicitation = (card: Card, extra: Record<string, unknown> = {}): void => {
    assert.ok(client !== undefined);
    const generation = latestInteractions(client, chatId)?.generation ?? 0;
    send("chat/elicitation-answer", {
      childId: card.childId,
      interactionId: card.interactionId,
      requestId: card.requestId,
      generation,
      ...extra,
    });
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

  it("answers a child permission once under its typed owner and refuses a root-shaped answer", async function () {
    this.timeout(120_000);
    assert.ok(client !== undefined);
    await prompt("child:permission", "child-permission:Silent");
    const childId = await announcedChild("Researcher");

    const from = await selectChild(client, childId);
    const withCard = await waitForCards(
      client,
      chatId,
      from,
      cards => cards.some(card => card.kind === "permission" && card.childId === childId),
      "the child permission card",
    );
    const card = (withCard.interactions ?? []).find(c => c.kind === "permission" && c.childId === childId)!;
    assert.equal(typeof card.requestId, "number", "the SDK allocated a numeric wire id");

    // A root-shaped answer (no childId) can never match a child-owned card.
    send("chat/permission-answer", {
      interactionId: card.interactionId,
      requestId: card.requestId,
      optionId: "allow",
      generation: withCard.generation ?? 0,
    });
    await delay(300);
    assert.ok(
      (latestInteractions(client, chatId, from)?.interactions ?? []).some(c => c.interactionId === card.interactionId),
      "the child card is still pending after a root-shaped answer",
    );
    assert.ok(
      (await markers()).every(line => !line.startsWith("child-permission-answer:")),
      "no answer reached the agent yet",
    );

    // The typed owner settles it once.
    answer(card);
    await waitForCards(
      client,
      chatId,
      from,
      cards => !cards.some(c => c.interactionId === card.interactionId),
      "the settled child permission",
    );
    // A repeat of the same envelope is inert and answers with the stale copy.
    const staleFrom = client.frames.length;
    answer(card);
    await client.waitFor(frame => frame.t === "notice", "stale-action notice", staleFrom);
    assert.ok(noticeTexts(client, staleFrom).includes(STALE_ACTION_COPY));

    await release();
    const lines = await waitMarker(
      current => current.filter(line => line.startsWith("child-permission-answer:")).length === 1,
      "one child permission answer",
    );
    const answers = lines.filter(line => line.startsWith("child-permission-answer:"));
    assert.deepEqual(answers, ["child-permission-answer:selected/cancelled"]);
  });

  it("refuses a child-shaped answer for a root card, a stale generation and an unannounced child", async function () {
    this.timeout(120_000);
    assert.ok(client !== undefined);
    const rootFrom = client.frames.length;
    await prompt("child:permission:root", "root-permission");
    const rootFrame = await waitForCards(
      client,
      chatId,
      rootFrom,
      cards => cards.some(card => card.childId === undefined && card.kind === "permission"),
      "the root permission card",
    );
    const rootCard = (rootFrame.interactions ?? []).find(c => c.childId === undefined && c.kind === "permission")!;

    const childId = await announcedChild("Researcher");
    const from = await selectChild(client, childId);
    const childFrame = await waitForCards(
      client,
      chatId,
      from,
      cards => cards.some(c => c.kind === "permission" && c.childId === childId),
      "the child permission card",
    );
    const childCard = (childFrame.interactions ?? []).find(c => c.kind === "permission" && c.childId === childId)!;

    // A child-shaped answer naming the root card's identity is refused.
    send("chat/permission-answer", {
      childId,
      interactionId: rootCard.interactionId,
      requestId: rootCard.requestId,
      optionId: "allow",
      generation: rootFrame.generation ?? 0,
    });
    // A stale generation on the real child card is refused.
    send("chat/permission-answer", {
      childId,
      interactionId: childCard.interactionId,
      requestId: childCard.requestId,
      optionId: "allow",
      generation: (childFrame.generation ?? 0) + 1,
    });
    // An unannounced child is refused before any effect.
    send("chat/permission-answer", {
      childId: "child-not-announced",
      interactionId: childCard.interactionId,
      requestId: childCard.requestId,
      optionId: "allow",
      generation: childFrame.generation ?? 0,
    });
    await delay(400);
    assert.ok(
      (latestInteractions(client, chatId, from)?.interactions ?? []).some(c => c.interactionId === childCard.interactionId),
      "the child card stays pending through every refusal",
    );
    assert.ok(
      (await markers()).every(line => !line.startsWith("child-permission-answer:")),
      "no refusal answered the agent",
    );

    answer(childCard);
    await waitForCards(client, chatId, from, cards => cards.length === 0, "the settled child card");
    await release();
    await waitMarker(lines => lines.some(line => line.startsWith("child-permission-answer:")), "the child answer");
  });

  it("keeps numeric and string request ids under two children distinct", async function () {
    this.timeout(120_000);
    assert.ok(client !== undefined);
    const overviewFrom = client.frames.length;
    await prompt("child:ids", "child-ids:string");
    const researcher = await announcedChild("Researcher", overviewFrom);
    const silent = await announcedChild("Silent", overviewFrom);

    // The string-id card is answered from its own child's view.
    const silentFrom = await selectChild(client, silent);
    const silentFrame = await waitForCards(
      client,
      chatId,
      silentFrom,
      cards => cards.some(card => card.kind === "permission" && card.childId === silent),
      "the Silent permission card",
    );
    const silentCard = (silentFrame.interactions ?? []).find(c => c.kind === "permission" && c.childId === silent)!;
    assert.equal(silentCard.requestId, "1", "the fixture wrote a string wire id");
    answer(silentCard);
    await waitForCards(client, chatId, silentFrom, cards => cards.length === 0, "the settled Silent card");

    // The numeric-id card is answered under its own typed owner.
    const researcherFrom = await selectChild(client, researcher);
    const researcherFrame = await waitForCards(
      client,
      chatId,
      researcherFrom,
      cards => cards.some(card => card.kind === "permission" && card.childId === researcher),
      "the Researcher permission card",
    );
    const researcherCard = (researcherFrame.interactions ?? []).find(c => c.kind === "permission" && c.childId === researcher)!;
    assert.equal(researcherCard.requestId, 1, "the fixture wrote a numeric wire id");
    answer(researcherCard);
    await waitForCards(client, chatId, researcherFrom, cards => cards.length === 0, "the settled Researcher card");
    const lines = await waitMarker(
      current => current.some(line => line.startsWith("child-ids-answers:")),
      "both child answers",
    );
    const record = lines.find(line => line.startsWith("child-ids-answers:"))!;
    assert.match(record, /"outcome":"selected"/g);
    assert.equal(record.split("selected").length - 1, 2, "each card settled exactly once");
  });

  it("settles a child form once, keeps its partial per tab and restores it after a refresh", async function () {
    this.timeout(180_000);
    assert.ok(client !== undefined && server !== undefined);
    const overviewFrom = client.frames.length;
    await prompt("child:form", "child-form:pending");
    const childId = await announcedChild("Researcher", overviewFrom);

    const tabToken = String(client.frames.find(frame => frame.t === "tab/resume")!.token);
    const from = await selectChild(client, childId);
    const withCard = await waitForCards(
      client,
      chatId,
      from,
      cards => cards.some(card => card.kind === "elicitation" && card.mode === "form" && card.childId === childId),
      "the child form card",
    );
    const card = (withCard.interactions ?? []).find(c => c.kind === "elicitation" && c.childId === childId)!;

    // This tab's typed value lives under {chat, child, interaction}.
    send("chat/partial-form", { childId, interactionId: card.interactionId, values: { note: "typed" } });
    await delay(200);

    // A refresh (a new connection resuming the same tab context) keeps it.
    client.ws.close();
    const refreshed = await server.connect();
    await server.resumeWith(refreshed, tabToken);
    client = refreshed;
    const refreshedFrom = await selectChild(refreshed, childId);
    const restored = await waitForCards(
      refreshed,
      chatId,
      refreshedFrom,
      cards => cards.some(c => c.interactionId === card.interactionId),
      "the restored child form card",
    );
    assert.deepEqual(restored.partialForms?.[card.interactionId], { note: "typed" }, "the refreshed tab restores its partial");
    assert.ok((await markers()).every(line => !line.startsWith("child-form-answer:")), "no partial answer reached the agent");

    // Another tab of the same project never sees this tab's value.
    const other = await server.connect();
    const otherFrom = await (async () => {
      const start = other.frames.length;
      await server.bindFresh(other);
      other.send({ command: "child/select", projectId: projectId(), chatId, childId });
      await other.waitFor(frame => frame.t === "view" && frame.view === "show-child", "other tab child view", start);
      return start;
    })();
    const otherFrame = await waitForCards(
      other,
      chatId,
      otherFrom,
      cards => cards.some(c => c.interactionId === card.interactionId),
      "the other tab's form card",
    );
    assert.equal(otherFrame.partialForms?.[card.interactionId], undefined, "the other tab holds no partial for this form");
    other.ws.close();

    // Exactly one accept reaches the agent with the typed content.
    answerElicitation(card, { action: "accept", content: { note: "hello" } });
    await waitForCards(refreshed, chatId, refreshedFrom, cards => cards.length === 0, "the settled child form");
    const lines = await waitMarker(
      current => current.some(line => line.startsWith("child-form-answer:")),
      "the child form answer",
    );
    const answers = lines.filter(line => line.startsWith("child-form-answer:"));
    assert.deepEqual(answers, ['child-form-answer:{"action":"accept","content":{"note":"hello"}}']);
  });

  it("settles invalid form content as one cancellation and keeps a child URL card explicit", async function () {
    this.timeout(180_000);
    assert.ok(client !== undefined && server !== undefined);
    // A missing required field never reaches the agent as a partial answer.
    await prompt("child:form", "child-form:pending");
    const formChild = await announcedChild("Researcher");
    const formFrom = await selectChild(client, formChild);
    const formFrame = await waitForCards(
      client,
      chatId,
      formFrom,
      cards => cards.some(c => c.kind === "elicitation" && c.mode === "form"),
      "the child form card",
    );
    const formCard = (formFrame.interactions ?? []).find(c => c.kind === "elicitation" && c.mode === "form")!;
    answerElicitation(formCard, { action: "accept", content: {} });
    await waitForCards(client, chatId, formFrom, cards => cards.length === 0, "the cancelled child form");
    let lines = await waitMarker(
      current => current.some(line => line.startsWith("child-form-answer:")),
      "the cancelled form answer",
    );
    assert.deepEqual(lines.filter(line => line.startsWith("child-form-answer:")), ['child-form-answer:{"action":"cancel"}']);

    // A child URL request is answered by the browser's own gesture result only.
    await returnToRoot();
    await prompt("child:url", "child-url:pending");
    const urlChild = await announcedChild("Researcher");
    const urlViewFrom = await selectChild(client, urlChild);
    const urlFrame = await waitForCards(
      client,
      chatId,
      urlViewFrom,
      cards => cards.some(c => c.kind === "elicitation" && c.mode === "url"),
      "the child url card",
    );
    const urlCard = (urlFrame.interactions ?? []).find(c => c.kind === "elicitation" && c.mode === "url")!;
    // Closing/disconnect is never an answer: the card is still pending now.
    assert.ok((await markers()).every(line => !line.startsWith("child-url-answer:")), "no answer yet");
    send("chat/url-open-result", {
      childId: urlChild,
      interactionId: urlCard.interactionId,
      generation: urlFrame.generation ?? 0,
      outcome: "opened",
    });
    await waitForCards(client, chatId, urlViewFrom, cards => cards.length === 0, "the settled child url");
    lines = await waitMarker(
      current => current.some(line => line.startsWith("child-url-answer:")),
      "the child url answer",
    );
    assert.deepEqual(lines.filter(line => line.startsWith("child-url-answer:")), ['child-url-answer:{"action":"accept"}']);
  });

  it("keeps child forms and URLs pending and still cancels an unknown mode", async function () {
    this.timeout(180_000);
    assert.ok(client !== undefined && server !== undefined);
    // The real server logs through console.error; capture only this test's
    // window and restore it in finally.
    const logLines: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      logLines.push(args.map(value => String(value)).join(" "));
    };
    const cancelled = (): number => logLines.filter(line => line.includes("unsupported browser elicitation settled cancelled")).length;
    try {
      // A child form registers as a pending card: no cancelled audit, no log.
      const formFrom = client.frames.length;
      await prompt("child:form", "child-form:pending", false);
      const formChild = await announcedChild("Researcher", formFrom);
      const formViewFrom = await selectChild(client, formChild);
      await waitForCards(
        client,
        chatId,
        formViewFrom,
        cards => cards.some(c => c.kind === "elicitation" && c.mode === "form"),
        "the pending child form card",
      );
      assert.equal(cancelled(), 0, "a supported child form is never auto-cancelled");
      const formCard = (latestInteractions(client, chatId, formViewFrom)?.interactions ?? []).find(c => c.kind === "elicitation")!;
      answerElicitation(formCard, { action: "cancel" });

      // A child URL registers too and is answered by the gesture result only.
      await returnToRoot();
      const urlFrom = client.frames.length;
      await prompt("child:url", "child-url:pending", false);
      const urlChild = await announcedChild("Researcher", urlFrom);
      const urlViewFrom = await selectChild(client, urlChild);
      await waitForCards(
        client,
        chatId,
        urlViewFrom,
        cards => cards.some(c => c.kind === "elicitation" && c.mode === "url"),
        "the pending child url card",
      );
      assert.equal(cancelled(), 0, "a supported child url is never auto-cancelled");
      const urlCard = (latestInteractions(client, chatId, urlViewFrom)?.interactions ?? []).find(c => c.kind === "elicitation")!;
      send("chat/url-open-result", {
        childId: urlChild,
        interactionId: urlCard.interactionId,
        generation: latestInteractions(client, chatId, urlViewFrom)?.generation ?? 0,
        outcome: "opened",
      });

      // An unknown mode keeps the shipped cancellation, once.
      await returnToRoot();
      await prompt("child:unknown", "prompt-done", false);
      const lines = await waitMarker(
        current => current.some(line => line.startsWith("child-unknown-answer:")),
        "the unknown-mode cancellation",
      );
      assert.ok(lines.includes('child-unknown-answer:{"action":"cancel"}'), "an unknown mode still settles cancelled");
      await delay(200);
      assert.ok(cancelled() >= 1, "the unknown-mode cancellation is logged");
    } finally {
      console.error = original;
    }
  });

  it("inherits the receipt-time policy for permissions only", async function () {
    this.timeout(180_000);
    assert.ok(client !== undefined && server !== undefined);
    // Allow all ON at receipt: the host answers the child permission itself.
    send("chat/auto-approve-toggle", { enabled: true });
    await client.waitFor(frame => frame.t === "chat/auto-approve" && frame.enabled === true, "auto-approve on");
    const autoFrom = client.frames.length;
    await prompt("child:permission", "child-permission:Silent");
    const autoChild = await announcedChild("Researcher");
    await selectChild(client, autoChild);
    await delay(500);
    assert.ok(
      (latestInteractions(client, chatId, autoFrom)?.interactions ?? []).every(c => c.kind !== "permission"),
      "an allow-all receipt posts no child permission card",
    );
    await release();
    let lines = await waitMarker(
      current => current.filter(line => line.startsWith("child-permission-answer:")).length === 1,
      "the auto-answered child permissions",
    );
    assert.deepEqual(lines.filter(line => line.startsWith("child-permission-answer:")), ["child-permission-answer:selected/selected"]);

    // Allow all OFF at receipt: the card appears and a later toggle never answers it.
    await returnToRoot();
    send("chat/auto-approve-toggle", { enabled: false });
    await client.waitFor(frame => frame.t === "chat/auto-approve" && frame.enabled === false, "auto-approve off");
    const offFrom = client.frames.length;
    await prompt("child:permission", "child-permission:Silent");
    const pendingChild = await announcedChild("Researcher");
    const pendingFrom = await selectChild(client, pendingChild);
    await waitForCards(
      client,
      chatId,
      pendingFrom,
      cards => cards.some(c => c.kind === "permission"),
      "the pending child permission card",
    );
    send("chat/auto-approve-toggle", { enabled: true });
    await client.waitFor(frame => frame.t === "chat/auto-approve" && frame.enabled === true, "auto-approve re-enabled", offFrom);
    await delay(500);
    assert.ok(
      (latestInteractions(client, chatId, pendingFrom)?.interactions ?? []).some(c => c.kind === "permission"),
      "a card received under Ask stays pending after the toggle",
    );
    assert.equal(
      (await markers()).filter(line => line.startsWith("child-permission-answer:")).length,
      1,
      "the later toggle answered nothing",
    );
    // Releasing settles the two child cards as cancelled through the shared
    // tree routine — never as an approval the toggle would have implied.
    await release();
    lines = await waitMarker(
      current => current.filter(line => line.startsWith("child-permission-answer:")).length === 2,
      "the cancelled child permissions",
    );
    assert.equal(lines.filter(line => line.startsWith("child-permission-answer:")).at(-1), "child-permission-answer:cancelled/cancelled");

    // Forms stay explicit under Allow all.
    await returnToRoot();
    await prompt("child:form", "child-form:pending", false);
    const formChild = await announcedChild("Researcher");
    const formViewFrom = await selectChild(client, formChild);
    await waitForCards(
      client,
      chatId,
      formViewFrom,
      cards => cards.some(c => c.kind === "elicitation" && c.mode === "form"),
      "the form card under allow-all",
    );
    assert.ok((await markers()).every(line => !line.startsWith("child-form-answer:")), "no auto form answer");
    const formCard = (latestInteractions(client, chatId, formViewFrom)?.interactions ?? []).find(c => c.kind === "elicitation")!;
    answerElicitation(formCard, { action: "cancel" });
  });
});
