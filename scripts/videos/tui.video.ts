// Website demo video: the terminal client at 1920x1080, recorded once in
// Catppuccin Mocha (dark) and once in Latte (light). The real program on a
// pseudo-terminal with the paced scripted demo agent; captions, pointer and
// end card are drawn by the video helper.
// Run: npm run videos:tui (needs `npm run build:standalone`).
import { join } from "node:path";
import { test } from "@playwright/test";
import { SHARED_TERMS } from "../../src/presentation/commandCopy.js";
import { foldSign } from "../../src/tui/foldSign.js";
import { FIRST_PROMPT, OTHER_PROJECT_NAME, PROJECT_NAME, SECOND_PROMPT } from "../screenshots/shared";
import { KEYS, openOtherProject, openTuiGallery } from "../screenshots/tuiSession";
import { withVideo } from "./video";

const DEMO_AGENT_ROW = `${foldSign(false)}Demo Agent`;

for (const scheme of ["dark", "light"] as const) test(`tui video (${scheme})`, async ({ browser }) => {
  test.setTimeout(120_000);
  const session = await openTuiGallery(browser, { scheme, demoEnv: { DEMO_PACE_MS: "460", DEMO_HISTORY: "1" } });
  const { press, type, waitFor } = session;
  try {
    const { clip: result } = await withVideo(session.page, "tui", scheme, async video => {
      const click = async (text: string): Promise<void> => {
        await session.drawn();
        await video.click(await session.at(text));
      };
      // 1: open a project.
      await video.caption("The same agent chats, in your terminal.");
      await video.pause(1400);
      await click("demo-project");
      await waitFor("Connected");
      await waitFor(DEMO_AGENT_ROW);
      await video.pause(700);

      // 2: start an agent; the first launch asks.
      await video.caption("Pick an agent. The first launch shows the exact command and asks.", { side: "right" });
      await click("F4 new");
      await waitFor(/Start a new chat with[\s\S]*Demo Agent/);
      await video.pause(700);
      await click("Demo Agent");
      await waitFor("Allow and start");
      await video.pause(1800);
      await click("Allow and start");
      await waitFor(/Ready \|/);
      await video.pause(500);

      // 3: one full turn.
      await video.caption("Plan, tool calls and the answer stream in as Markdown.");
      await type(FIRST_PROMPT, 26);
      await video.pause(200);
      press(KEYS.enter);
      await waitFor("One test still fails", 30_000);
      await video.pause(1200);

      // 4: details with the diff.
      await video.caption("F6 opens the details, with diffs in place.");
      press(KEYS.f6);
      await video.pause(700);
      await session.wheelUpTo(/✓ done, 1 changed file/, 60);
      await video.pause(1900);
      press(KEYS.f6);
      press(KEYS.end);
      await video.pause(700);

      // 5: a permission request.
      await video.caption("Agents ask before acting. Answer with the keyboard or the mouse.");
      await type(SECOND_PROMPT, 28);
      await video.pause(200);
      press(KEYS.enter);
      await waitFor("Always allow edits", 30_000);
      await video.pause(1700);
      await click("Allow");
      await waitFor("Updating the test now.");
      await video.pause(900);

      // 6: saved sessions, and the borders.
      await video.caption("Reopen saved sessions from the Agents pane, and drag its borders.", { side: "right" });
      await click(DEMO_AGENT_ROW);
      await waitFor("Update the retry delay test");
      await video.pause(900);
      const row = 16;
      const border = session.text().split("\n")[row]!.indexOf("│");
      await video.drag(session.cell(border, row), session.cell(border + 12, row));
      await video.pause(1300);

      // 7: a second project.
      await video.caption("Open another project; the first one keeps working.", { side: "right" });
      await openOtherProject(session);
      await video.pause(1200);
      await video.caption("See the chats of all projects, and go to the one that waits.", { side: "right" });
      await click(`${OTHER_PROJECT_NAME} ▾`);
      await waitFor("Another directory…");
      await video.pause(900);
      await click(join(session.root, PROJECT_NAME));
      await waitFor(new RegExp(`^${PROJECT_NAME} ▾[\\s\\S]*${SHARED_TERMS.needsInput}`));
      await video.pause(1500);
      press(KEYS.f7);
      await waitFor(new RegExp(`^${OTHER_PROJECT_NAME} ▾[\\s\\S]*Always allow edits`));
      await video.pause(1500);

      await video.endCard({ title: "Schaltpult", tagline: "AI coding agents as chat, in your terminal." }, 3200);
    });
    console.log(`[videos] tui/${scheme}: ${result.path} (${Math.round(result.bytes / 1024)} KiB)`);
  } finally {
    await session.dispose();
  }
});
