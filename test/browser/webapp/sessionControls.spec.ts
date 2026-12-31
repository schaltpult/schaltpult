// 50-05 (COMP-02/04/05/06, MODEL-01..08): the phase's real-browser evidence.
// Real standalone server, real Chromium and the real stdio smoke agent — no
// renderer or server stubbing. Every case owns its state root and disposes the
// server it started; the caller-owned state dir survives a restart on purpose.
import { expect } from "@playwright/test";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { test, tempDir } from "./support/serverHarness";
import { chooseUrl, openChat, startAgent } from "./support/openChat";
import { tokenColor } from "./support/styles";
import { barLine } from "../support/messageBar";
import { composer, typePrompt, composerButton } from "./support/composer";
import { flushPageTasks, settleWindow } from "../support/waits.js";
import {
  barInput,
  barList,
  barPicker,
  countLines,
  countValueLines,
  establish,
  favoritesGroup,
  newStateDir,
  openBarPicker,
  opener,
  optionsServer,
  panel,
  panelInput,
  panelList,
  removePaths,
  rowByLabel,
  settleTurn,
  withOptionsServer,
} from "./support/sessionControlsFixture";

// ---------------------------------------------------------------------------
// Task 1 — session controls, filtering, one pointer commit, slash and usage
// ---------------------------------------------------------------------------

test("pending: the provisional bar shows the shipped pending note with no opener or ghost control", async ({ page }) => {
  // The refreshed bar drops the pending note as soon as the chat is ready, so
  // hold initialize: otherwise the note is only visible for a load-dependent moment.
  await withOptionsServer({ initializeDelayMs: 15_000 }, async ({ fixture }) => {
      await openChat(page, fixture.server.url, fixture.project);
      const controls = page.locator("#app [data-role='status-controls']");
      await expect(controls).toHaveCount(1);
      await expect(controls.locator("[data-role='pending-note']")).toHaveText("Session options — pending");
      await expect(page.locator("#app [data-role='options-opener']")).toHaveCount(0);
      await expect(controls.locator(".session-control")).toHaveCount(0);
      await expect(page.locator("#app [data-role='ctx-footer']")).toHaveText("Context unavailable");
      // The agent advertises options only from its session/new response.
      expect(countLines(await fixture.markerLines(), "session-new")).toBe(0);
  });
});

test("composer card: an empty chat is one compact card with exactly one primary control", async ({ page }) => {
  await withOptionsServer({}, async ({ fixture }) => {
      await openChat(page, fixture.server.url, fixture.project);
      const card = page.locator("#app .composer");
      await expect(card).toBeVisible();
      // UI refresh stage 4: the status bar (pending note included) rides the card.
      await expect(card.locator("[data-role='status-bar']")).toHaveCount(1);
      const box = await card.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.height).toBeLessThanOrEqual(120);
      // One accent fill in the chat region: the Send circle. Attach is a ghost icon.
      const accent = await tokenColor(page, "--acp-accent");
      const primaries = await page.evaluate(value => {
        const region = document.querySelector("#chat-region") as HTMLElement;
        return [...region.querySelectorAll("button")].filter(button => {
          const rect = button.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0 && getComputedStyle(button).backgroundColor === value;
        }).length;
      }, accent);
      expect(primaries).toBe(1);
      // The key hint is a desktop affordance: the 480px container query folds it.
      const hint = page.locator("#app .composer-key-hint");
      await expect(composer(page)).toBeEnabled();
      await composer(page).focus();
      await expect(hint).toBeVisible();
      await composer(page).blur();
      await expect(hint).toBeVisible();
      await page.setViewportSize({ width: 420, height: 844 });
      await composer(page).focus();
      await expect(hint).toBeHidden();
  });
});

test("hiddenOptions removes the hidden option from the status bar and options panel while the others render", async ({ page }) => {
  await withOptionsServer({ hiddenOptions: ["thought"] }, async ({ fixture }) => {
      await establish(page, fixture);
      await expect(barPicker(page)).toHaveCount(1);
      await expect(page.locator("#app [data-role='status-controls'] .model-picker[data-config-id='thought']")).toHaveCount(0);
      await expect(opener(page)).toBeVisible();
      await opener(page).click();
      await expect(panel(page)).toBeVisible();
      await expect(panel(page).locator(".model-picker[data-config-id='model']")).toHaveCount(1);
      await expect(panel(page).locator(".model-picker[data-config-id='thought']")).toHaveCount(0);
  });
});

