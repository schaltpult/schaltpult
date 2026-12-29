// Website gallery: the terminal client at 1920x1080 in Catppuccin's terminal
// colours, Mocha (dark) and Latte (light). Real program, scripted demo agent.
// Run: npm run screenshots:tui (needs `npm run build:tui`).
import { join } from "node:path";
import { test } from "@playwright/test";
import { FIRST_PROMPT, PROJECT_NAME, SECOND_PROMPT, SIDEBAR_PROMPT, SIDEBAR_QUEUED, writeManifest, type Shot } from "./shared";
import { KEYS, captureTui, openOtherProject, openTuiGallery, switchDense } from "./tuiSession";

const SHOTS: readonly Shot[] = [
  { id: "01-chat", title: "Chat turn", caption: "Agents and chats on the left, the conversation on the right, streamed as Markdown." },
  { id: "02-diff", title: "Edit diff", caption: "F6 shows the details of tool calls, with diffs in place." },
  { id: "03-permission", title: "Permission request", caption: "The agent's questions appear above the message box and never take the keyboard." },
  { id: "04-consent", title: "First-run consent", caption: "The first launch of an agent shows its exact command and asks." },
  { id: "05-menu", title: "Menu", caption: "F5 opens everything about the chat, for keyboard and mouse." },
  { id: "06-files", title: "Project files", caption: "Read project files in place, or open them in your own editor." },
  { id: "07-history", title: "Agents and sessions", caption: "The Agents pane starts chats and reopens each agent's saved sessions." },
  { id: "08-projects", title: "Projects", caption: "Open a saved project, this directory or another one." },
  { id: "09-all-projects", title: "Several projects", caption: "Running chats of every project, and which of them waits for you." },
  { id: "10-sidebar", title: "This chat", caption: "F10 shows the chat's context use, the account's usage limits and its plan." },
  { id: "11-context-menu", title: "Context menu", caption: "A right click on a chat renames, pins or stops it, without opening it first." },
  { id: "12-theme", title: "Themes", caption: "Use your terminal's own colours, or one of the web app's themes." },
  { id: "13-sidebar-busy", title: "This chat: queued and running", caption: "In a narrow terminal F10 opens this chat in a window: usage limits, queued messages, the plan and a running subagent." },
  { id: "14-dense", title: "Dense", caption: "\"This terminal client\", \"Dense\" in the menu: few empty lines in the chat, one line per chat in the list." },
];

test.beforeAll(async () => { await writeManifest("tui", SHOTS); });

