import { test, expect } from "@playwright/test";
import webpack from "webpack";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { PANEL_STYLES } from "../../src/webview/styles";

const bundle = resolve("test-results/chat-mount-fixture.js");

test.beforeAll(async () => {
  await new Promise<void>((done, reject) => {
    webpack({ mode: "none", target: "web", entry: resolve("test/browser/support/chatMountEntry.ts"),
      output: { path: resolve("test-results"), filename: "chat-mount-fixture.js" },
      resolve: { extensions: [".ts", ".js"], extensionAlias: { ".js": [".ts", ".js"] } },
      module: { rules: [{ test: /\.ts$/, exclude: /node_modules/, use: { loader: "ts-loader", options: { transpileOnly: true, compilerOptions: { rootDir: "." } } } }] },
    }, (error, stats) => error || stats?.hasErrors() ? reject(error ?? new Error(stats?.toString("errors-only"))) : done());
  });
});

test("two real mounts isolate drafts and accessibility references through remount", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(String(error)));
  await page.setViewportSize({ width: 360, height: 700 });
  await page.emulateMedia({ reducedMotion: "reduce", forcedColors: "active" });
  await page.setContent(`<style>${PANEL_STYLES}</style><div id="first"></div><div id="second"></div>`);
  await page.addScriptTag({ content: readFileSync(bundle, "utf8") });
  await page.evaluate(() => {
    const fixture = window as any;
    fixture.mountFixture("first"); fixture.mountFixture("second");
    for (const id of ["first", "second"]) fixture.receiveFixture(id, {
      t: "view", view: "show-chat", chatId: id, cwd: "/workspace", bannerTitle: id,
      availableCommands: null, sessionOptions: { source: "none" },
    });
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
  await page.evaluate(() => {
    const fixture = window as any;
    fixture.disposeFixture("first"); fixture.mountFixture("first");
    fixture.receiveFixture("first", { t: "view", view: "show-chat", chatId: "first", cwd: "/workspace", bannerTitle: "first", availableCommands: null, sessionOptions: { source: "none" } });
  });
  await expect(second).toHaveValue("second draft");
  await first.fill("remounted");
  await first.press("Enter");
  const counts = await page.evaluate(() => {
    const sent = (window as any).sentFixture;
    return [sent.first.filter((m: any) => m.command === "chat/send").length, sent.second.filter((m: any) => m.command === "chat/send").length];
  });
  expect(counts).toEqual([1, 0]);
  expect(errors).toEqual([]);
});

test("matching forms in sibling mounts retain independent radio selections and labels", async ({ page }) => {
  await page.setContent(`<style>${PANEL_STYLES}</style><div id="first"></div><div id="second"></div>`);
  await page.addScriptTag({ content: readFileSync(bundle, "utf8") });
  await page.evaluate(() => {
    const fixture = window as any;
    for (const id of ["first", "second"]) {
      fixture.mountFixture(id);
      fixture.receiveFixture(id, { t: "view", view: "show-chat", chatId: id, cwd: "/workspace" });
      fixture.receiveFixture(id, { t: "interactions", chatId: id, interactions: [{
        kind: "elicitation", interactionId: "same", mode: "form", message: "Pick",
        fields: [{ name: "choice", label: "Choice", control: "select", options: [{ value: "a", label: "A" }, { value: "b", label: "B" }] },
          { name: "note", label: "Note", control: "text", required: true }], required: ["note"],
      }], settled: [], autoApprove: false });
    }
  });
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
  await page.setContent(`<style>${PANEL_STYLES}</style><button class="btn-primary" id="outside">Outside</button><div id="first"></div><div id="second"></div>`);
  await page.addScriptTag({ content: readFileSync(bundle, "utf8") });
  await page.evaluate(() => {
    const fixture = window as any;
    for (const id of ["first", "second"]) {
      fixture.mountFixture(id);
      fixture.receiveFixture(id, { t: "view", view: "show-chat", chatId: id, cwd: "/workspace", availableCommands: [{ name: "help", description: "Help" }] });
    }
  });
  expect(await page.locator("#outside").evaluate(el => getComputedStyle(el).minHeight)).not.toBe("24px");
  await expect(page.locator("#first .btn-primary").first()).toHaveCSS("min-height", "32px"); // the refreshed composer's 32px attach target
  await page.locator("#first textarea").fill("/");
  await page.locator("#second textarea").fill("/");
  await expect(page.locator("#first [role=listbox]")).toHaveCount(1);
  await expect(page.locator("#second [role=listbox]")).toHaveCount(1);
  const ids = await Promise.all(["first", "second"].map(id => page.locator(`#${id} textarea`).getAttribute("aria-activedescendant")));
  expect(ids[0]).not.toEqual(ids[1]);
  await page.evaluate(() => (window as any).disposeFixture("first"));
  await expect(page.locator("#second [role=listbox]")).toHaveCount(1);
});