test("controls: a non-Model picker opens the shared listbox without favorites and commits option-select", async ({ page }) => {
  await withOptionsServer({}, async ({ fixture }) => {
      await establish(page, fixture);
      const thought = page.locator("#app [data-role='status-controls'] .model-picker[data-config-id='thought']");
      const input = thought.locator(".model-picker-input");
      await expect(input).toHaveValue("On");
      await expect(thought.locator(".model-picker-star")).toHaveCount(0);
      await input.click();
      const list = thought.locator(".model-picker-list");
      await expect(list).toBeVisible();
      await expect(thought.locator(".model-picker-group").filter({ hasText: "Favorites" })).toHaveCount(0);
      await rowByLabel(page, list, "Off").click();
      await expect(list).toBeHidden();
      await expect.poll(async () => fixture.markerLines().then(lines =>
        lines.filter(line => line.startsWith("set-config-option:") && line.includes('"value":"off"')).length),
        { timeout: 10_000 }).toBe(1);
  });
});

test("a second fresh conversation pre-fills the cached model before session/new and applies a pre-session pick", async ({ page }) => {
  await withOptionsServer({}, async ({ fixture }) => {
      await establish(page, fixture);
      const sessionNewBefore = countLines(await fixture.markerLines(), "session-new");
      expect(sessionNewBefore).toBe(1);

      // The same agent again: the status bar must render the cached view with
      // no session round-trip, exactly like the native panel's HIST-07 prefill.
      await startAgent(page, "smoke");
      await expect(barPicker(page)).toHaveCount(1, { timeout: 20_000 });
      await expect(barInput(page)).toHaveValue("Model One");
      await expect(page.locator("#app [data-role='status-controls'] [data-role='pending-note']")).toHaveCount(0);
      await expect(opener(page)).toBeVisible();
      expect(countLines(await fixture.markerLines(), "session-new")).toBe(sessionNewBefore);

      // A pre-session pick is authorized by the cached view and rides the
      // lazy session/new before the first prompt.
      const setBefore = countLines(await fixture.markerLines(), "set-config-option:");
      await openBarPicker(page);
      await rowByLabel(page, barList(page), "Model Two").click();
      await expect(barInput(page)).toHaveValue("Model Two");
      await expect(barLine(page)).not.toContainText("Couldn't set");
      await typePrompt(page, "fresh conversation");
      await expect(page.locator("#app [data-role='row-md']", { hasText: "Smoke stream 1." })).toHaveCount(1, { timeout: 20_000 });
      await expect.poll(async () => countValueLines(await fixture.markerLines(), "m2"), { timeout: 10_000 }).toBe(1);
      await expect.poll(async () => countLines(await fixture.markerLines(), "set-config-option:")).toBe(setBefore + 1);
      await expect.poll(async () => countLines(await fixture.markerLines(), "session-new")).toBe(sessionNewBefore + 1);
  });
});

test("filter: typing narrows without emitting an intent; commit: one Enter emits exactly one option-select", async ({ page }) => {
  await withOptionsServer({}, async ({ fixture }) => {
      await establish(page, fixture);
      await openBarPicker(page);
      await expect(barList(page).locator(".model-picker-option")).toHaveCount(3);

      await barInput(page).fill("two");
      await expect(barList(page).locator(".model-picker-option")).toHaveCount(1);
      await expect(rowByLabel(page, barList(page), "Model Two")).toHaveCount(1);
      // Positive settle: the filtered row is really there; typing alone wrote nothing.
      expect(countLines(await fixture.markerLines(), "set-config-option:")).toBe(0);

      await barInput(page).press("Enter");
      await expect(barInput(page)).toHaveValue("Model Two");
      await expect(barList(page)).toBeHidden();
      await expect.poll(async () => countValueLines(await fixture.markerLines(), "m2"), { timeout: 10_000 }).toBe(1);
      // Exactly one: an extra RPC after the settle would make this two.
      await settleWindow(page, 250, "one model selection emits exactly one set-config-option");
      expect(countValueLines(await fixture.markerLines(), "m2")).toBe(1);
  });
});

