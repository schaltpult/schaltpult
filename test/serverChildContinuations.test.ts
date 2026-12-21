// 56-11 (SUB-03, SUB-05, SUB-13, AM-09, AM-14, T-56-30/31/32/34): child
// stored locations, captured bodies and scope on a REAL server + REAL agent.
// Every request is scoped by THIS connection's displayed child; the item is
// re-read live, the location resolves against the call's receipt-time cwd and
// captures come back only to the child-bound owner. Each test starts and
// disposes its own server, so no child leaks (AGENTS.md).
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  startReadyChild,
  waitForRootTurnSettled,
  type ChildClient,
  type ChildFrame,
  type ChildServer,
  latestRows as sharedLatestRows,
  waitForLatestRow,
} from "./support/childServerHarness.js";
import { delay } from "./support/ticks.js";


type Row = { childId: string; title: string };

type ToolItemFrame = {
  type: "tool";
  toolCallId: string;
  receiptCwd?: string;
  locations?: { path: string; line?: number }[];
  diffs?: { path: string; oldText: string | null; newText: string; oldTruncated: boolean; newTruncated: boolean }[];
  rawInput?: string;
  rawOutput?: string;
  rawOutputTruncated?: boolean;
};

function framesOf(frames: readonly ChildFrame[], predicate: (frame: ChildFrame) => boolean, from = 0): ChildFrame[] {
  return frames.filter((frame, index) => index >= from && predicate(frame));
}

const latestRows = (client: ChildClient, chatId: string): Row[] => sharedLatestRows<Row>(client, chatId);

const waitForRow = (client: ChildClient, chatId: string, title: string): Promise<Row> =>
  waitForLatestRow<Row>(client, chatId, title, 120);

