// Extracted from ./serverChildTabs.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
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
import { composeChildRecovery } from "../src/host/childRecoveryCopy.js";
import { startReadyChild, type ChildClient, type ChildFrame, type ChildServer, announcedChildId } from "./support/childServerHarness.js";

const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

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

const UNREACHABLE_COPY = composeChildRecovery({ kind: "unreachable" });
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

  it("restores the child's partial form values and drops values for settled cards only", async function () {
    this.timeout(180_000);
    assert.ok(client !== undefined && server !== undefined);
    await prompt("child:forms", "child-forms:pending");
    const researcher = await announcedChild("Researcher");
    const silent = await announcedChild("Silent");
    const token = tokenOf(client);

    const xFrom = await selectChild(client, researcher);
    const xFrame = await waitForCards(client, chatId, xFrom, cards => cards.some(card => card.childId === researcher && card.mode === "form"), "the Researcher form");
    const xCard = formCard(xFrame, researcher);
    send(client, "chat/partial-form", { childId: researcher, interactionId: xCard.interactionId, values: { note: "typed-x" } });
    await delay(150);
    await returnToRoot(client);
    const yFrom = await selectChild(client, silent);
    const yFrame = await waitForCards(client, chatId, yFrom, cards => cards.some(card => card.childId === silent && card.mode === "form"), "the Silent form");
    const yCard = formCard(yFrame, silent);
    send(client, "chat/partial-form", { childId: silent, interactionId: yCard.interactionId, values: { note: "typed-y" } });
    await delay(150);
    await selectChild(client, researcher);

    // Refresh: the child snapshot + interaction set re-post BOTH pending forms'
    // saved values under this tab's own {chat, child, interaction} keys.
    client.ws.close();
    client = await resume(token);
    const from = 0;
    await client.waitFor(frame => frame.t === "view" && frame.view === "show-child" && frame.childId === researcher, "resumed child", from);
    const restored = await waitForCards(
      client,
      chatId,
      from,
      cards => cards.some(card => card.interactionId === xCard.interactionId),
      "the restored Researcher form",
    );
    assert.deepEqual(restored.partialForms?.[xCard.interactionId], { note: "typed-x" }, "the displayed child's value survives the refresh");

    await returnToRoot(client);
    const silentFrom = await selectChild(client, silent);
    const silentRestored = await waitForCards(
      client,
      chatId,
      silentFrom,
      cards => cards.some(card => card.interactionId === yCard.interactionId),
      "the restored Silent form",
    );
    assert.deepEqual(silentRestored.partialForms?.[yCard.interactionId], { note: "typed-y" }, "the other child keeps its own value");
  });
});