test("controls: the options opener shares the Model picker and the second Escape returns focus to it", async ({ page }) => {
  await withOptionsServer({}, async ({ fixture }) => {
      await establish(page, fixture);
      await openBarPicker(page);
      const barLabels = await barList(page).locator(".model-picker-option-label").allTextContents();
      await barInput(page).press("Escape");
      await expect(barList(page)).toBeHidden();

      await opener(page).click();
      await expect(panel(page)).toBeVisible();
      await expect(panelInput(page)).toHaveValue("Model One");
      await panelInput(page).click();
      await expect(panelList(page)).toBeVisible();
      // Same advertised values on both surfaces (parity, MODEL-01..03).
      expect(await panelList(page).locator(".model-picker-option-label").allTextContents()).toEqual(barLabels);

      await page.keyboard.press("Escape"); // closes the model list only
      await expect(panelList(page)).toBeHidden();
      await expect(panel(page)).toBeVisible();
      await page.keyboard.press("Escape"); // closes the panel
      await expect(panel(page)).toHaveCount(0);
      await expect(opener(page)).toBeFocused();
  });
});

test("controls: opening from the opener focuses the panel and Escape closes it without clicking an input", async ({ page }) => {
  await withOptionsServer({}, async ({ fixture }) => {
      await establish(page, fixture);
      // The primary open path: only the opener is activated, no prior input
      // click. Focus must move into the panel so Tab enters it and its own
      // Escape handler is reachable (UI-SPEC §7.1/§14.1/§14.2).
      await opener(page).click();
      await expect(panel(page)).toBeVisible();
      await expect(panel(page)).toHaveAttribute("tabindex", "-1");
      await expect(panel(page)).toBeFocused();

      await page.keyboard.press("Escape");
      await expect(panel(page)).toHaveCount(0);
      await expect(opener(page)).toBeFocused();
  });
});

test("slash: the popup completes a command through the normal send path", async ({ page }) => {
  await withOptionsServer({ commands: "deploy" }, async ({ fixture }) => {
      await openChat(page, fixture.server.url, fixture.project);
      await typePrompt(page, "establish session");
      await expect(page.locator("#app [data-role='row-md']", { hasText: "Smoke stream 1." })).toHaveCount(1, { timeout: 20_000 });
      await settleTurn(page);

      await composer(page).fill("/d");
      const popup = page.locator("#app [data-role='slash-popup']");
      await expect(popup).toBeVisible({ timeout: 10_000 });
      await expect(popup.locator(".slash-name").first()).toHaveText("/deploy");
      await page.locator("#app [data-role='slash-popup'] .slash-opt", { hasText: "/deploy" }).click();
      await expect(page.locator("#app [data-role='row-user']", { hasText: "/deploy" })).toHaveCount(1);
      await expect.poll(async () => countLines(await fixture.markerLines(), "prompt-start:/deploy"), { timeout: 10_000 }).toBe(1);
  });
});

test("slash: an advertised empty command list shows the non-blocking hint and Send stays enabled", async ({ page }) => {
  await withOptionsServer({ commands: "" }, async ({ fixture }) => {
      await openChat(page, fixture.server.url, fixture.project);
      await typePrompt(page, "establish session");
      await expect(page.locator("#app [data-role='row-md']", { hasText: "Smoke stream 1." })).toHaveCount(1, { timeout: 20_000 });
      await settleTurn(page);

      await composer(page).fill("/");
      const hint = page.locator("#app [data-role='slash-empty-hint']");
      await expect(hint).toBeVisible({ timeout: 10_000 });
      await expect(composerButton(page)).toBeEnabled();
      const before = countLines(await fixture.markerLines(), "prompt-start:");
      await flushPageTasks(page);
      expect(countLines(await fixture.markerLines(), "prompt-start:")).toBe(before);
      // The hint never sends; the user's own Enter sends '/' as an ordinary message.
      await composer(page).press("Enter");
      await expect(page.locator("#app [data-role='row-user']", { hasText: "/" })).toHaveCount(1);
      await expect.poll(async () => countLines(await fixture.markerLines(), "prompt-start:/"), { timeout: 10_000 }).toBe(1);
  });
});

