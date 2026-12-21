// 56-04 (SUB-03, SUB-07, SUB-13): the live displayed child on a REAL server.
// A real agent announces children, streams child-addressed chunks, reports
// per-child usage/cost/directories/titles and sends images addressed to the
// child. The connection displaying that child receives child-scoped ops in the
// child's own revision space, exactly one diffed `child-facts` patch per
// displayed-value change, and nothing for a child it does not display.
//
// Each test starts and disposes its own server in beforeEach/afterEach, so the
// process leak guard drains after every test; a failed setup disposes before
// rethrowing (AGENTS.md: never leak a child).
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { startReadyChild, waitForRootTurnSettled, type ChildClient, type ChildFrame, type ChildServer } from "./support/childServerHarness.js";
import { delay } from "./support/ticks.js";

type Row = {
  childId: string;
  title: string;
  stateLabel?: string;
  depth: number;
  hidden: boolean;
};

type Card = { chatId: string; children?: Row[] };


function framesOf(frames: readonly ChildFrame[], predicate: (frame: ChildFrame) => boolean, from = 0): ChildFrame[] {
  return frames.filter((frame, index) => index >= from && predicate(frame));
}

function stringOf(frame: ChildFrame): string {
  return JSON.stringify(frame);
}

function childIdOf(frame: ChildFrame): string | undefined {
  return typeof frame.childId === "string" ? frame.childId : undefined;
}

function factsFrames(frames: readonly ChildFrame[], from: number): ChildFrame[] {
  return framesOf(frames, frame => frame.t === "child-facts", from);
}

function opFrames(frames: readonly ChildFrame[], childId: string | undefined, from: number): ChildFrame[] {
  return framesOf(frames, frame => frame.t === "op" && childIdOf(frame) === childId, from);
}