describe("phase 56 child continuations (real server, real agent)", () => {
  let server: ChildServer | undefined;
  let client: ChildClient | undefined;
  let chatId = "";

  const projectId = (): string => {
    assert.ok(server !== undefined);
    return server.project.projectId;
  };

  async function promptRoot(text: string, marker: string): Promise<void> {
    assert.ok(client !== undefined && server !== undefined);
    const from = client.frames.length;
    client.send({ command: "chat/send", projectId: projectId(), chatId, text });
    await server.waitForChildMarker(lines => lines.includes(marker), marker);
    await waitForRootTurnSettled(client, "", from).catch(() => undefined);
  }

  async function displayChild(title = "Researcher"): Promise<string> {
    assert.ok(client !== undefined);
    const row = await waitForRow(client, chatId, title);
    const from = client.frames.length;
    client.send({ command: "child/select", projectId: projectId(), chatId, childId: row.childId });
    await client.waitFor(
      frame => frame.t === "view" && frame.view === "show-child" && frame.childId === row.childId,
      `show-child ${title}`,
      from,
    );
    return row.childId;
  }

  async function waitForChildTool(childId: string, toolCallId: string): Promise<ToolItemFrame> {
    assert.ok(client !== undefined);
    for (let attempt = 0; attempt < 120; attempt += 1) {
      const snapshot = framesOf(
        client.frames,
        frame => frame.t === "snapshot" && frame.childId === childId,
      ).at(-1);
      const items = (snapshot?.items as unknown[] | undefined) ?? [];
      const item = items.find(
        (candidate): candidate is ToolItemFrame =>
          typeof candidate === "object" && candidate !== null &&
          (candidate as { type?: unknown }).type === "tool" &&
          (candidate as { toolCallId?: unknown }).toolCallId === toolCallId,
      );
      if (item !== undefined) return item;
      await delay(25);
    }
    assert.fail(`no ${toolCallId} in the displayed child's snapshot`);
  }

  async function returnToRoot(): Promise<void> {
    assert.ok(client !== undefined);
    const from = client.frames.length;
    client.send({ command: "child/select", projectId: projectId(), chatId });
    await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "root show-chat", from);
  }

  function openLocation(toolCallId: string, locationIndex: number): void {
    assert.ok(client !== undefined);
    client.send({ command: "tool/open-location", projectId: projectId(), chatId, toolCallId, locationIndex });
  }

  function openCardLocation(interactionId: string, index: number): void {
    assert.ok(client !== undefined);
    client.send({ command: "tool/open-location", projectId: projectId(), chatId, interactionId, index });
  }

  function capturedBody(body: Record<string, unknown>): void {
    assert.ok(client !== undefined);
    client.send({ command: "captured/body", projectId: projectId(), tabId: client.tabId, chatId, ...body });
  }

  async function waitForCapturedAnswer(
    toolCallId: string,
    from: number,
  ): Promise<ChildFrame> {
    assert.ok(client !== undefined);
    return client.waitFor(
      frame => frame.t === "captured/answer" && frame.toolCallId === toolCallId,
      `captured answer ${toolCallId}`,
      from,
    );
  }

  async function waitForRefusal(toolCallId: string, from: number): Promise<ChildFrame> {
    assert.ok(client !== undefined);
    return client.waitFor(
      frame => frame.t === "captured/refused" && frame.toolCallId === toolCallId,
      `captured refusal ${toolCallId}`,
      from,
    );
  }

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

  it("opens the displayed child's contained location and refuses the outside one with no read", async function () {
    this.timeout(90_000);
    assert.ok(client !== undefined && server !== undefined);
    await promptRoot("child:tool", "child-tool:ready");
    const childId = await displayChild();
    const tool = await waitForChildTool(childId, "smoke-child-tool");
    assert.equal(tool.locations?.length, 2);

    const from = client.frames.length;
    openLocation("smoke-child-tool", 0);
    const opened = await client.waitFor(frame => frame.t === "files/open", "contained open", from);
    assert.equal(opened.path, "src/inside.ts");
    assert.equal(opened.line, 3);

    const refusedFrom = client.frames.length;
    openLocation("smoke-child-tool", 1);
    const refused = await client.waitFor(
      frame => frame.t === "files/refused" && frame.request === "read",
      "outside refusal",
      refusedFrom,
    );
    assert.equal(refused.reason, "outside-project");
    assert.equal(refused.path, undefined, "no agent path is echoed on the refusal");
    await delay(200);
    assert.equal(
      framesOf(client.frames, frame => frame.t === "files/content" || frame.t === "files/listing", refusedFrom).length,
      0,
      "a refused stored location performs no filesystem read",
    );
  });

  it("keeps each child call on its own receipt-time cwd across a later directory change", async function () {
    this.timeout(90_000);
    assert.ok(client !== undefined);
    await promptRoot("child:tool:late", "child-tool:late");
    const childId = await displayChild();
    await waitForChildTool(childId, "smoke-child-tool");
    await waitForChildTool(childId, "smoke-child-late-tool");

    const from = client.frames.length;
    openLocation("smoke-child-tool", 0);
    const early = await client.waitFor(
      frame => frame.t === "files/open" && frame.path === "src/inside.ts",
      "the earlier call keeps its own cwd",
      from,
    );
    assert.equal(early.line, 3);

    openLocation("smoke-child-late-tool", 0);
    const late = await client.waitFor(
      frame => frame.t === "files/open" && frame.path === "late/notes.txt",
      "the later call resolves against the patched cwd",
      from,
    );
    assert.equal(late.line, 2);
  });

  it("carries each child tool call's receipt cwd on snapshot frames after a dir change", async function () {
    this.timeout(90_000);
    assert.ok(client !== undefined && server !== undefined);
    await promptRoot("child:tool:relative-late", "child-tool:relative-late");
    const childId = await displayChild();
    const early = await waitForChildTool(childId, "smoke-child-relative-tool");
    const late = await waitForChildTool(childId, "smoke-child-relative-late-tool");
    const lateDir = join(server.project.canonicalDir, "late");
    assert.equal(early.receiptCwd, server.project.canonicalDir, "the earlier call keeps the project receipt cwd");
    assert.equal(late.receiptCwd, lateDir, "the later call carries the patched receipt cwd");
    const snapshot = framesOf(
      client.frames,
      frame => frame.t === "snapshot" && (frame as { childId?: string }).childId === childId,
    ).at(-1);
    assert.ok(snapshot !== undefined && JSON.stringify(snapshot).includes(`"receiptCwd":"${server.project.canonicalDir}"`));
    const facts = framesOf(
      client.frames,
      frame => ((frame.t === "child-facts" && (frame as { childId?: string }).childId === childId)
        || (frame.t === "view" && frame.view === "show-child" && (frame as { childId?: string }).childId === childId)),
    ).at(-1) as { dirs?: { cwd?: string } } | undefined;
    assert.equal(facts?.dirs?.cwd, lateDir, "the child's current dir moved past the earlier call");
  });

  it("carries the receipt-time cwd on live child append ops", async function () {
    this.timeout(90_000);
    assert.ok(client !== undefined && server !== undefined);
    const from = client.frames.length;
    client.send({ command: "chat/send", projectId: projectId(), chatId, text: "child:tool:live-relative-late" });
    const row = await waitForRow(client, chatId, "Researcher");
    const childId = row.childId;
    const selectFrom = client.frames.length;
    client.send({ command: "child/select", projectId: projectId(), chatId, childId });
    await client.waitFor(
      frame => frame.t === "view" && frame.view === "show-child" && (frame as { childId?: string }).childId === childId,
      "show-child",
      selectFrom,
    );
    await writeFile(server.releasePath, "go");
    const appendOf = (toolCallId: string) => (frame: ChildFrame): boolean => {
      if (frame.t !== "op" || (frame as { childId?: string }).childId !== childId) return false;
      const op = (frame as { op?: { kind?: string; item?: { type?: string; toolCallId?: string } } }).op;
      return op?.kind === "append" && op.item?.type === "tool" && op.item.toolCallId === toolCallId;
    };
    const early = await client.waitFor(appendOf("smoke-child-live-tool"), "live early append", from);
    const late = await client.waitFor(appendOf("smoke-child-live-late-tool"), "live late append", from);
    const earlyItem = (early as { op: { item: ToolItemFrame } }).op.item;
    const lateItem = (late as { op: { item: ToolItemFrame } }).op.item;
    const lateDir = join(server.project.canonicalDir, "late");
    assert.equal(earlyItem.receiptCwd, server.project.canonicalDir);
    assert.equal(lateItem.receiptCwd, lateDir);
    const facts = framesOf(
      client.frames,
      frame => frame.t === "child-facts" && (frame as { childId?: string }).childId === childId,
    ).at(-1) as { dirs?: { cwd?: string } } | undefined;
    assert.equal(facts?.dirs?.cwd, lateDir);
    assert.equal(earlyItem.receiptCwd, server.project.canonicalDir, "the early append is never retargeted");
  });

  it("opens a stored location from a permission card only while that card belongs to the displayed child", async function () {
    this.timeout(90_000);
    assert.ok(client !== undefined && server !== undefined);
    const from = client.frames.length;
    client.send({ command: "chat/send", projectId: projectId(), chatId, text: "child:tool:permission" });
    await server.waitForChildMarker(lines => lines.includes("child-permission:Researcher"), "the child card");
    const childId = await displayChild();
    const cards = await client.waitFor(
      frame => frame.t === "interactions" &&
        Array.isArray(frame.interactions) &&
        (frame.interactions as { childId?: string }[]).some(card => card.childId === childId),
      "the displayed child's card",
      from,
    );
    const card = (cards.interactions as { interactionId: string; childId?: string }[])
      .find(candidate => candidate.childId === childId);
    assert.ok(card !== undefined);

    const openFrom = client.frames.length;
    openCardLocation(card.interactionId, 0);
    const opened = await client.waitFor(frame => frame.t === "files/open", "the card location", openFrom);
    assert.equal(opened.path, "src/permitted.ts");
    assert.equal(opened.line, 7);

    await writeFile(server.releasePath, "go");
  });

  it("serves the child's diff and raw bodies to its child-bound handle and reports truncation honestly", async function () {
    this.timeout(90_000);
    assert.ok(client !== undefined);
    await promptRoot("child:tool", "child-tool:ready");
    const childId = await displayChild();
    await waitForChildTool(childId, "smoke-child-tool");

    // Diff side: one answer, then the body for the exact owner.
    const answerFrom = client.frames.length;
    capturedBody({ toolCallId: "smoke-child-tool", diffIndex: 0 });
    const answerOrRefusal = await client.waitFor(
      frame => (frame.t === "captured/answer" || frame.t === "captured/refused") && frame.toolCallId === "smoke-child-tool",
      "captured answer smoke-child-tool",
      answerFrom,
    );
    assert.equal(answerOrRefusal.t, "captured/answer", `unexpected refusal: ${String(answerOrRefusal.reason)}`);
    const answer = answerOrRefusal;
    assert.equal(answer.kind, "diff");
    assert.equal(answer.childId, childId, "the answer is bound to the displayed child");
    const token = String(answer.token);
    client.send({ command: "captured/resolve", projectId: projectId(), tabId: client.tabId, chatId, toolCallId: "smoke-child-tool", diffIndex: 0, token, childId });
    const body = await client.waitFor(frame => frame.t === "captured/body", "the captured diff body", answerFrom);
    assert.equal(body.kind, "diff");
    assert.equal(body.oldText, "old captured line");
    assert.equal(body.newText, "new captured line");

    // Raw input: the exact captured text through the copy path.
    const copyFrom = client.frames.length;
    capturedBody({ toolCallId: "smoke-child-tool", field: "input", childId });
    const rawAnswer = await waitForCapturedAnswer("smoke-child-tool", copyFrom);
    assert.equal(rawAnswer.field, "input");
    client.send({
      command: "captured/copy", projectId: projectId(), tabId: client.tabId, chatId, toolCallId: "smoke-child-tool",
      field: "input", token: String(rawAnswer.token), childId,
    });
    const copyText = await client.waitFor(frame => frame.t === "captured/copy-text", "the copy text", copyFrom);
    assert.equal(copyText.text, '{"path":"src/inside.ts"}');
    client.send({
      command: "captured/copy-result", projectId: projectId(), tabId: client.tabId, chatId, toolCallId: "smoke-child-tool",
      field: "input", outcome: "copied", childId,
    });
    const outcome = await client.waitFor(frame => frame.t === "captured/copy-outcome", "the copy outcome", copyFrom);
    assert.equal(outcome.outcome, "copied");

    // Truncation: a capped raw output and a truncated diff side refuse with the
    // shipped codes and mint nothing.
    const truncatedFrom = client.frames.length;
    capturedBody({ toolCallId: "smoke-child-tool", field: "output" });
    const rawRefusal = await waitForRefusal("smoke-child-tool", truncatedFrom);
    assert.equal(rawRefusal.reason, "truncated");
    assert.equal("token" in rawRefusal, false);
    capturedBody({ toolCallId: "smoke-child-tool", diffIndex: 1 });
    const diffRefusal = await waitForRefusal("smoke-child-tool", truncatedFrom);
    assert.equal(diffRefusal.reason, "truncated");
    assert.equal("token" in diffRefusal, false);
  });

  it("refuses cross-scope, foreign, wrong-side and stale requests with zero mints", async function () {
    this.timeout(90_000);
    assert.ok(client !== undefined && server !== undefined);
    await promptRoot("child:tool", "child-tool:ready");
    const childId = await displayChild();
    await waitForChildTool(childId, "smoke-child-tool");

    // Mint one child handle; every later refusal must add no answer.
    const mintFrom = client.frames.length;
    capturedBody({ toolCallId: "smoke-child-tool", diffIndex: 0 });
    const answer = await waitForCapturedAnswer("smoke-child-tool", mintFrom);
    const token = String(answer.token);

    // Root-owned item from the child view: the scope is the displayed child.
    const crossFrom = client.frames.length;
    capturedBody({ toolCallId: "smoke-root-tool", field: "input" });
    const cross = await waitForRefusal("smoke-root-tool", crossFrom);
    assert.equal(cross.reason, "child-scope-unavailable");

    // Wrong side and an unknown handle both end stale.
    client.send({
      command: "captured/resolve", projectId: projectId(), chatId, toolCallId: "smoke-child-tool",
      field: "input", token, childId,
    });
    const wrongSide = await waitForRefusal("smoke-child-tool", crossFrom + 1);
    assert.equal(wrongSide.reason, "stale");
    client.send({
      command: "captured/resolve", projectId: projectId(), chatId, toolCallId: "smoke-child-tool",
      diffIndex: 0, token: "not-a-handle", childId,
    });
    const staleFrom = client.frames.length;
    const stale = await waitForRefusal("smoke-child-tool", staleFrom);
    assert.equal(stale.reason, "stale");

    // A child claim while the root is displayed is refused whole.
    await returnToRoot();
    const forgedFrom = client.frames.length;
    capturedBody({ toolCallId: "smoke-child-tool", diffIndex: 0, childId });
    const forged = await waitForRefusal("smoke-child-tool", forgedFrom);
    assert.equal(forged.reason, "stale");

    // The child-only call id exists in no root item: child-scope-unavailable.
    const rootScopeFrom = client.frames.length;
    capturedBody({ toolCallId: "smoke-child-only", diffIndex: 0 });
    const rootScope = await waitForRefusal("smoke-child-only", rootScopeFrom);
    assert.equal(rootScope.reason, "child-scope-unavailable");

    // A second connection sees the same child-scoped refusal from its root view.
    const other = await server.connect();
    try {
      const otherFrom = other.frames.length;
      other.send({
        command: "captured/body", projectId: projectId(), tabId: other.tabId, chatId,
        toolCallId: "smoke-child-tool", diffIndex: 0,
      });
      const foreign = await other.waitFor(
        frame => frame.t === "captured/refused" && frame.toolCallId === "smoke-child-tool",
        "the second connection's refusal",
        otherFrom,
      );
      assert.equal(foreign.reason, "child-scope-unavailable");
      assert.equal(other.frames.filter(frame => frame.t === "captured/answer").length, 0);
    } finally {
      other.ws.close();
    }

    await delay(250);
    const answers = framesOf(client.frames, frame => frame.t === "captured/answer", mintFrom);
    assert.equal(answers.length, 1, "only the one authorized request minted a handle");
  });

  it("projects only the displayed scope's tool items: a root-view request for a child call is refused by the shared validator", async function () {
    this.timeout(90_000);
    assert.ok(client !== undefined);
    await promptRoot("child:tool", "child-tool:ready");
    const childId = await displayChild();
    await waitForChildTool(childId, "smoke-child-only");
    await returnToRoot();

    const from = client.frames.length;
    openLocation("smoke-child-only", 0);
    await delay(300);
    assert.equal(
      framesOf(client.frames, frame => frame.t === "files/open" || frame.t === "files/refused", from).length,
      0,
      "the root view has no stored item for a child-only call id",
    );
  });
});