test("matching timeline items reference disclosures in their own mount", async ({ page }) => {
  await page.setContent('<div id="first"></div><div id="second"></div>');
  await page.addScriptTag({ content: readFileSync(bundle, "utf8") });
  await page.evaluate(() => {
    const fixture = window as any;
    for (const id of ["first", "second"]) {
      fixture.mountFixture(id);
      fixture.receiveFixture(id, { t: "view", view: "show-chat", chatId: id, cwd: "/workspace" });
      fixture.receiveFixture(id, { t: "snapshot", chatId: id, rev: 1, items: [
        { type: "thought", id: "same", text: "thinking", html: "thinking", createdAt: 1, endedAt: 2 },
        { type: "tool", id: "tool", toolCallId: "tc", title: "Tool", status: "running", rawInputHtml: "input" },
      ] });
    }
  });
  for (const selector of [".thought-toggle", ".tool-toggle"]) {
    const ids = await Promise.all(["first", "second"].map(id => page.locator(`#${id} ${selector}`).getAttribute("aria-controls")));
    expect(ids[0]).toBeTruthy();
    expect(ids[0]).not.toBe(ids[1]);
    for (const [index, root] of ["first", "second"].entries()) {
      await expect(page.locator(`#${root} [id="${ids[index]}"]`)).toHaveCount(1);
    }
  }
});

test("shell and popup identifiers remain unique across simultaneous mounts", async ({ page }) => {
  await page.setContent('<div id="first"></div><div id="second"></div>');
  await page.addScriptTag({ content: readFileSync(bundle, "utf8") });
  await page.evaluate(() => {
    const fixture = window as any;
    for (const id of ["first", "second"]) {
      fixture.mountFixture(id);
      fixture.receiveFixture(id, { t: "view", view: "show-chat", chatId: id, cwd: "/workspace", availableCommands: [{ name: "help", description: "Help" }] });
    }
  });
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
  await page.setContent(`<style>${PANEL_STYLES} .chat-mount { height: 300px }</style><div id="first"></div><div id="second"></div>`);
  await page.addScriptTag({ content: readFileSync(bundle, "utf8") });
  await page.evaluate(() => {
    const fixture = window as any;
    for (const id of ["first", "second"]) {
      fixture.mountFixture(id);
      fixture.receiveFixture(id, { t: "view", view: "show-chat", chatId: "same", cwd: "/workspace" });
      fixture.receiveFixture(id, { t: "snapshot", chatId: "same", rev: 1, items: Array.from({ length: 50 }, (_, i) => ({ type: "notice", id: `item-${i}`, text: `Message ${i}` })) });
    }
  });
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
  await page.setContent('<div id="first"></div>');
  await page.addScriptTag({ content: readFileSync(bundle, "utf8") });
  const result = await page.evaluate(() => {
    const fixture = window as any;
    fixture.mountFixture("first");
    fixture.receiveFixture("first", { t: "view", view: "show-chat", chatId: "first", cwd: "/workspace" });
    const button = document.querySelector<HTMLButtonElement>('#first [data-role="composer-btn"]')!;
    fixture.disposeFixture("first");
    const before = fixture.sentFixture.first.length;
    button.click();
    fixture.receiveFixture("first", { t: "view", view: "show-chat", chatId: "first", cwd: "/workspace" });
    return { before, after: fixture.sentFixture.first.length, children: document.querySelector("#first")!.childElementCount };
  });
  expect(result.after).toBe(result.before);
  expect(result.children).toBe(0);
});
