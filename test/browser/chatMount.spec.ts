import { expect, test, testWithOptions } from "./support/fixtures.js";
import { buildFixture, removeFixture, type BuiltFixture } from "./support/buildFixture.js";
import { installChatFixturePage } from "./support/chatFixtureHarness.js";
import { PANEL_STYLES } from "../../src/webview/styles";

let fixture: BuiltFixture | null = null;

test.beforeAll(async () => {
  fixture = await buildFixture("chat-mount-fixture.js", "test/browser/support/chatFixtureEntry.ts");
});

test.afterAll(() => {
  removeFixture(fixture);
  fixture = null;
});

const pageHtml = (body: string, extraStyles = "") =>
  `<!doctype html><html><head><meta charset="utf-8"><style>${PANEL_STYLES}${extraStyles}</style></head><body>${body}</body></html>`;

testWithOptions("two real mounts isolate drafts and accessibility references through remount", { viewport: { width: 360, height: 700 }, reducedMotion: "reduce", forcedColors: "active" }, async ({ page }) => {
  const fx = await installChatFixturePage(page, {
    bundlePath: fixture!.path,
    html: pageHtml('<div id="first"></div><div id="second"></div>'),
  });
  await fx.mount("first");
  await fx.mount("second");
  for (const id of ["first", "second"]) await fx.receive(id, {
    t: "view", view: "show-chat", chatId: id, cwd: "/workspace", bannerTitle: id,
    availableCommands: null, sessionOptions: { source: "none" },
  });
  const first = page.locator("#first textarea");
  const second = page.locator("#second textarea");
  await first.fill("first draft");
  await second.fill("second draft");
  await expect(first).toHaveValue("first draft");
  await expect(second).toHaveValue("second draft");
  const firstToggle = page.locator('#first [data-role=view-menu-toggle]');
  const secondAuto = page.locator('#second [data-role=visibility-option][data-kind=reasoning][data-mode=auto]');
  await firstToggle.focus();
  await firstToggle.press("Enter"); // opens the View menu
  await expect(page.locator('#first [data-role=view-menu]')).toBeVisible();
  const firstCollapsed = page.locator('#first [data-role=visibility-option][data-kind=reasoning][data-mode=collapsed]');
  await firstCollapsed.click();
  await expect(firstCollapsed).toHaveAttribute("aria-checked", "true");
  await expect(page.locator('#first [data-role=visibility-option][data-kind=reasoning][data-mode=auto]')).toHaveAttribute("aria-checked", "false");
  await expect(secondAuto).toHaveAttribute("aria-checked", "true");
  const ids = await Promise.all([first.getAttribute("aria-describedby"), second.getAttribute("aria-describedby")]);
  expect(ids[0]).not.toEqual(ids[1]);
  for (const [index, root] of ["first", "second"].entries()) {
    await expect(page.locator(`#${root} [id="${ids[index]}"]`)).toHaveCount(1);
  }
  await fx.dispose("first");
  await fx.mount("first");
  await fx.receive("first", { t: "view", view: "show-chat", chatId: "first", cwd: "/workspace", bannerTitle: "first", availableCommands: null, sessionOptions: { source: "none" } });
  await expect(second).toHaveValue("second draft");
  await first.fill("remounted");
  await first.press("Enter");
  const counts = await Promise.all([
    fx.sent("first").then((sent) => sent.filter((m) => m.command === "chat/send").length),
    fx.sent("second").then((sent) => sent.filter((m) => m.command === "chat/send").length),
  ]);
  expect(counts).toEqual([1, 0]);
  expect(fx.pageErrors()).toEqual([]);
});

test("matching forms in sibling mounts retain independent radio selections and labels", async ({ page }) => {
  const fx = await installChatFixturePage(page, {
    bundlePath: fixture!.path,
    html: pageHtml('<div id="first"></div><div id="second"></div>'),
  });
  for (const id of ["first", "second"]) {
    await fx.mount(id);
    await fx.receive(id, { t: "view", view: "show-chat", chatId: id, cwd: "/workspace" });
    await fx.receive(id, { t: "interactions", chatId: id, interactions: [{
      kind: "elicitation", interactionId: "same", mode: "form", message: "Pick",
      fields: [{ name: "choice", label: "Choice", control: "select", options: [{ value: "a", label: "A" }, { value: "b", label: "B" }] },
        { name: "note", label: "Note", control: "text", required: true }], required: ["note"],
    }], settled: [], autoApprove: false });
  }
  const first = page.locator("#first");
  const second = page.locator("#second");
  await first.locator('input[type="radio"][value="a"]').check();
  await second.locator('input[type="radio"][value="b"]').check();
  await expect(first.locator('input[type="radio"][value="a"]')).toBeChecked();
  const firstInput = first.locator('[data-field-name="note"]');
  const secondInput = second.locator('[data-field-name="note"]');
  expect(await firstInput.getAttribute("id")).not.toEqual(await secondInput.getAttribute("id"));
  expect(await firstInput.getAttribute("aria-describedby")).not.toEqual(await secondInput.getAttribute("aria-describedby"));
});