test("slash: a second fresh conversation seeds completion from the cached command list before session/new", async ({ page }) => {
  await withOptionsServer({ commands: "deploy" }, async ({ fixture }) => {
      await openChat(page, fixture.server.url, fixture.project);
      await typePrompt(page, "establish session");
      await expect(page.locator("#app [data-role='row-md']", { hasText: "Smoke stream 1." })).toHaveCount(1, { timeout: 20_000 });
      await settleTurn(page);
      // Settle the live list into the cache before leaving this chat.
      await composer(page).fill("/d");
      const livePopup = page.locator("#app [data-role='slash-popup']");
      await expect(livePopup).toBeVisible({ timeout: 10_000 });
      await expect(livePopup.locator(".slash-name").first()).toHaveText("/deploy");
      await composer(page).fill("");
      const sessionNewBefore = countLines(await fixture.markerLines(), "session-new");
      expect(sessionNewBefore).toBe(1);

      // A new conversation of the same agent has no session yet; typing '/'
      // completes from the cached list exactly like the native panel.
      await startAgent(page, "smoke");
      expect(countLines(await fixture.markerLines(), "session-new")).toBe(sessionNewBefore);
      await composer(page).fill("/d");
      const cachedPopup = page.locator("#app [data-role='slash-popup']");
      await expect(cachedPopup).toBeVisible({ timeout: 10_000 });
      await expect(cachedPopup.locator(".slash-name").first()).toHaveText("/deploy");
      expect(countLines(await fixture.markerLines(), "session-new")).toBe(sessionNewBefore);
  });
});

test("usage: the footer reports Context unavailable before the first report and never invents a percentage", async ({ page }) => {
  await withOptionsServer({}, async ({ fixture }) => {
      await openChat(page, fixture.server.url, fixture.project);
      const footer = page.locator("#app [data-role='ctx-footer']");
      await expect(footer).toHaveText("Context unavailable");
      expect(await footer.textContent()).not.toContain("%");
      await typePrompt(page, "usage please");
      // Positive settle: the real agent's report replaces the honest unknown state.
      await expect(footer).toContainText("Context 12k/200k (6%) · $0.25", { timeout: 20_000 });
      expect(await footer.textContent()).toContain("6%");
  });
});

// ---------------------------------------------------------------------------
// Task 2 — favorites across a real restart, project isolation, write failure
// ---------------------------------------------------------------------------

test("favorite: a star never selects or closes and the star changes only on the host echo", async ({ page }) => {
  await withOptionsServer({}, async ({ fixture }) => {
      await establish(page, fixture);
      await openBarPicker(page);
      const star = rowByLabel(page, barList(page), "Model Two").locator(".model-picker-star");
      await expect(star).toHaveAttribute("aria-pressed", "false");
      await star.click();

      // Never selects and never closes; no option RPC is emitted.
      await expect(barInput(page)).toHaveValue("Model One");
      await expect(barList(page)).toBeVisible();
      await expect(barList(page).locator(".model-picker-option")).toHaveCount(3);
      expect(countLines(await fixture.markerLines(), "set-config-option:")).toBe(0);

      // The echo is the only thing that flips the pressed state.
      await expect(star).toHaveAttribute("aria-pressed", "true", { timeout: 10_000 });
      await expect(favoritesGroup(barList(page))).toHaveCount(1);
      await expect(barList(page)).toBeVisible();
  });
});

