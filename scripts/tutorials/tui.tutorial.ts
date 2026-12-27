// Website tutorial: the terminal client step by step at 1920x1080, in
// Catppuccin's terminal colours, Mocha (dark) and Latte (light). Real program
// on a pseudo-terminal, scripted demo agent.
// Run: npm run tutorials:tui (needs `npm run build:tui`).
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { FIRST_PROMPT, OTHER_PROJECT_NAME, PROJECT_NAME, SECOND_PROMPT } from "../screenshots/shared";
import { KEYS, captureTui, openOtherProject, openTuiGallery } from "../screenshots/tuiSession";
import { TUTORIALS } from "./content.mjs";

const STEP_IDS = TUTORIALS.tui.steps.map((step: { id: string }) => step.id);
/** A question ignores answers this long after it appears. */
const GUARD_MS = 500;
/** A message above the last line leaves after this time. */
const HINT_MS = 3500;

for (const scheme of ["dark", "light"] as const) {
  test(`tui tutorial ${scheme}`, async ({ browser }) => {
    test.setTimeout(120_000);
    const session = await openTuiGallery(browser, { scheme, demoEnv: { DEMO_HISTORY: "1", DEMO_CAPABILITIES: "1" } });
    const { page, press, type, waitFor, click } = session;
    const captured: string[] = [];
    const capture = async (id: string, focus: string, lines: number): Promise<void> => {
      await captureTui(session, "tutorials", scheme, id, focus, lines);
      captured.push(id);
    };
    const newChat = async (): Promise<void> => {
      press(KEYS.f4);
      await waitFor(/Start a new chat with[\s\S]*Demo Agent/);
    };
    try {
      await capture("01-project", "Choose a project", 10);
      press(KEYS.enter);
      await waitFor("+ Demo Agent");

      await newChat();
      await capture("02-new-chat", "Start a new chat with", 8);
      await click("Demo Agent");

      await waitFor("Allow and start");
      await capture("03-consent", "Start Demo Agent?", 13);
      await page.waitForTimeout(GUARD_MS);
      await click("Allow and start");
      await waitFor(/Ready \|/);

      await type(FIRST_PROMPT);
      press(KEYS.enter);
      await waitFor("One test still fails");
      await waitFor(/Ready \|/);
      await capture("04-chat", "I hardened", 12);

      press(KEYS.f6);
      await waitFor("Details are shown");
      await page.waitForTimeout(HINT_MS);
      await session.wheelUpTo(/✓ done, 1 changed file/);
      await capture("05-details", "- ✓ done, 1 changed file", 10);
      press(KEYS.f6);
      await waitFor("Details are hidden");
      press(KEYS.end);

      await type(SECOND_PROMPT);
      press(KEYS.enter);
      await waitFor("Always allow edits");
      press(KEYS.tab);
      await capture("06-permission", "The agent asks for permission", 7);
      await page.waitForTimeout(GUARD_MS);
      press(KEYS.enter);
      await waitFor("Updating the test now.");
      await waitFor(/Ready \|/);

      await type("Run the full test suite");
      press(KEYS.enter);
      await waitFor("running: Run the full test suite");
      await type("Then check the types");
      press(KEYS.enter);
      await waitFor("1 queued");
      await capture("07-queue", "running: Run the full test suite", 8);

      press(KEYS.escape);
      await waitFor("Press Esc again to stop the agent.");
      await capture("08-stop", "running: Run the full test suite", 9);
      press(KEYS.escape);
      await waitFor("Stopped the test run.");
      await waitFor("1 queued, paused");
      press(KEYS.f5);
      await waitFor("Session options…");
      await click("Write & read");
      await waitFor("Queued messages…");
      await click("Queued messages");
      await waitFor("Send the queue");
      await click("Send the queue");
      await waitFor("All 42 tests pass.");
      await waitFor(/Ready \|/);

      await type("Add a test for @src/http/");
      await waitFor(/@src\/http\/[\s\S]*client\.ts/);
      await capture("09-mention", "Add a test for @src", 4);
      press(KEYS.escape); // the completion
      await page.waitForTimeout(200); // else the two keys read as one
      press(KEYS.ctrlC); // the text

      await waitFor("The message is cleared.");
      await page.waitForTimeout(HINT_MS);
      press(KEYS.f5);
      await waitFor("Session options…");
      await capture("10-menu", "Menu ", 12);
      await click("Project");
      await waitFor("Project files…");
      await click("Project files");
      for (const entry of ["  src/", "  http/", "  client.ts"]) {
        await waitFor(entry);
        await click(entry);
      }
      await waitFor("export async function fetchJson");
      await capture("11-files", "export async function fetchJson", 9);
      for (let step = 0; step < 5; step++) {
        press(KEYS.escape);
        await page.waitForTimeout(200);
      }

      await newChat();
      await click("Demo Agent");
      await waitFor("Conversation 2");
      await waitFor(/Ready \|/);
      await type("What does this project do?");
      await capture("12-parallel", "Agents", 14);
      press(KEYS.ctrlC);
      await waitFor("The message is cleared.");
      await page.waitForTimeout(HINT_MS);

      press("\x12");
      await waitFor("Earlier messages");
      await waitFor(FIRST_PROMPT.slice(0, 30));
      await capture("13-earlier", "Earlier messages", 8);
      press(KEYS.escape);

      await click("+ Demo Agent");
      await waitFor("Update the retry delay test");
      await capture("14-history", "Agents", 14);

      await openOtherProject(session);
      press(KEYS.f3);
      await waitFor("Another directory…");
      await click(join(session.root, PROJECT_NAME));
      await waitFor(new RegExp(`^${PROJECT_NAME} ▾[\\s\\S]*Needs input`));
      await page.waitForTimeout(HINT_MS);
      await capture("15-all-projects", "Agents", 14);
      press(KEYS.f7);
      await waitFor(new RegExp(`^${OTHER_PROJECT_NAME} ▾[\\s\\S]*Always allow edits`));
      press(KEYS.f3);
      await waitFor("Another directory…");
      await capture("16-switch-project", "Projects", 9);
      press(KEYS.escape);

      const row = 16;
      const border = session.text().split("\n")[row]!.indexOf("│");
      const from = session.cell(border, row);
      const to = session.cell(border + 16, row);
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 4 });
      await page.mouse.up();
      await waitFor("Harden the retry loop in the http client");
      await capture("17-layout", "Agents", 14);

      expect(captured).toEqual(STEP_IDS);
    } finally {
      await session.dispose();
    }
  });
}
