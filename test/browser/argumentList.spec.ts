// R05 (06.2-19): literal argument-list editor in the REAL built renderer
// (dist/webview.js). Exact argv round-trips, newline variants, zero/empty
// distinction, reorder, add-focus, failed-save retention, Saving guard.
import { test, expect, type Locator } from "@playwright/test";
import { openRenderer, type Renderer } from "./support/rendererHarness.js";

type ArgTextarea = Locator;

function rows(r: Renderer): Locator {
  return r.page.locator("div.arg-row");
}

function textareas(r: Renderer): ArgTextarea {
  return r.page.locator("textarea.arg-input");
}

function addBtn(r: Renderer): Locator {
  return r.page.locator("[data-role=agent-args-add]");
}

function saveBtn(r: Renderer): Locator {
  return r.page.locator("[data-role=agent-form-save]");
}

async function openForm(r: Renderer, args: string[], extra: Record<string, unknown> = {}): Promise<void> {
  await r.receive({
    t: "view", view: "add-form",
    literalValues: { name: "ag", displayName: "A", command: "npx", args },
    ...extra,
  });
}

async function submittedArgs(r: Renderer): Promise<string[]> {
  // Latest submit — a test may legitimately save more than once.
  const all = (await r.sent()).filter((x) => x.command === "agent-form/submit-argv");
  const m = all[all.length - 1];
  return ((m as { values?: { args?: string[] } }).values?.args) ?? [];
}