test("restart: a starred model reappears on the same saved project after a real server restart", async ({ page }) => {
  const stateDir = await newStateDir();
  const configDir = await tempDir("acp-session-controls-config-");
  const project = await realpath(await tempDir("acp-project-"));

  const first = await optionsServer({ stateDir, configDir, project });
  try {
    await establish(page, first);
    await openBarPicker(page);
    const star = rowByLabel(page, barList(page), "Model Two").locator(".model-picker-star");
    await star.click();
    await expect(star).toHaveAttribute("aria-pressed", "true", { timeout: 10_000 });
  } finally {
    await first.server.dispose().catch(() => {});
  }

  const second = await optionsServer({ stateDir, configDir, project });
  try {
    await page.goto(second.server.url);
    await establish(page, second);
    await openBarPicker(page);
    await expect(favoritesGroup(barList(page))).toHaveCount(1);
    await expect(rowByLabel(page, barList(page), "Model Two")).toHaveCount(1);
    // A favorite never selects: the committed model is still the agent's m1.
    await expect(barInput(page)).toHaveValue("Model One");
  } finally {
    await second.server.dispose().catch(() => {});
    await removePaths(stateDir, configDir, project);
  }
});

test("favorite: another project never sees this project's starred model", async ({ page, context }) => {
  const stateDir = await newStateDir();
  const fixture = await optionsServer({ stateDir });
  const otherProject = await realpath(await tempDir("acp-project-"));
  try {
    await establish(page, fixture);
    await openBarPicker(page);
    const star = rowByLabel(page, barList(page), "Model Two").locator(".model-picker-star");
    await star.click();
    await expect(star).toHaveAttribute("aria-pressed", "true", { timeout: 10_000 });

    const other = await context.newPage();
    await other.goto(chooseUrl(fixture.server.url));
    await openChat(other, fixture.server.url, otherProject);
    await typePrompt(other, "establish session");
    await expect(barPicker(other)).toHaveCount(1, { timeout: 20_000 });
    await openBarPicker(other);
    await expect(favoritesGroup(barList(other))).toHaveCount(0);
    await expect(rowByLabel(other, barList(other), "Model Two").locator(".model-picker-star"))
      .toHaveAttribute("aria-pressed", "false");
    await other.close();
  } finally {
    await fixture.server.dispose().catch(() => {});
    await removePaths(stateDir, fixture.configDir, fixture.project, otherProject);
  }
});

test("write failure: a rejected durable write shows Favorite not saved and leaves the star and selection unchanged", async ({ page }) => {
  const stateDir = await newStateDir();
  // A directory at the document path makes the atomic rename fail deterministically.
  const documentPath = join(stateDir, "model-favorites.json");
  await mkdir(documentPath);
  const fixture = await optionsServer({ stateDir });
  try {
    await establish(page, fixture);
    await openBarPicker(page);
    const row = rowByLabel(page, barList(page), "Model Two");
    const star = row.locator(".model-picker-star");
    await star.click();

    // The failure moved off the status bar (2C): a marker beside the Model
    // picker plus a field entry in the message bar carrying the same reason.
    const carrier = page.locator("#app [data-role='status-bar'] .mbar-marker");
    await expect(carrier).toHaveCount(1, { timeout: 10_000 });
    await expect(barLine(page)).toContainText("Favorite not saved", { timeout: 10_000 });
    await expect(barLine(page)).toContainText(/write-failed/);
    // Display-only: the selection and the star keep their authoritative state.
    await expect(barInput(page)).toHaveValue("Model One");
    await expect(star).toHaveAttribute("aria-pressed", "false");
    await expect(favoritesGroup(barList(page))).toHaveCount(0);

    // Recovery over the same server: remove the fault, star again, the carrier clears.
    await rm(documentPath, { recursive: true, force: true });
    await star.click();
    await expect(carrier).toHaveCount(0, { timeout: 10_000 });
    await expect(barLine(page)).not.toContainText("Favorite not saved");
    await expect(favoritesGroup(barList(page))).toHaveCount(1);
    await expect(star).toHaveAttribute("aria-pressed", "true", { timeout: 10_000 });
  } finally {
    await fixture.server.dispose().catch(() => {});
    await removePaths(stateDir, fixture.configDir, fixture.project);
  }
});

