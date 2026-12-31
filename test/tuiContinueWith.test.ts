// "Continue with another agent" from the terminal against a real server:
// menu entry, warning, consent, conversation in the new chat's message box,
// nothing sent.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ALLOW_AND_START,
  disposeTui,
  openTui,
  openTuiMenu,
  pastGuard,
  startChatFromMenu,
  startTuiServer,
  typeAndSend,
  type RunningTui,
  type TuiServer,
} from "./support/tuiHarness.js";

describe("terminal client: Continue with another agent", function () {
  this.timeout(30_000);
  let server: TuiServer | undefined;
  let tui: RunningTui | undefined;
  let directory: string | undefined;

  afterEach(async () => {
    await disposeTui(server, tui);
    server = undefined;
    tui = undefined;
    if (directory !== undefined) {
      await rm(directory, { recursive: true, force: true });
      directory = undefined;
    }
  });

  it("puts the conversation in the new chat's message box from the chat menu and sends nothing", async () => {
    directory = await mkdtemp(join(tmpdir(), "tui-continue-"));
    const marker = join(directory, "smoke-marker.log");
    server = await startTuiServer(undefined, { SMOKE_MARKER: marker });
    tui = await openTui(server, { columns: 160 });
    const terminal = tui.terminal;

    await startChatFromMenu(terminal, "Scripted", { consent: "click" });
    typeAndSend(terminal, "hello over here");
    await terminal.waitForText("Answer to: hello over here");

    await openTuiMenu(terminal, "Write & read", "Continue with…");
    await terminal.waitForText("Continue with another agent");
    await terminal.click("Smoke");
    const dialog = await terminal.waitForText("Continue with Smoke");
    assert.match(dialog, /Sending this text gives this conversation to Smoke and its provider\./);
    assert.match(dialog, /90,000 characters/);
    await pastGuard();
    await terminal.click("Whole chat");

    await terminal.waitForText(ALLOW_AND_START);
    await pastGuard();
    await terminal.click(ALLOW_AND_START);

    const screen = await terminal.waitForText(/## You[\s\S]*hello over here/, 15_000);
    assert.match(screen, /## Scripted[\s\S]*Answer to: hello over here/, "the whole conversation is in the message box");
    assert.doesNotMatch(screen, /You\s+copy/, "the new chat's transcript has no user message");

    const lines = (await readFile(marker, "utf8")).split("\n").filter(line => line.length > 0);
    assert.ok(lines.includes("agent-started"), "the smoke agent started");
    assert.equal(lines.some(line => line.startsWith("prompt-start:")), false, "no prompt reached the agent");
  });
});
