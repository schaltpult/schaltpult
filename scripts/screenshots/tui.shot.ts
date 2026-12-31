// Website gallery: the terminal client at 1920x1080 in Catppuccin's terminal
// colours, Mocha (dark) and Latte (light). Real program, scripted demo agent.
// Run: npm run screenshots:tui (needs `npm run build:standalone`).
import { join } from "node:path";
import { test } from "@playwright/test";
import { COMMAND_COPY, SHARED_TERMS, surfaceLabel, withEllipsis } from "../../src/presentation/commandCopy.js";
import { QUEUED_STRIP_LABEL } from "../../src/presentation/queueAnnouncements.js";
import { THEMES } from "../../src/presentation/themes.js";
import { foldSign } from "../../src/tui/foldSign.js";
import { DEMO_GIT_COUNTS, FIRST_PROMPT, PROJECT_NAME, SECOND_PROMPT, SIDEBAR_PROMPT, SIDEBAR_QUEUED, wantsShot, writeDemoChanges, writeManifest, type Shot } from "./shared";
import { KEYS, captureTui, openOtherProject, openTuiGallery, switchDense } from "./tuiSession";

const AGENTS = surfaceLabel("panel.savedSessions", "panel");
const FILES = COMMAND_COPY["panel.files"].label;
const UNCOMMITTED = COMMAND_COPY["transcript.uncommittedChanges"].label;
const SESSION_OPTIONS = COMMAND_COPY["panel.sessionOptions"].label;
const TERMINAL_CLIENT = COMMAND_COPY["panel.thisTerminalClient"].label;
const THEME_MENU = withEllipsis(COMMAND_COPY["panel.theme"].label);
const DONE_SUMMARY = "✓ done, 1 changed file";
const DEMO_AGENT_ROW = `${foldSign(false)}Demo Agent`;

