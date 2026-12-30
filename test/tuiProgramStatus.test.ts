// What the terminal client tells the terminal (OSC 7501) when the agent asked
// something and its work is over, on a real server.

import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { launchViaConsent } from "./support/standaloneApi.js";
import { CONNECTED, disposeTui, joinTui, pastGuard, startTuiServer, type RunningTui, type TuiServer } from "./support/tuiHarness.js";
import { KEYS } from "./support/virtualTerminal.js";
import { waitForAsync } from "./support/waitFor.js";
import { delay } from "./support/ticks.js";

describe("terminal client: status after a request", function () {
  this.timeout(40_000);
  let server: TuiServer;
  let tuis: RunningTui[] = [];

  afterEach(async () => {
    for (const tui of tuis) await disposeTui(undefined, tui);
    tuis = [];
    await disposeTui(server, undefined);
  });

  async function open(project: string): Promise<RunningTui> {
    const tui = joinTui(server, { rows: 30, project });
    tuis.push(tui);
    await tui.terminal.waitForText(CONNECTED);
    return tui;
  }
  const last = (tui: RunningTui) => tui.terminal.statuses().at(-1)?.state;
  const becomes = (tui: RunningTui, state: string) => waitForAsync(async () => last(tui) === state, `status ${state}, not ${last(tui)}`);

  /** The client that is watched shows the project of the chat, or another one. */
  async function start(prompt: string, other: boolean): Promise<{ tui: RunningTui }> {
    server = await startTuiServer();
    const elsewhere = join(server.projectDir, "other-place");
    await mkdir(elsewhere);
    const { chatId } = await launchViaConsent(server.browser, server.projectId, "scripted", { fromPresentedChat: true });
    await server.runtime.waitForChatReady(chatId);
    const tui = await open(other ? elsewhere : server.projectDir);
    await tui.terminal.waitForText("Chat 1");
    tui.terminal.press(KEYS.focusOut);
    server.send(chatId, prompt);
    await becomes(tui, "blocked");
    return { tui };
  }

  async function endsQuietly(tui: RunningTui): Promise<void> {
    await becomes(tui, "done");
    tui.terminal.press(KEYS.end);
    await becomes(tui, "idle");
  }

  for (const other of [false, true]) {
    const where = other ? "another project" : "the open project";

    for (const [prompt, what] of [["permission-left", "chat"], ["subagents-left", "subagent"]] as const) {
      it(`is done when a ${what} of ${where} ended without withdrawing its request`, async () => {
        const { tui } = await start(prompt, other);
        await endsQuietly(tui);
      });
    }

    for (const [prompt, what] of [["permission", "chat"], ["subagents", "subagent"]] as const) {
      it(`is done when the request of a ${what} of ${where} was answered`, async () => {
        const { tui } = await start(prompt, other);
        const { terminal } = await open(server.projectDir);
        await terminal.waitForText("Chat 1");
        if (what === "subagent") await terminal.click("Researcher");
        await terminal.waitForText("The agent asks for permission");
        await pastGuard();
        await terminal.click("Allow");
        await endsQuietly(tui);
      });
    }

    it(`stays blocked by a question of background work in ${where}`, async () => {
      const { tui } = await start("background-question", other);
      await delay(700);
      assert.equal(last(tui), "blocked");
    });
  }
});
