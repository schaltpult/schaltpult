// The terminal client and a real browser on one real server, joined by the link
// in the terminal's menu. Each client alone is covered elsewhere; this is about
// what only both together can get wrong.

import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { readLocalServer } from "../../../src/util/localServer";
import { startTui, type RunningTui } from "../../support/tuiHarness";
import { KEYS, type VirtualTerminal } from "../../support/virtualTerminal";
import { agentServer } from "./support/agentServer";
import { send } from "./support/composer";
import { recordErrors } from "./support/pageErrors";
import { test } from "./support/serverHarness";

const support = (name: string): string[] => ["--no-warnings", join(process.cwd(), "test/support", name)];
/** A question ignores answers this long after it appears. */
const pastGuard = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 450));

async function menu(terminal: VirtualTerminal, entry: string): Promise<void> {
  terminal.press(KEYS.f5);
  await terminal.waitForText("Letters: filter");
  terminal.type(entry);
  await terminal.waitForText(`Filter: ${entry}`);
  terminal.press(KEYS.enter);
}

/** The link the menu shows; closes the question again. */
async function browserLink(terminal: VirtualTerminal): Promise<string> {
  const from = terminal.written().length;
  await menu(terminal, "Continue in the");
  await terminal.waitForText("Copy the link");
  const link = /\x1b\]8;[^;]*;(http[^\x07\x1b]+)/.exec(terminal.written().slice(from));
  expect(link).not.toBeNull();
  terminal.press(KEYS.escape);
  await terminal.waitForNoText("Copy the link");
  if ((await terminal.text()).includes("Letters: filter")) terminal.press(KEYS.escape);
  await terminal.waitForNoText("Letters: filter");
  return link![1]!;
}

const say = (terminal: VirtualTerminal, text: string): void => { terminal.type(text); terminal.press(KEYS.enter); };
const chatText = (page: Page): Promise<string> => page.locator("#chat-region").innerText();
/** The answers in the order they are shown. */
const answers = (text: string): string[] => text.match(/Answer to: step \d/g) ?? [];

test("the terminal client and the browser stay in step on one server", async ({ browser }) => {
  test.setTimeout(60_000);
  const ctx = await agentServer({
    configPrefix: "acp-sync-config-", projectPrefix: "acp-sync-project-", cleanup: true,
    agents: [{ key: "scripted", displayName: "Scripted", protocol: "v2", args: support("v2Agent.ts"), env: { ACP_V2_AGENT_CHILD: "1" } }],
  });
  const context = await browser.newContext();
  let tui: RunningTui | undefined;
  try {
    tui = startTui({ kind: "own", serverArgs: [] }, { project: ctx.project, findServer: () => readLocalServer(ctx.server.stateDir), columns: 140, rows: 40 });
    const { terminal } = tui;
    await terminal.waitForText("Connected");

    // Without a chat the link opens the project and asks nothing.
    const early = await context.newPage();
    await early.goto(await browserLink(terminal));
    await expect(early.locator("#app")).toHaveAttribute("data-project", /.+/);
    await early.close();

    await terminal.click("F4 new");
    await terminal.waitForText(/Start a new chat with[\s\S]*Scripted/);
    await terminal.click("Scripted ");
    await terminal.waitForText("Allow and start");
    await pastGuard();
    await terminal.click("Allow and start");
    await terminal.waitForText(/Ready \|/);
    say(terminal, "step 1");
    await terminal.waitForText("Answer to: step 1");

    // With one it opens that chat, in a browser that never signed in before.
    const page = await (await browser.newContext()).newPage();
    const errors = recordErrors(page);
    await page.goto(await browserLink(terminal));
    await expect(page.locator("#chat-region")).toContainText("Answer to: step 1");

    // Messages go both ways and keep one order.
    await send(page, "step 2");
    await terminal.waitForText("Answer to: step 2");
    say(terminal, "step 3");
    await expect(page.locator("#chat-region")).toContainText("Answer to: step 3");
    await send(page, "step 4");
    await terminal.waitForText("Answer to: step 4");

    // A question stands in both; the answer of one ends it in the other.
    say(terminal, "permission");
    await terminal.waitForText("The agent asks for permission");
    await page.locator("#app .permission-card").getByRole("button", { name: "Allow", exact: true }).click();
    await terminal.waitForNoText("The agent asks for permission");
    await expect(page.locator("#app .permission-card").getByRole("button", { name: "Allow", exact: true })).toHaveCount(0);
    await terminal.waitForText(/Ready \|/);

    // A page that is loaded again in the middle of a turn catches up.
    say(terminal, "slow");
    await expect(page.locator("#chat-region")).toContainText("working on the first turn");
    await page.reload();
    await expect(page.locator("#chat-region")).toContainText("first turn done");
    await terminal.waitForText("first turn done");
    await terminal.waitForText(/Ready \|/);
    say(terminal, "step 5");
    await expect(page.locator("#chat-region")).toContainText("Answer to: step 5");
    await terminal.waitForText("Answer to: step 5");
    expect(answers(await chatText(page))).toEqual([1, 2, 3, 4, 5].map(step => `Answer to: step ${step}`));
    const last = answers(await terminal.text());
    expect(last).toEqual(answers(await chatText(page)).slice(-last.length));
    expect(errors).toEqual([]);
    await page.context().close();
  } finally {
    await tui?.quit();
    await context.close();
    await ctx.dispose();
  }
});