const SHOTS: readonly Shot[] = [
  { id: "01-chat", title: "Chat turn", caption: "Agents and chats on the left, the conversation on the right, streamed as Markdown." },
  { id: "02-diff", title: "Edit diff", caption: "F6 shows the details of tool calls, with diffs in place." },
  { id: "03-permission", title: "Permission request", caption: "The agent's questions appear above the message box and never take the keyboard." },
  { id: "04-consent", title: "First-run consent", caption: "The first launch of an agent shows its exact command and asks." },
  { id: "05-menu", title: "Menu", caption: "F5 opens everything about the chat, for keyboard and mouse." },
  { id: "15-uncommitted", title: UNCOMMITTED, caption: "Every file of the project that differs from the last commit, whoever changed it." },
  { id: "06-files", title: FILES, caption: "Read project files in place, or open them in your own editor." },
  { id: "07-history", title: "Agents and sessions", caption: "The Agents pane starts chats and reopens each agent's saved sessions." },
  { id: "08-projects", title: SHARED_TERMS.panels.projects, caption: "Open a saved project, this directory or another one." },
  { id: "09-all-projects", title: "Several projects", caption: "Running chats of every project, and which of them waits for you." },
  { id: "10-sidebar", title: SHARED_TERMS.thisChat, caption: "F10 shows the chat's context use, the account's usage limits and its plan." },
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
    const { page, press, type, waitFor, waitForNo, click, rightClick } = session;
    const capture = (id: string, focus: string, lines: number): Promise<void> => !wantsShot(id) ? Promise.resolve() : captureTui(session, "screenshots", scheme, id, focus, lines);
    try {
      await capture("08-projects", COMMAND_COPY["projects.choose"].label, 10);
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
      await writeDemoChanges(join(session.root, PROJECT_NAME));
      await waitFor(DEMO_GIT_COUNTS);
      await capture("01-chat", "I hardened", 12);

      press(KEYS.f10);
      await waitFor(new RegExp(`${SHARED_TERMS.thisChat}[\\s\\S]*Run unit tests`));
      await capture("10-sidebar", SHARED_TERMS.thisChat, 14);
      press(KEYS.escape);
      await page.waitForTimeout(200);
      await switchDense(session, "on");
      await capture("14-dense", "> Harden", 20);
      await switchDense(session, "off");
      await rightClick("Chat 1");
      await waitFor(COMMAND_COPY["chat.stopAndClose"].label);
      await capture("11-context-menu", COMMAND_COPY["chat.rename"].label, 10);
      press(KEYS.escape);
      await page.waitForTimeout(200);

      press(KEYS.f6);
      await waitFor("Details are shown");
      await page.waitForTimeout(3500); // its message leaves the screen
      await session.wheelUpTo(new RegExp(DONE_SUMMARY));
      await capture("02-diff", `${foldSign(true)}${DONE_SUMMARY}`, 10);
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
      await waitFor(SESSION_OPTIONS);
      await capture("05-menu", "Menu ", 12);
      await click("Project");
      await waitFor(FILES);
      await click(UNCOMMITTED);
      await waitFor("jitter.ts  (New, not in git)");
      await click("src/http/client.ts  (Modified)");
      await waitFor("export async function fetchJson");
      await capture("15-uncommitted", "export async function fetchJson", 9);
      press(KEYS.escape);
      await waitFor("jitter.ts  (New, not in git)");
      press(KEYS.escape);
      await waitFor(SESSION_OPTIONS);
      await click("Project");
      await waitFor(FILES);
      await click(FILES);
      await waitFor("  src/");
      await click("  src/");
      await waitFor("  http/");
      await click("  http/");
      await waitFor("  client.ts");
      await click("  client.ts");
      await waitFor("export async function fetchJson");
      await capture("06-files", "export async function fetchJson", 9);
      for (let step = 0; step < 5; step++) { press(KEYS.escape); await page.waitForTimeout(200); }
      await click(DEMO_AGENT_ROW);
      await waitFor("Update the retry delay test");
      await capture("07-history", AGENTS, 12);

      await openOtherProject(session);
      press(KEYS.f3);
      await waitFor("Another directory…");
      await click(join(session.root, PROJECT_NAME));
      await waitFor(new RegExp(`^${PROJECT_NAME} ▾[\\s\\S]*${SHARED_TERMS.needsInput}`));
      await page.waitForTimeout(3500); // its message leaves the screen
      await capture("09-all-projects", AGENTS, 14);

      // Everything the sidebar can show: usage limits, a waiting queue, the plan and a running subagent.
      const box = session.cell(60, 30); // the message box
      await page.mouse.click(box.x, box.y);
      await type(SIDEBAR_PROMPT);
      press(KEYS.enter);
      await waitFor("running: Run the release build");
      for (let index = 0; index < SIDEBAR_QUEUED.length; index++) {
        await type(SIDEBAR_QUEUED[index]!);
        press(KEYS.enter);
        await waitFor(SHARED_TERMS.counts.queuedBadge({ count: index + 1 }));
      }
      press(KEYS.f10);
      await waitFor(new RegExp(`${SHARED_TERMS.thisChat}[\\s\\S]*${SHARED_TERMS.sidebar.planUsage}`));
      press("\x1b[6~"); // more than fits: the context goes, the rest comes into view
      await waitFor(new RegExp(`${SHARED_TERMS.sidebar.planUsage}[\\s\\S]*${SHARED_TERMS.sidebar.queued}[\\s\\S]*Reviewer[\\s\\S]*Subagent · ${SHARED_TERMS.runningWork}[\\s\\S]*${UNCOMMITTED}`));
      await capture("13-sidebar-busy", SHARED_TERMS.thisChat, 26);
      press(KEYS.escape);
      await page.waitForTimeout(200);
      press(KEYS.escape);
      await waitFor("Press Esc again to stop the agent.");
      press(KEYS.escape);
      await waitFor("Stopped the release build.");
      await waitFor("2 queued, paused");
      press(KEYS.f5);
      await waitFor(SESSION_OPTIONS);
      await click("Write & read");
      await waitFor(QUEUED_STRIP_LABEL);
      await click(QUEUED_STRIP_LABEL);
      await waitFor(COMMAND_COPY["queue.discard"].label);
      await click(COMMAND_COPY["queue.discard"].label, true);
      await waitForNo(QUEUED_STRIP_LABEL);
      await waitForNo("2 queued, paused");

      // Last: the client keeps the theme.
      press(KEYS.f5);
      await waitFor(SESSION_OPTIONS);
      await click("Display");
      await waitFor(TERMINAL_CLIENT);
      await click(TERMINAL_CLIENT);
      await waitFor(THEME_MENU);
      await click(THEME_MENU);
      const theme = THEMES.find(({ id }) => id === (scheme === "dark" ? "tokyo-night" : "tokyo-day"))!.label;
      await waitFor(theme);
      await click(`${theme}  `);
      await waitFor(new RegExp(`${theme} +chosen`));
      await capture("12-theme", `${theme}  `, 12);
    } finally {
      await session.dispose();
    }
  });
}