test("exact argv round-trips through the editor (quotes, whitespace, backslash, Unicode, percent, dashes)", async ({ browser }) => {
  const ctx = await browser.newContext();
  const r = await openRenderer(ctx);
  try {
    const args = ['a "b" c', "sp ace", "back\\slash", "ünïcode→", "100%", "--flag", "-x"];
    await openForm(r, args);
    await expect(textareas(r)).toHaveCount(args.length);
    for (let i = 0; i < args.length; i++) {
      await expect(textareas(r).nth(i)).toHaveValue(args[i]);
    }
    await saveBtn(r).click();
    expect(await submittedArgs(r)).toEqual(args);
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("newline variants: untouched CRLF and lone CR stay exact, edited rows read LF", async ({ browser }) => {
  const ctx = await browser.newContext();
  const r = await openRenderer(ctx);
  try {
    await openForm(r, ["crlf\r\nvalue", "lone\rcr", "plain\nlf"]);
    await saveBtn(r).click();
    expect(await submittedArgs(r)).toEqual(["crlf\r\nvalue", "lone\rcr", "plain\nlf"]);

    // a user edit in the third row returns browser-normalized LF only
    await r.receive({
      t: "view", view: "add-form",
      literalValues: { name: "ag", displayName: "A", command: "npx", args: ["crlf\r\nvalue", "lone\rcr", "typed\r\nrow"] },
    });
    await textareas(r).nth(2).fill("typed\r\nrow"); // typing = an edit
    await saveBtn(r).click();
    expect(await submittedArgs(r)).toEqual(["crlf\r\nvalue", "lone\rcr", "typed\nrow"]);
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("zero rows and one empty row are distinct", async ({ browser }) => {
  const ctx = await browser.newContext();
  const r = await openRenderer(ctx);
  try {
    await openForm(r, []);
    await expect(textareas(r)).toHaveCount(0);
    await saveBtn(r).click();
    expect(await submittedArgs(r)).toEqual([]);

    await openForm(r, [""]);
    await expect(textareas(r)).toHaveCount(1);
    await saveBtn(r).click();
    expect(await submittedArgs(r)).toEqual([""]);
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("add focuses the new row; remove falls back next/previous/Add", async ({ browser }) => {
  const ctx = await browser.newContext();
  const r = await openRenderer(ctx);
  try {
    await openForm(r, ["a", "b", "c"]);
    await addBtn(r).click();
    await expect(textareas(r)).toHaveCount(4);
    await expect(textareas(r).nth(3)).toBeFocused();

    await rows(r).nth(0).locator('button[data-action="remove"]').click();
    await expect(textareas(r).nth(0)).toBeFocused(); // next row

    await rows(r).nth(1).locator('button[data-action="remove"]').click(); // middle row: next row takes focus
    await expect(textareas(r).nth(1)).toBeFocused();

    await rows(r).nth(1).locator('button[data-action="remove"]').click(); // now the last row: previous takes focus
    await expect(textareas(r).nth(0)).toBeFocused();

    await rows(r).nth(0).locator('button[data-action="remove"]').click(); // only row left
    await expect(textareas(r)).toHaveCount(0);
    await expect(addBtn(r)).toBeFocused();
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("move reorders rows and keeps focus on the moved row; save sends the reordered vector", async ({ browser }) => {
  const ctx = await browser.newContext();
  const r = await openRenderer(ctx);
  try {
    await openForm(r, ["a", "b", "c"]);
    await rows(r).nth(0).locator('button[data-action="down"]').click();
    await expect(textareas(r).nth(1)).toBeFocused();
    await expect(textareas(r).nth(1)).toHaveValue("a");
    await saveBtn(r).click();
    expect(await submittedArgs(r)).toEqual(["b", "a", "c"]);

    await rows(r).nth(1).locator('button[data-action="up"]').click();
    await expect(textareas(r).nth(0)).toBeFocused();
    await expect(textareas(r).nth(0)).toHaveValue("a");
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("failed save re-push retains the entered rows and the focused row", async ({ browser }) => {
  const ctx = await browser.newContext();
  const r = await openRenderer(ctx);
  try {
    await openForm(r, ["x", "y"]);
    await textareas(r).nth(1).focus();
    await r.receive({
      t: "view", view: "add-form",
      literalValues: { name: "ag", displayName: "A", command: "npx", args: ["x", "y"] },
      errors: { command: "write failed" },
    });
    await expect(textareas(r).nth(0)).toHaveValue("x");
    await expect(textareas(r).nth(1)).toHaveValue("y");
    await expect(textareas(r).nth(1)).toBeFocused();
    await expect(r.page.locator("text=write failed")).toBeVisible();
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("duplicate save is disabled with a Saving status", async ({ browser }) => {
  const ctx = await browser.newContext();
  const r = await openRenderer(ctx);
  try {
    await openForm(r, []);
    await saveBtn(r).click();
    await expect(saveBtn(r)).toBeDisabled();
    await expect(saveBtn(r)).toHaveText(/saving/i);
    const intents = (await r.sent()).filter((m) => m.command === "agent-form/submit-argv");
    expect(intents.length).toBe(1);
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("malformed inbound args array shows an explicit error instead of guessed rows", async ({ browser }) => {
  const ctx = await browser.newContext();
  const r = await openRenderer(ctx);
  try {
    await r.receive({
      t: "view", view: "add-form",
      prefillArgs: ["ok", 42] as unknown as string[],
    });
    await expect(textareas(r)).toHaveCount(0);
    await expect(r.page.locator("text=/cannot be shown/i")).toBeVisible();
    await saveBtn(r).click();
    expect(await submittedArgs(r)).toEqual([]);
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("role-name locators and keyboard activation drive the editor; boundary moves are disabled", async ({ browser }) => {
  const ctx = await browser.newContext();
  const r = await openRenderer(ctx);
  try {
    await openForm(r, ["a", "b", "c"]);
    // role-name locators resolve the controls by their accessible names
    await expect(rows(r).nth(0).getByRole("button", { name: "↑" })).toBeDisabled();
    await expect(rows(r).nth(2).getByRole("button", { name: "↓" })).toBeDisabled();

    // keyboard: focus the middle row's down button and press Enter
    const down = rows(r).nth(1).getByRole("button", { name: "↓" });
    await down.focus();
    await r.page.keyboard.press("Enter");
    await expect(textareas(r).nth(2)).toHaveValue("b");
    await expect(textareas(r).nth(2)).toBeFocused();

    const remove = rows(r).nth(0).getByRole("button", { name: "Remove", exact: true });
    await remove.focus();
    await r.page.keyboard.press("Space");
    await expect(textareas(r)).toHaveCount(2);
    await saveBtn(r).click();
    expect(await submittedArgs(r)).toEqual(["c", "b"]);
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("a tab character inside an edited argument survives the save exactly", async ({ browser }) => {
  const ctx = await browser.newContext();
  const r = await openRenderer(ctx);
  try {
    await openForm(r, ["keep", "edit me"]);
    await textareas(r).nth(1).fill("tab\there");
    await saveBtn(r).click();
    expect(await submittedArgs(r)).toEqual(["keep", "tab\there"]);
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});