test("styles and slash popups stay inside their owning mounts", async ({ page }) => {
  const fx = await installChatFixturePage(page, {
    bundlePath: fixture!.path,
    html: pageHtml('<button class="btn-primary" id="outside">Outside</button><div id="first"></div><div id="second"></div>'),
  });
  for (const id of ["first", "second"]) {
    await fx.mount(id);
    await fx.receive(id, { t: "view", view: "show-chat", chatId: id, cwd: "/workspace", availableCommands: [{ name: "help", description: "Help" }] });
  }
  expect(await page.locator("#outside").evaluate(el => getComputedStyle(el).minHeight)).not.toBe("24px");
  await expect(page.locator("#first .composer-attach")).toHaveCSS("min-height", "32px");
  await page.locator("#first textarea").fill("/");
  await page.locator("#second textarea").fill("/");
  await expect(page.locator("#first [role=listbox]")).toHaveCount(1);
  await expect(page.locator("#second [role=listbox]")).toHaveCount(1);
  const ids = await Promise.all(["first", "second"].map(id => page.locator(`#${id} textarea`).getAttribute("aria-activedescendant")));
  expect(ids[0]).not.toEqual(ids[1]);
  await fx.dispose("first");
  await expect(page.locator("#second [role=listbox]")).toHaveCount(1);
});

test("matching timeline items reference disclosures in their own mount", async ({ page }) => {
  const fx = await installChatFixturePage(page, {
    bundlePath: fixture!.path,
    html: '<div id="first"></div><div id="second"></div>',
  });
  for (const id of ["first", "second"]) {
    await fx.mount(id);
    await fx.receive(id, { t: "view", view: "show-chat", chatId: id, cwd: "/workspace" });
    await fx.receive(id, { t: "snapshot", chatId: id, rev: 1, items: [
      { type: "thought", id: "same", text: "thinking", html: "thinking", createdAt: 1, endedAt: 2 },
      { type: "tool", id: "tool", toolCallId: "tc", title: "Tool", status: "running", rawInputHtml: "input" },
    ] });
  }
  for (const selector of [".thought-toggle", "[data-role='tool-toggle']"]) {
    const ids = await Promise.all(["first", "second"].map(id => page.locator(`#${id} ${selector}`).getAttribute("aria-controls")));
    expect(ids[0]).toBeTruthy();
    expect(ids[0]).not.toBe(ids[1]);
    for (const [index, root] of ["first", "second"].entries()) {
      await expect(page.locator(`#${root} [id="${ids[index]}"]`)).toHaveCount(1);
    }
  }
});

test("shell and popup identifiers remain unique across simultaneous mounts", async ({ page }) => {
  const fx = await installChatFixturePage(page, {
    bundlePath: fixture!.path,
    html: '<div id="first"></div><div id="second"></div>',
  });
  for (const id of ["first", "second"]) {
    await fx.mount(id);
    await fx.receive(id, { t: "view", view: "show-chat", chatId: id, cwd: "/workspace", availableCommands: [{ name: "help", description: "Help" }] });
  }
  for (const root of ["first", "second"]) {
    await page.locator(`#${root} textarea`).fill("/");
    for (const role of ["timeline", "bottom", "composer-input", "composer-btn", "status-bar", "slash-popup"]) {
      await expect(page.locator(`#${root} [data-role="${role}"]`)).toHaveCount(1);
    }
    const input = page.locator(`#${root} textarea`);
    const active = await input.getAttribute("aria-activedescendant");
    await expect(page.locator(`#${root} [id="${active}"]`)).toHaveCount(1);
  }
  const duplicates = await page.evaluate(() => {
    const ids = [...document.querySelectorAll("[id]")].map(el => el.id);
    return ids.filter((id, index) => ids.indexOf(id) !== index);
  });
  expect(duplicates).toEqual([]);
});

test("scroll and visibility preferences remain independent for the same chat identity", async ({ page }) => {
  const fx = await installChatFixturePage(page, {
    bundlePath: fixture!.path,
    html: pageHtml('<div id="first"></div><div id="second"></div>', " .chat-mount { height: 300px }"),
  });
  for (const id of ["first", "second"]) {
    await fx.mount(id);
    await fx.receive(id, { t: "view", view: "show-chat", chatId: "same", cwd: "/workspace" });
    await fx.receive(id, { t: "snapshot", chatId: "same", rev: 1, items: Array.from({ length: 50 }, (_, i) => ({ type: "notice", id: `item-${i}`, text: `Message ${i}` })) });
  }
  const first = page.locator('#first [data-role="timeline"]');
  const second = page.locator('#second [data-role="timeline"]');
  await first.evaluate(el => { el.scrollTop = 0; });
  await second.evaluate(el => { el.scrollTop = el.scrollHeight; });
  expect(await first.evaluate(el => el.scrollTop)).toBe(0);
  expect(await second.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await page.locator('#first [data-role="view-menu-toggle"]').click();
  await page.locator('#first [data-role="visibility-option"][data-kind="reasoning"][data-mode="collapsed"]').click();
  await expect(page.locator('#first [data-role="visibility-option"][data-kind="reasoning"][data-mode="collapsed"]')).toHaveAttribute("aria-checked", "true");
  await expect(page.locator('#second [data-role="visibility-option"][data-kind="reasoning"][data-mode="auto"]')).toHaveAttribute("aria-checked", "true");
});

test("disposed mount rejects detached control events and late host messages", async ({ page }) => {
  await installChatFixturePage(page, {
    bundlePath: fixture!.path,
    html: '<div id="first"></div>',
  });
  const result = await page.evaluate(() => {
    const fixtureApi = window.__chatFixture!;
    fixtureApi.mount("first");
    fixtureApi.receive("first", { t: "view", view: "show-chat", chatId: "first", cwd: "/workspace" });
    const button = document.querySelector<HTMLButtonElement>('#first [data-role="composer-btn"]')!;
    fixtureApi.dispose("first");
    const before = fixtureApi.sent("first").length;
    button.click();
    fixtureApi.receive("first", { t: "view", view: "show-chat", chatId: "first", cwd: "/workspace" });
    return { before, after: fixtureApi.sent("first").length, children: document.querySelector("#first")!.childElementCount };
  });
  expect(result.after).toBe(result.before);
  expect(result.children).toBe(0);
});
