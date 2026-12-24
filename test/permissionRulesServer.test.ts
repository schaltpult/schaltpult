// "Always allow" rules through a real server and a real agent process, in both
// protocol versions: offered, saved, applied, listed and removed.

import assert from "node:assert/strict";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdir, realpath, symlink } from "node:fs/promises";
import { join } from "node:path";
import { startTuiServer, type TuiServer } from "./support/tuiHarness.js";
import { launchViaConsent } from "./support/standaloneApi.js";
import type { Frame } from "./support/wsClient.js";

type Pending = { interactionId: string; requestId: string | number; generation: number; rule?: { optionId: string; title: string; lines: string[] } };
type Settled = { autoPicked: boolean; autoApprovalSource?: string; autoApprovalRule?: string; chosenOptionId?: string };

describe("always-allow rules on the server", function () {
  this.timeout(60_000);
  let server: TuiServer;
  let project = "";

  beforeEach(async () => {
    server = await startTuiServer();
    project = await realpath(server.projectDir);
  });
  afterEach(async () => { await server.dispose(); });

  /** One chat; `ask` sends a request and says what became of it. */
  async function chat(agent: "smoke" | "scripted") {
    const { browser, projectId } = server;
    const { chatId } = await launchViaConsent(browser, projectId, agent, { fromPresentedChat: true });
    await server.runtime.waitForChatReady(chatId);
    const version2 = agent === "scripted";
    const interactions = (frame: Frame): boolean => frame.t === "interactions" && frame.chatId === chatId;
    let answered = 0;
    async function ask(toolCall: Record<string, unknown>, subject?: Record<string, unknown>): Promise<{ pending: Pending } | { settled: Settled }> {
      const from = browser.frames.length;
      const body = version2 ? subject ?? { type: "tool_call", toolCall: { toolCallId: `r${answered}`, title: "Rule request", ...toolCall } } : toolCall;
      server.send(chatId, `rule-request ${JSON.stringify(body)}`);
      let frame = await browser.waitFor(entry => interactions(entry)
        && ((entry.interactions as unknown[]).length > 0 || (entry.settled as unknown[]).length > answered), "the request", from);
      // A request that is answered at once is published as open for a moment.
      const done = browser.frames.indexOf(frame) + 1;
      if ((frame.interactions as unknown[]).length > 0) {
        frame = await browser.waitFor(entry => interactions(entry) && (entry.interactions as unknown[]).length === 0, "an automatic answer", done, 200).catch(() => frame);
      }
      const [pending] = frame.interactions as Pending[];
      if (pending !== undefined) return { pending: { ...pending, generation: Number(frame.generation) } };
      answered++;
      await browser.waitFor(entry => interactions(entry) && (entry.settled as unknown[]).length === answered, "the record", from);
      return { settled: (frame.settled as Settled[]).at(-1)! };
    }
    async function answer(card: Pending, extra: Record<string, unknown> = {}): Promise<void> {
      const from = browser.frames.length;
      browser.send({ command: "chat/permission-answer", projectId, chatId, interactionId: card.interactionId, requestId: card.requestId, generation: card.generation, optionId: "allow", ...extra });
      await browser.waitFor(entry => interactions(entry) && (entry.interactions as unknown[]).length === 0, "the answer", from);
      answered++;
    }
    return { ask, answer };
  }
  const pendingOf = (result: { pending: Pending } | { settled: Settled }): Pending => {
    assert.ok("pending" in result, "the user is asked");
    return result.pending;
  };
  const rulesFrame = (from: number): Promise<Frame> => server.browser.waitFor(frame => frame.t === "permission-rules", "the rules", from);

  for (const agent of ["smoke", "scripted"] as const) {
    it(`saves a command rule on the card, applies it and removes it (${agent === "smoke" ? "ACP v1" : "ACP v2"})`, async () => {
      const { ask, answer } = await chat(agent);
      const make = { kind: "execute", rawInput: { command: "npm test", description: "Tests" } };
      const first = pendingOf(await ask(make));
      assert.equal(first.rule?.title, "This exact command");
      assert.equal(first.rule?.optionId, "allow");
      assert.ok(first.rule!.lines.includes("Command: npm test"));
      assert.ok(first.rule!.lines.includes(`Runs in: ${project}`));
      let from = server.browser.frames.length;
      await answer(first, { remember: true });
      const saved = (await rulesFrame(from)).rules as { id: string; lines: string[] }[];
      assert.equal(saved.length, 1);

      const again = await ask({ ...make, rawInput: { command: "npm test", description: "Other words" } });
      assert.ok("settled" in again, "not asked again");
      assert.equal(again.settled.autoPicked, true);
      assert.equal(again.settled.chosenOptionId, "allow");
      assert.equal(again.settled.autoApprovalSource, "rule");
      assert.equal(again.settled.autoApprovalRule, "This exact command, command: npm test");

      await answer(pendingOf(await ask({ ...make, rawInput: { command: "npm test && rm -rf x" } })));
      await answer(pendingOf(await ask({ ...make, title: "npm test", rawInput: { command: "npm test", env: { PATH: "/tmp" } } })));
      await answer(pendingOf(await ask({ ...make, rawInput: { command: "npm test", cwd: "/" } })));

      from = server.browser.frames.length;
      server.browser.send({ command: "settings/permission-rule-remove", projectId: server.projectId, id: saved[0]!.id });
      assert.deepEqual((await rulesFrame(from)).rules, []);
      const after = pendingOf(await ask(make));
      from = server.browser.frames.length;
      await answer(after);
      server.browser.send({ command: "settings/permission-rules", projectId: server.projectId });
      assert.deepEqual((await rulesFrame(from)).rules, [], "a plain answer saves nothing");
    });

    it(`applies a read rule to files inside the project only (${agent === "smoke" ? "ACP v1" : "ACP v2"})`, async () => {
      writeFileSync(join(project, "a.ts"), "");
      await mkdir(join(project, "src"));
      await symlink("/etc", join(project, "etc"));
      const { ask, answer } = await chat(agent);
      const read = (...locations: unknown[]) => ({ kind: "read", rawInput: {}, locations });
      const first = pendingOf(await ask(read({ path: join(project, "a.ts") })));
      assert.equal(first.rule?.title, "Read and search in this project");
      const from = server.browser.frames.length;
      await answer(first, { remember: true });
      await rulesFrame(from);
      const file = join(server.runtime.stateDir, "permission-rules.json");
      assert.equal(statSync(file).mode & 0o777, 0o600);
      assert.ok(readFileSync(file, "utf8").includes('"read"'));

      const inside = await ask(read({ path: join(project, "src") }, { path: join(project, "a.ts") }));
      assert.ok("settled" in inside);
      assert.equal(inside.settled.autoApprovalRule, "Read and search in this project");
      for (const request of [
        read(), { kind: "read", rawInput: { path: "a.ts" } },
        read({ path: join(project, "etc/passwd") }),
        read({ path: `${project}/../x` }),
        read({ path: join(project, "a.ts") }, { path: "/etc/passwd" }),
        // The SDK drops a location it cannot read; the rule still sees it.
        read({ path: join(project, "a.ts") }, { path: 5 }),
        read({ path: join(project, "a.ts") }, { path: "etc/passwd" }),
      ]) {
        const card = pendingOf(await ask(request));
        assert.equal(card.rule, undefined, "and no rule is offered");
        await answer(card);
      }
      writeFileSync(file, "{ broken");
      await answer(pendingOf(await ask(read({ path: join(project, "a.ts") }))));
    });
  }

  it("sees a field of an ACP v2 command that the SDK drops", async () => {
    const { ask, answer } = await chat("scripted");
    const command = (more: object) => ask({}, { type: "command", command: "make", cwd: project, toolCallId: "x", ...more });
    const from = server.browser.frames.length;
    await answer(pendingOf(await command({})), { remember: true });
    await rulesFrame(from);
    assert.ok("settled" in await command({}));
    const other = pendingOf(await command({ env: { PATH: "/tmp" } }));
    assert.ok(other.rule!.lines.some(line => line.includes('"PATH":"/tmp"')));
    await answer(other);
  });

  it("asks without a single allow_once answer, and refuses a rule the card does not offer", async () => {
    const { ask, answer } = await chat("smoke");
    const make = { kind: "execute", rawInput: { command: "make" } };
    const from = server.browser.frames.length;
    await answer(pendingOf(await ask(make)), { remember: true });
    await rulesFrame(from);
    const always = { optionId: "allow", name: "Always", kind: "allow_always" };
    const once = { optionId: "allow", name: "Once", kind: "allow_once" };
    for (const options of [[always], [once, { ...once, optionId: "b" }], [once, always]]) {
      const card = pendingOf(await ask({ ...make, options }));
      assert.equal(card.rule, undefined);
      // Refused: the card stays open and takes a plain answer.
      server.browser.send({ command: "chat/permission-answer", projectId: server.projectId, chatId: chatOf(), interactionId: card.interactionId, requestId: card.requestId, generation: card.generation, optionId: "allow", remember: true });
      await answer(card);
    }
    function chatOf(): string {
      return String(server.browser.frames.filter(frame => frame.t === "interactions").at(-1)!.chatId);
    }
    const last = server.browser.frames.length;
    server.browser.send({ command: "settings/permission-rules", projectId: server.projectId });
    assert.equal(((await rulesFrame(last)).rules as unknown[]).length, 1);
  });
});