test("phantom: a stored favorite the restarted agent no longer advertises renders no row until it returns", async ({ page }) => {
  const stateDir = await newStateDir();
  const project = await realpath(await tempDir("acp-project-"));

  const withFavorite = await optionsServer({ stateDir, project, options: "1" });
  try {
    await establish(page, withFavorite);
    await openBarPicker(page);
    const star = rowByLabel(page, barList(page), "Model Two").locator(".model-picker-star");
    await star.click();
    await expect(star).toHaveAttribute("aria-pressed", "true", { timeout: 10_000 });
  } finally {
    await withFavorite.server.dispose().catch(() => {});
  }

  const unadvertised = await optionsServer({ stateDir, project, options: "m1" });
  try {
    await page.goto(unadvertised.server.url);
    await establish(page, unadvertised);
    await openBarPicker(page);
    // m2 is withheld by the agent: the stored value renders no phantom row.
    await expect(barList(page).locator(".model-picker-option")).toHaveCount(1);
    await expect(favoritesGroup(barList(page))).toHaveCount(0);
  } finally {
    await unadvertised.server.dispose().catch(() => {});
  }

  const restored = await optionsServer({ stateDir, project, options: "1" });
  try {
    await page.goto(restored.server.url);
    await establish(page, restored);
    await openBarPicker(page);
    // Still stored: restoring the advertised list brings the row back, no new write.
    await expect(favoritesGroup(barList(page))).toHaveCount(1);
    await expect(rowByLabel(page, barList(page), "Model Two")).toHaveCount(1);
  } finally {
    await restored.server.dispose().catch(() => {});
    await removePaths(stateDir, withFavorite.configDir, unadvertised.configDir, restored.configDir, project);
  }
});

// ---------------------------------------------------------------------------
// Task 3 — narrow widths and overlay bounds (titles carry the literal number)
// ---------------------------------------------------------------------------

for (const width of [240, 480] as const) {
  test(`session controls stay on one row within the ${width} px viewport and the model list stays inside it`, async ({ page }) => {
    await withOptionsServer({}, async ({ fixture }) => {
        // The rail's project controls need the default shell width; resize after
        // the chat is live so the width assertions measure the three named layouts.
        // At ≤600px there is no left strip: the viewport is the named chat width
        // plus 48px, and the chat-mount's 12px inline gutters on each side leave
        // a 24px-wider container than the named width.
        await establish(page, fixture);
        await page.setViewportSize({ width: width + 48, height: 900 });
        // Composer growth must not push the fixed overlay outside the viewport.
        await composer(page).fill(Array.from({ length: 8 }, (_, index) => `grown composer line ${index}`).join("\n"));

        const layout = await page.evaluate(() => {
          const barElement = document.querySelector("[data-role='status-bar']") as HTMLElement;
          const controls = document.querySelector("[data-role='status-controls']") as HTMLElement;
          const bottom = document.querySelector("[data-role='bottom']") as HTMLElement;
          return {
            scrollWidth: document.documentElement.scrollWidth,
            clientWidth: document.documentElement.clientWidth,
            barDirection: getComputedStyle(barElement).flexDirection,
            controlsWrap: getComputedStyle(controls).flexWrap,
            containerWidth: bottom.getBoundingClientRect().width,
          };
        });
        expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth);
        // Round 3 mobile composer: attach, options and send share one row; the
        // inline pickers stay reachable in that row's scrolling control strip.
        expect(layout.controlsWrap).toBe("nowrap");
        expect(layout.containerWidth).toBeGreaterThan(width + 16);
        expect(layout.containerWidth).toBeLessThanOrEqual(width + 26);
        expect(layout.barDirection).toBe("row");

        // The composer keeps the pickers inline below 280px (no fold into the panel).
        await expect(barPicker(page)).toBeVisible();
        await openBarPicker(page);
        const list = barList(page);
        await expect(list).toBeVisible();
        const box = await list.boundingBox();
        const viewport = page.viewportSize()!;
        expect(box).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(-0.5);
        expect(box!.y).toBeGreaterThanOrEqual(-0.5);
        expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 0.5);
        expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height + 0.5);

        const after = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
        }));
        expect(after.scrollWidth).toBeLessThanOrEqual(after.clientWidth);
    });
  });
}