describe("phase 56 live child (real server, real agent)", () => {
  let server: ChildServer | undefined;
  let client: ChildClient | undefined;
  let chatId = "";

  async function latestRows(): Promise<Row[]> {
    assert.ok(client !== undefined);
    let rows: Row[] = [];
    for (let attempt = 0; attempt < 120; attempt += 1) {
      const overviews = framesOf(client.frames, frame => frame.t === "overview");
      const snapshot = (overviews[overviews.length - 1]?.snapshot ?? {}) as { cards?: Card[] };
      rows = snapshot.cards?.find(card => card.chatId === chatId)?.children ?? [];
      if (rows.length > 0) return rows;
      await delay(25);
    }
    return rows;
  }

  async function waitForRow(title: string): Promise<Row> {
    const expected = title;
    for (let attempt = 0; attempt < 120; attempt += 1) {
      const row = (await latestRows()).find(candidate => candidate.title === expected);
      if (row !== undefined) return row;
      await delay(25);
    }
    assert.fail(`no overview row titled ${expected}`);
  }

  /** Select a child and return the base revision its snapshot installed. */
  async function selectChild(childId: string): Promise<number> {
    assert.ok(client !== undefined);
    const from = client.frames.length;
    client.send({ command: "child/select", projectId: server!.project.projectId, chatId, childId });
    const view = await client.waitFor(
      frame => frame.t === "view" && frame.view === "show-child" && frame.childId === childId,
      `show-child ${childId}`,
      from,
    );
    const snapshot = await client.waitFor(
      frame => frame.t === "snapshot" && frame.childId === childId,
      `child snapshot ${childId}`,
      from,
    );
    assert.equal(view.childId, childId);
    return typeof snapshot.rev === "number" ? snapshot.rev : 0;
  }

  async function returnToRoot(): Promise<void> {
    assert.ok(client !== undefined);
    const from = client.frames.length;
    client.send({ command: "child/select", projectId: server!.project.projectId, chatId });
    await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "root show-chat", from);
    await client.waitFor(frame => frame.t === "snapshot" && frame.childId === undefined, "root snapshot", from);
  }

  async function sendPrompt(text: string, marker: string): Promise<void> {
    assert.ok(client !== undefined && server !== undefined);
    client.send({ command: "chat/send", projectId: server.project.projectId, chatId, text });
    await server.waitForChildMarker(lines => lines.some(line => line.startsWith(marker)), marker);
  }

  /** A held prompt: the agent announces/streams only after the release token,
   * so the test can display the child first and observe the live stream. */
  async function sendHeldPrompt(text: string): Promise<void> {
    assert.ok(client !== undefined && server !== undefined);
    client.send({ command: "chat/send", projectId: server.project.projectId, chatId, text: `hold ${text}` });
    await server.waitForChildMarker(lines => lines.includes("prompt-hold"), "prompt held");
  }

  async function release(): Promise<void> {
    assert.ok(server !== undefined);
    await writeFile(server.releasePath, "go");
  }

  async function waitForOps(childId: string, count: number, from: number): Promise<ChildFrame[]> {
    assert.ok(client !== undefined);
    for (let attempt = 0; attempt < 160; attempt += 1) {
      const ops = opFrames(client.frames, childId, from);
      if (ops.length >= count) return ops;
      await delay(25);
    }
    const ops = opFrames(client.frames, childId, from);
    assert.equal(ops.length, count, `expected ${count} child ops, saw ${ops.length}`);
    return ops;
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

  /** Announce a Researcher with no reported usage and settle the root turn,
   *  for tests that begin from an already-announced child. */
  async function announceResearcher(): Promise<Row> {
    assert.ok(server !== undefined && client !== undefined);
    const from = client.frames.length;
    await sendPrompt("child:announce", "child-announced:Researcher");
    await waitForRootTurnSettled(client, "Root stream one.", from);
    return waitForRow("Researcher");
  }

  it("delivers exactly one child-scoped op per chunk and posts no child-facts frame for text", async function () {
    this.timeout(60_000);
    assert.ok(client !== undefined);

    await sendPrompt("child:announce", "child-announced:Researcher");
    const researcher = await waitForRow("Researcher");
    await sendHeldPrompt("child:stream:3");
    const baseRev = await selectChild(researcher.childId);

    const from = client.frames.length;
    await release();
    await server!.waitForChildMarker(lines => lines.some(line => line.startsWith("child-stream:3")), "child-stream:3");
    const ops = await waitForOps(researcher.childId, 3, from);
    await delay(250);
    const settledOps = opFrames(client.frames, researcher.childId, from);

    assert.equal(settledOps.length, 3, "exactly one child op per chunk");
    assert.deepEqual(settledOps.map(op => op.rev), [baseRev + 1, baseRev + 2, baseRev + 3], "consecutive child revisions");
    assert.equal(factsFrames(client.frames, from).length, 0, "a text-only change posts no child-facts frame");
    assert.deepEqual(opFrames(client.frames, undefined, from), [], "the root's ops never reach the child view");
    const texts = settledOps.map(op => stringOf(op.op as ChildFrame));
    for (const expected of ["child chunk 1", "child chunk 2", "child chunk 3"]) {
      assert.ok(texts.some(text => text.includes(expected)), `missing streamed chunk ${expected}`);
    }
    assert.ok(ops.length >= 3);
  });

  it("patches per-child usage and cost from host facts without summing or defaulting", async function () {
    this.timeout(60_000);
    assert.ok(client !== undefined);

    // Researcher has never reported usage at this point: the activation shows
    // the explicit unknown state, not a fabricated zero.
    await announceResearcher();
    await returnToRoot();
    await sendHeldPrompt("child:usage");
    const researcher = await waitForRow("Researcher");
    const from = client.frames.length;
    client.send({ command: "child/select", projectId: server!.project.projectId, chatId, childId: researcher.childId });
    const view = await client.waitFor(
      frame => frame.t === "view" && frame.view === "show-child" && frame.childId === researcher.childId,
      "show-child researcher",
      from,
    );
    assert.equal(view.usage, null, "a never-reported child keeps usage null");
    assert.ok(!("costLine" in view), "a never-reported child posts no cost line");

    const usageFrom = client.frames.length;
    await release();
    await server!.waitForChildMarker(lines => lines.some(line => line.startsWith("child-usage")), "child-usage");
    for (let attempt = 0; attempt < 120; attempt += 1) {
      if (factsFrames(client.frames, usageFrom).length > 0) break;
      await delay(25);
    }
    await delay(250);
    const facts = factsFrames(client.frames, usageFrom);
    assert.equal(facts.length, 1, "one diffed child-facts frame for the child's own usage");
    const frame = facts[0]!;
    assert.equal(frame.childId, researcher.childId);
    const usage = frame.usage as { used: number; size: number; cost?: { amount: number; currency: string } };
    assert.equal(usage.used, 42);
    assert.equal(usage.size, 200);
    assert.deepEqual(usage.cost, { amount: 0.3, currency: "USD" }, "the child's own cost, never a sum");
    assert.ok(typeof frame.costLine === "string" && frame.costLine.includes("0.3"), "the host cost line names 0.3");
    assert.ok(!JSON.stringify(frame).includes("1.5"), "nothing is summed to 1.50");

    // The root's own usage is unchanged at 1.20.
    await returnToRoot();
    const rootView = framesOf(client.frames, frame => frame.t === "view" && frame.view === "show-chat").pop();
    const rootUsage = rootView?.usage as { used: number; cost?: { amount: number } } | null | undefined;
    assert.equal(rootUsage?.used, 1_200);
    assert.equal(rootUsage?.cost?.amount, 1.2);

    // A second child that reported no cost gets the host unknown-cost label.
    const silent = await waitForRow("Silent");
    const silentFrom = client.frames.length;
    client.send({ command: "child/select", projectId: server!.project.projectId, chatId, childId: silent.childId });
    const silentView = await client.waitFor(
      frame => frame.t === "view" && frame.view === "show-child" && frame.childId === silent.childId,
      "show-child silent",
      silentFrom,
    );
    assert.equal((silentView.usage as { used: number }).used, 5);
    assert.equal(silentView.costLine, "Cost: unknown", "a report without cost is never a numeric");
  });

  it("patches the child's own directories and removes a cleared member", async function () {
    this.timeout(60_000);
    assert.ok(client !== undefined);

    await announceResearcher();
    await returnToRoot();
    const researcher = await waitForRow("Researcher");
    await sendHeldPrompt("child:dirs");
    await selectChild(researcher.childId);
    const from = client.frames.length;
    await release();
    await server!.waitForChildMarker(lines => lines.some(line => line.startsWith("child-dirs:cleared")), "child-dirs:cleared");
    for (let attempt = 0; attempt < 120; attempt += 1) {
      if (factsFrames(client.frames, from).length >= 2) break;
      await delay(25);
    }
    await delay(250);
    const facts = factsFrames(client.frames, from);
    assert.equal(facts.length, 2, "one patch for the set and one for the clear");
    assert.deepEqual(facts[0]!.dirs, { cwd: "/tmp/child-cwd", additionalDirectories: ["/tmp/child-extra"] });
    // A null patch removes the explicit member and returns the field to the
    // documented inheritance instead of retaining the reported value.
    assert.deepEqual(facts[1]!.dirs, {
      cwd: server!.project.canonicalDir,
      additionalDirectories: [],
    });
  });

  it("patches a retitled child and returns to the documented fallback on a null title", async function () {
    this.timeout(60_000);
    assert.ok(client !== undefined);

    await announceResearcher();
    await returnToRoot();
    const researcher = await waitForRow("Researcher");
    await sendHeldPrompt("child:retitle");
    await selectChild(researcher.childId);

    const from = client.frames.length;
    await release();
    await server!.waitForChildMarker(lines => lines.some(line => line.startsWith("child-retitled:fallback")), "child-retitled:fallback");
    for (let attempt = 0; attempt < 120; attempt += 1) {
      if (factsFrames(client.frames, from).length >= 2) break;
      await delay(25);
    }
    await delay(250);
    const facts = factsFrames(client.frames, from);
    assert.equal(facts.length, 2, "one patch per displayed title change");
    assert.equal(facts[0]!.designation, "Subagent · Analyst");
    assert.match(String(facts[1]!.designation), /^Subagent · Subagent \d+$/, "a null title returns to the fallback");
    const fallbackRow = await waitForRow(String(facts[1]!.designation).replace("Subagent · ", ""));
    assert.equal(fallbackRow.title, String(facts[1]!.designation).replace("Subagent · ", ""));
  });

  it("never infers a child's work state from the root turn or a sibling", async function () {
    this.timeout(60_000);
    assert.ok(client !== undefined);

    await returnToRoot();
    await sendPrompt("child:idle:Reader", "child-idle:Reader");
    const rows = await waitForRow("Reader");
    assert.equal(rows.stateLabel, "Idle · finished");
    const researcher = (await latestRows()).find(row => row.title === "Researcher");
    assert.equal(researcher?.stateLabel, "Running", "the root turn and the sibling's idle leave this child running");

    // The root turn ended (the prompt response settled); the running child is
    // still Running and the idle sibling is still Idle.
    await delay(250);
    const after = await latestRows();
    assert.equal(after.find(row => row.title === "Reader")?.stateLabel, "Idle · finished");
    assert.equal(after.find(row => row.title === "Researcher")?.stateLabel, "Running");
  });

  it("delivers a valid child image and the shipped refusal placeholder under the shared budget", async function () {
    this.timeout(60_000);
    assert.ok(client !== undefined);

    await announceResearcher();
    const researcher = await waitForRow("Researcher");
    await sendHeldPrompt("child:image");
    await selectChild(researcher.childId);
    const childId = researcher.childId;
    const from = client.frames.length;
    await release();
    await server!.waitForChildMarker(lines => lines.some(line => line.startsWith("child-image")), "child-image");
    const ops = await waitForOps(childId, 2, from);
    await delay(250);
    const items = opFrames(client.frames, childId, from)
      .map(op => (op.op as { item?: Record<string, unknown> }).item ?? {});
    assert.equal(items.length, 2);
    assert.equal(items[0]!.type, "image");
    assert.ok(String(items[0]!.src).startsWith("data:image/png;base64,"), "the validated image crosses as a host-built data URI");
    assert.equal(items[1]!.type, "placeholder");
    assert.ok(String(items[1]!.label).includes("unrecognized image format"), "the invalid image keeps the shipped refusal copy");

    // No image bytes and no data URL in any root-scoped frame.
    for (const frame of framesOf(client.frames, candidate => childIdOf(candidate) === undefined, from)) {
      const text = stringOf(frame);
      assert.ok(!text.includes("iVBORw0KGgo"), "image bytes leaked into a root-scoped frame");
      assert.ok(!text.includes("data:image"), "a data URL leaked into a root-scoped frame");
    }
    assert.ok(ops.length >= 2);
  });

  it("drops a child's delivery after the connection switches back to the root", async function () {
    this.timeout(60_000);
    assert.ok(client !== undefined);

    await returnToRoot();
    const from = client.frames.length;
    await sendPrompt("child:stream:2", "child-stream:2");
    await delay(400);
    assert.deepEqual(
      framesOf(client.frames, frame => frame.t === "op" && childIdOf(frame) !== undefined, from),
      [],
      "a hidden child's ops are not buffered for this connection",
    );
    assert.equal(factsFrames(client.frames, from).length, 0, "a hidden child posts no facts");
  });
});
