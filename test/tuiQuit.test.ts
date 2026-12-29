// The ways out of the terminal client: an own server, a draft in the box, and
// what the next start or the kept texts know about it.

import assert from "node:assert/strict";
import { closeSync, openSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openKeptTexts } from "../src/tui/keptText.js";
import { startOwnServer, type OwnServer } from "../src/tui/ownServer.js";
import { ECHO_AGENT_DEF, filterMenu, startChatFromMenu, startTui, type RunningTui, CONNECTED } from "./support/tuiHarness.js";
import { KEYS, type VirtualTerminal } from "./support/virtualTerminal.js";
import { waitForAsync } from "./support/waitFor.js";
import { delay } from "./support/ticks.js";


describe("terminal client: quitting with an own server", function () {
  this.timeout(60_000);
  let root: string;
  let project: string;
  let kept: string;
  let real: OwnServer | undefined;
  let fd: number;
  let tui: RunningTui | undefined;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "tui-quit-"));
    project = join(root, "project");
    kept = join(root, "kept.json");
    await mkdir(project);
    await writeFile(join(root, "agents.json"), JSON.stringify({ echo: ECHO_AGENT_DEF }));
    fd = openSync(join(root, "log"), "a");
    real = undefined;
  });

  afterEach(async () => {
    await tui?.quit();
    await real?.stop();
    closeSync(fd);
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const start = (): VirtualTerminal => {
    const state = join(root, "state");
    tui = startTui({ kind: "own", serverArgs: [] }, {
      rows: 30, project, keptTextsPath: kept,
      startServer: async args => {
        real = await startOwnServer({
          serverPath: join(process.cwd(), "dist-test/src/server/main.js"),
          args, logFd: fd, logPath: join(root, "log"),
          env: { ...process.env, SCHALTPULT_STATE_DIR: state, SCHALTPULT_CONFIG: join(root, "agents.json") },
        });
        // Released, but still ours to stop at the end of the test.
        return { ...real, release: async () => true };
      },
    });
    return tui.terminal;
  };

  async function chat(t: VirtualTerminal): Promise<void> {
    await t.waitForText(CONNECTED);
    await startChatFromMenu(t, "Echo", { consent: "click" });
  }

  for (const how of ["keep the server", "usual"] as const) {
    it(`keeps the draft in the kept texts after quitting with "${how}"`, async () => {
      let t = start();
      await chat(t);
      t.type("HALF WRITTEN THOUGHT");
      await t.waitForText("HALF WRITTEN THOUGHT");
      if (how === "usual") await tui!.quit();
      else {
        await filterMenu(t, how);
        await waitForAsync(() => tui!.ended() !== undefined, "the client to end", { timeoutMs: 10_000, intervalMs: 50 });
        assert.equal(tui!.ended(), null);
      }
      const texts = (await openKeptTexts(kept, () => {})).list(project).map(entry => entry.text);
      if (how === "usual") {
        assert.equal(texts.includes("HALF WRITTEN THOUGHT"), false, "the server keeps the draft when it stops");
        return;
      }
      assert.ok(texts.includes("HALF WRITTEN THOUGHT"), "a server that keeps running does not offer the draft again");
    });
  }

  it("warns about scheduled messages before quitting", async () => {
    const t = start();
    await chat(t);
    t.type("for later");
    await t.waitForText("for later");
    await t.click("F5 menu");
    await t.click("Write & read");
    await t.waitForText("Send later");
    await t.click("Send later");
    await t.waitForText("For example");
    t.type("20m");
    // The question ignores an answer this long after it appears.
    await delay(300);
    t.press(KEYS.enter);
    await delay(300);
    t.press(KEYS.enter);
    await t.waitForText(/1 scheduled/);
    t.press(KEYS.ctrlC);
    const screen = await t.waitForText(/Press Ctrl\+C again/);
    assert.match(screen, /1 scheduled message will not be sent on time\./);
    assert.match(screen, /The menu can keep the server running\./);
  });
});