for (const scheme of ["dark", "light"] as const) {
  test(`tui screenshots ${scheme}`, async ({ browser }) => {
    test.setTimeout(120_000);
    const session = await openTuiGallery(browser, { scheme, demoEnv: { DEMO_HISTORY: "1" } });
    const { page, press, type, waitFor, click, rightClick } = session;
    const capture = (id: string, focus: string, lines: number): Promise<void> => captureTui(session, "screenshots", scheme, id, focus, lines);
    try {
      await capture("08-projects", "Choose a project", 10);
      press(KEYS.enter);
      await waitFor("Connected");
      press(KEYS.f4);
      await waitFor(/Start a new chat with[\s\S]*Demo Agent/);
      await click("Demo Agent");
      await waitFor("Allow and start");
      await capture("04-consent", "Start Demo Agent?", 13);
      await page.waitForTimeout(500); // the question ignores an early answer
      await click("Allow and start");
      await waitFor(/Ready \|/);

      await type(FIRST_PROMPT);
      press(KEYS.enter);
      await waitFor("One test still fails");
      await waitFor(/Ready \|/);
      await capture("01-chat", "I hardened", 12);

      press(KEYS.f10);
      await waitFor(/This chat[\s\S]*Run unit tests/);
      await capture("10-sidebar", "This chat", 14);
      press(KEYS.escape);
      await page.waitForTimeout(200);
      await switchDense(session, "on");
      await capture("14-dense", "> Harden", 20);
      await switchDense(session, "off");
      await rightClick("Conversation 1");
      await waitFor("Stop and close conversation");
      await capture("11-context-menu", "Rename conversation", 10);
      press(KEYS.escape);
      await page.waitForTimeout(200);

      press(KEYS.f6);
      await waitFor("Details are shown");
      await page.waitForTimeout(3500); // its message leaves the screen
      await session.wheelUpTo(/✓ done, 1 changed file/);
      await capture("02-diff", "- ✓ done, 1 changed file", 10);
      press(KEYS.f6);
      await waitFor("Details are hidden");
      press(KEYS.end);
      await page.waitForTimeout(3500);

      await type(SECOND_PROMPT);
      press(KEYS.enter);
      await waitFor("Always allow edits");
      press(KEYS.tab);
      await capture("03-permission", "The agent asks for permission", 7);
      await page.waitForTimeout(500);
      press(KEYS.enter);
      await waitFor("Updating the test now.");
      await waitFor(/Ready \|/);

      press(KEYS.f5);
      await waitFor("Session options…");
      await capture("05-menu", "Menu ", 12);
      await click("Project");
      await waitFor("Project files…");
      await click("Project files");
      await waitFor("  src/");
      await click("  src/");
      await waitFor("  http/");
      await click("  http/");
      await waitFor("  client.ts");
      await click("  client.ts");
      await waitFor("export async function fetchJson");
      await capture("06-files", "export async function fetchJson", 9);
      for (let step = 0; step < 5; step++) { press(KEYS.escape); await page.waitForTimeout(200); }
      await click("+ Demo Agent");
      await waitFor("Update the retry delay test");
      await capture("07-history", "Agents", 12);

      await openOtherProject(session);
      press(KEYS.f3);
      await waitFor("Another directory…");
      await click(join(session.root, PROJECT_NAME));
      await waitFor(new RegExp(`^${PROJECT_NAME} ▾[\\s\\S]*Needs input`));
      await page.waitForTimeout(3500); // its message leaves the screen
      await capture("09-all-projects", "Agents", 14);

      // Everything the sidebar can show: usage limits, a waiting queue, the plan and a running subagent.
      const box = session.cell(60, 30); // the message box
      await page.mouse.click(box.x, box.y);
      await type(SIDEBAR_PROMPT);
      press(KEYS.enter);
      await waitFor("running: Run the release build");
      for (let index = 0; index < SIDEBAR_QUEUED.length; index++) {
        await type(SIDEBAR_QUEUED[index]!);
        press(KEYS.enter);
        await waitFor(`${index + 1} queued`);
      }
      press(KEYS.f10);
      await waitFor(/This chat[\s\S]*Plan usage/);
      press("\x1b[6~"); // one line more than fits: bring the running work into view
      await waitFor(/Context[\s\S]*Plan usage[\s\S]*Queued[\s\S]*Reviewer[\s\S]*Subagent · Running/);
      await capture("13-sidebar-busy", "This chat", 26);
      press(KEYS.escape);
      await page.waitForTimeout(200);
      press(KEYS.escape);
      await waitFor("Press Esc again to stop the agent.");
      press(KEYS.escape);
      await waitFor("Stopped the release build.");
      await waitFor("2 queued, paused");
      press(KEYS.f5);
      await waitFor("Session options…");
      await click("Write & read");
      await waitFor("Queued messages…");
      await click("Queued messages");
      await waitFor("Discard all");
      await click("Discard all");
      await waitFor(/Ready \|/);
      await page.waitForTimeout(200);

      // Last: the client keeps the theme.
      press(KEYS.f5);
      await waitFor("Session options…");
      await click("Display");
      await waitFor("This terminal client…");
      await click("This terminal client…");
      await waitFor("Theme…");
      await click("Theme…");
      const theme = scheme === "dark" ? "Tokyo Night" : "Tokyo Night Day";
      await waitFor(theme);
      await click(`${theme}  `);
      await waitFor(new RegExp(`${theme} +chosen`));
      await capture("12-theme", `${theme}  `, 12);
    } finally {
      await session.dispose();
    }
  });
}
