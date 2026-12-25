// 53-05 (FILE-01/FILE-02/FILE-04): the composed Files region in real Chromium
// against a real server. Tree/file round-trips, the host-resolved stored
// location, inert HTML/SVG text, toggles, refresh, visibility re-reads and the
// client never constructing an authority path. Linux/Chromium only.
import { expect, type Page } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sentFrames } from "./support/frames";
import { openProject } from "./support/openChat";
import { startAgent } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";

const FILES_AGENT = join(process.cwd(), "test/browser/webapp/support/filesAgent.ts");
const VISUAL_AGENT = join(process.cwd(), "test/browser/webapp/support/visualAgent.ts");

type WireFrame = Record<string, unknown>;

function filesFrames(frames: WireFrame[], command: "files/list" | "files/read"): WireFrame[] {
  return frames.filter(frame => frame.command === command);
}

/** Every client-supplied path is project-relative: no absolute, no traversal. */
function assertProjectRelative(frames: WireFrame[]): void {
  for (const frame of frames) {
    if (frame.command !== "files/list" && frame.command !== "files/read") continue;
    const path = frame.path;
    expect(typeof path, "files path is a string").toBe("string");
    const value = path as string;
    expect(value.startsWith("/"), `absolute path leaked: ${value}`).toBe(false);
    expect(value.includes("\\"), `separator leaked: ${value}`).toBe(false);
    expect(value.split("/").includes(".."), `traversal leaked: ${value}`).toBe(false);
    expect(/^[A-Za-z]:/.test(value), `drive path leaked: ${value}`).toBe(false);
  }
}

async function filesServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-files-"));
  const configPath = join(configDir, "agents.json");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-files-project-")));
  await writeFile(join(project, "hello.txt"), "alpha\nbravo\ncharlie\n");
  await writeFile(join(project, ".secret.txt"), "hidden body\n");
  await writeFile(join(project, "long.txt"), "x".repeat(5_000));
  await writeFile(join(project, "deep.txt"), Array.from({ length: 400 }, (_, index) => `line ${index + 1}`).join("\n") + "\n");
  await writeFile(join(project, "payload.html"), "<script>alert(1)</script><svg onload=\"alert(2)\"></svg>\n");
  await mkdir(join(project, "sub"));
  await writeFile(join(project, "sub", "nested.txt"), "nested\n");
  await mkdir(join(project, "src", "http"), { recursive: true });
  await writeFile(join(project, "src", "http", "client.ts"), "export const client = 1;\n");
  await writeFile(configPath, JSON.stringify({
    smoke: { command: process.execPath, args: [FILES_AGENT], displayName: "Files Agent" },
    visual: { command: process.execPath, args: [VISUAL_AGENT], displayName: "Visual Agent" },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  return { server, project, dispose: () => server.dispose() };
}

type Ctx = Awaited<ReturnType<typeof filesServer>>;

const row = (page: Page, path: string) => page.locator(`#files-tree [data-path="${path}"]`);
const contentBody = (page: Page) => page.locator("#files-content .files-body");
const announcer = (page: Page) => page.locator("#files-announcer");

async function openFiles(page: Page): Promise<void> {
  // openProject leaves the Projects drawer open; Files is the background column.
  if (await page.locator("#shell-drawer").isVisible()) await page.locator("#shell-drawer-close").click();
  if ((await page.locator("#shell-body").getAttribute("data-files")) === "closed") {
    await page.locator("#files-toggle").click();
  }
  await expect(page.locator("#shell-body")).toHaveAttribute("data-files", "column");
  await expect(page.locator("#files-tree [data-path]").first()).toBeVisible();
}

async function openFile(page: Page, path: string): Promise<void> {
  await row(page, path).click();
  await expect(page.locator("#files-content-path")).toHaveText(path);
  await expect(page.locator("#files-content .files-gutter")).toBeVisible();
}

/** The left edge of the three anchors that form the Files left rail. */
async function leftRail(page: Page): Promise<{ heading: number; icon: number; path: number }> {
  return page.evaluate(() => {
    const left = (selector: string): number => {
      const node = document.querySelector(selector) as HTMLElement | null;
      return node === null ? Number.NaN : node.getBoundingClientRect().left;
    };
    // The tabs paint the title; the region's heading is for screen readers.
    const tab = document.querySelector("#right-tab-chat") as HTMLElement;
    return {
      heading: tab.getBoundingClientRect().left + parseFloat(getComputedStyle(tab).paddingLeft),
      icon: left('#files-tree [role="treeitem"] .files-row-chevron'),
      path: left("#files-content-path"),
    };
  });
}

function expectOneLeftRail(rail: { heading: number; icon: number; path: number }): void {
  expect(Math.abs(rail.heading - rail.icon), JSON.stringify(rail)).toBeLessThanOrEqual(1);
  expect(Math.abs(rail.heading - rail.path), JSON.stringify(rail)).toBeLessThanOrEqual(1);
}

async function chatWithStoredLocation(page: Page, ctx: Ctx): Promise<void> {
  await openProject(page, ctx.server.url, ctx.project);
  await startAgent(page, "smoke");
  const composer = page.locator("textarea[data-role='composer-input']");
  await composer.fill("go");
  await composer.press("Enter");
  // Locations live inside the tool row's disclosure; expand it once.
  await expect(page.locator("#app .row.tool")).toBeVisible();
  await page.locator("#app .row.tool .tool-toggle").click();
  await expect(page.locator("#app .loc").filter({ hasText: "Open file — hello.txt:2" })).toBeVisible();
}

test("opening Files lists the root, expands a directory and reads one file", async ({ page }) => {
  const ctx = await filesServer();
  const frames = sentFrames<WireFrame>(page);
  try {
    await openProject(page, ctx.server.url, ctx.project);
    await openFiles(page);
    await expect(row(page, "sub")).toBeVisible();
    await expect(row(page, "hello.txt")).toBeVisible();

    await row(page, "sub").click();
    await expect(row(page, "sub/nested.txt")).toBeVisible();

    await openFile(page, "hello.txt");
    await expect(contentBody(page)).toHaveText("alpha\nbravo\ncharlie\n");
    await expect(page.locator("#files-content-line")).toHaveText("");
    await expect(page.locator(".files-line[data-requested='true']")).toHaveCount(0);

    expect(filesFrames(frames, "files/list").map(frame => frame.path)).toEqual(["", "sub"]);
    expect(filesFrames(frames, "files/read").map(frame => frame.path)).toEqual(["hello.txt"]);
    assertProjectRelative(frames);

    await page.locator("#files-close").click();
    await expect(page.locator("#shell-body")).toHaveAttribute("data-files", "closed");
    await expect(page.locator("#files-region")).toBeHidden();
    await expect(page.locator("#files-toggle")).toBeFocused();
  } finally { await ctx.dispose(); }
});

test("an expanded directory stacks its children below the parent at a 12px indent", async ({ page }) => {
  const ctx = await filesServer();
  try {
    await openProject(page, ctx.server.url, ctx.project);
    await openFiles(page);
    await row(page, "sub").click();
    await expect(row(page, "sub/nested.txt")).toBeVisible();

    const geometry = await page.evaluate(() => {
      const parent = document.querySelector('#files-tree [data-path="sub"]') as HTMLElement;
      const child = document.querySelector('#files-tree [data-path="sub/nested.txt"]') as HTMLElement;
      const rootFile = document.querySelector('#files-tree [data-path="hello.txt"]') as HTMLElement;
      const name = parent.querySelector(".files-row-name") as HTMLElement;
      const pane = document.querySelector("#files-tree-pane") as HTMLElement;
      const p = parent.getBoundingClientRect();
      const n = name.getBoundingClientRect();
      const c = child.getBoundingClientRect();
      return {
        parentNameBottom: n.bottom,
        parentLeft: p.left,
        childTop: c.top,
        childLeft: c.left,
        childRight: c.right,
        paneRight: pane.getBoundingClientRect().right,
        parentExpanded: parent.getAttribute("aria-expanded"),
        childExpanded: child.getAttribute("aria-expanded"),
        dirChevron: parent.querySelector(".files-row-chevron svg") !== null,
        fileChevron: child.querySelector(".files-row-chevron svg") !== null,
        fileChevronSlot: rootFile.querySelector(".files-row-chevron") !== null,
        dirNameLeft: name.getBoundingClientRect().left,
        fileNameLeft: (rootFile.querySelector(".files-row-name") as HTMLElement).getBoundingClientRect().left,
      };
    });
    // Stacked on its own line, not a horizontal flex sibling.
    expect(geometry.childTop).toBeGreaterThanOrEqual(geometry.parentNameBottom - 0.5);
    expect(geometry.childLeft - geometry.parentLeft).toBeGreaterThanOrEqual(12);
    expect(geometry.childLeft - geometry.parentLeft).toBeLessThanOrEqual(13);
    expect(geometry.childRight).toBeLessThanOrEqual(geometry.paneRight + 1);
    expect(geometry.parentExpanded).toBe("true");
    expect(geometry.childExpanded).toBeNull();
    expect(geometry.dirChevron).toBe(true);
    expect(geometry.fileChevron).toBe(false);
    expect(geometry.fileChevronSlot).toBe(true);
    expect(Math.abs(geometry.dirNameLeft - geometry.fileNameLeft)).toBeLessThanOrEqual(1);
  } finally { await ctx.dispose(); }
});

test("a stored location opens the region, ancestors, selection and one requested line", async ({ page }) => {
  const ctx = await filesServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await chatWithStoredLocation(page, ctx);
    await expect(page.locator("#shell-body")).toHaveAttribute("data-files", "closed");
    const before = frames.length;

    await page.locator("#app .loc").filter({ hasText: "Open file — hello.txt:2" }).click();

    await expect(page.locator("#shell-body")).toHaveAttribute("data-files", "column");
    await expect(page.locator("#files-content-path")).toHaveText("hello.txt");
    await expect(page.locator("#files-content-line")).toHaveText("Line 2");
    const marker = page.locator(".files-line[data-requested='true']");
    await expect(marker).toHaveCount(1);
    await expect(marker).toHaveText("bravo");
    await expect(announcer(page)).toHaveText("Opened hello.txt at line 2.");
    await expect(page.locator("#files-content")).toBeFocused();

    // Exactly one client read at the captured line; the browser resolved the
    // stored location from its own records and never sent the intent.
    const read = filesFrames(frames.slice(before), "files/read");
    expect(read).toHaveLength(1);
    expect(read[0]).toMatchObject({ path: "hello.txt", line: 2 });
    const openIntent = frames.filter(frame => frame.command === "tool/open-location");
    expect(openIntent).toHaveLength(0);
    assertProjectRelative(frames);

    // The marker is scrolled into view inside the content scroller.
    const scrolled = await page.evaluate(() => {
      const mark = document.querySelector(".files-line[data-requested='true']") as HTMLElement;
      const scroll = document.querySelector("#files-content-scroll") as HTMLElement;
      const markRect = mark.getBoundingClientRect();
      const scrollRect = scroll.getBoundingClientRect();
      return markRect.top >= scrollRect.top - 1 && markRect.bottom <= scrollRect.bottom + 1;
    });
    expect(scrolled).toBe(true);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a stored line below the fold scrolls the content scroller", async ({ page }) => {
  const ctx = await filesServer();
  try {
    await chatWithStoredLocation(page, ctx);
    await page.locator("#app .loc").filter({ hasText: "Open file — deep.txt:320" }).click();
    await expect(page.locator("#files-content-path")).toHaveText("deep.txt");
    await expect(page.locator(".files-line[data-requested='true']")).toHaveCount(1);

    const measured = await page.evaluate(() => {
      const scroll = document.querySelector("#files-content-scroll") as HTMLElement;
      const mark = document.querySelector(".files-line[data-requested='true']") as HTMLElement;
      const s = scroll.getBoundingClientRect();
      const m = mark.getBoundingClientRect();
      return { scrollTop: scroll.scrollTop, visible: m.top >= s.top - 1 && m.bottom <= s.bottom + 1 };
    });
    expect(measured.scrollTop).toBeGreaterThan(0);
    expect(measured.visible).toBe(true);
  } finally { await ctx.dispose(); }
});

test("HTML and SVG file content renders as inert text with no request or element", async ({ page }) => {
  const ctx = await filesServer();
  const requests: string[] = [];
  const errors: string[] = [];
  page.on("request", request => requests.push(request.url()));
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openProject(page, ctx.server.url, ctx.project);
    await openFiles(page);
    requests.length = 0;

    await openFile(page, "payload.html");
    await expect(contentBody(page)).toContainText("<script>alert(1)</script><svg onload=\"alert(2)\"></svg>");
    await page.waitForTimeout(300);

    expect(requests).toEqual([]);
    expect(errors).toEqual([]);
    const unsafe = await page.evaluate(() => {
      const content = document.querySelector("#files-content") as HTMLElement;
      return {
        frames: content.querySelectorAll("iframe, object, embed, script, svg").length,
        links: content.querySelectorAll("[src], [href], [srcdoc]").length,
        markup: content.querySelectorAll(".files-body *").length,
      };
    });
    expect(unsafe).toEqual({ frames: 0, links: 0, markup: 0 });
  } finally { await ctx.dispose(); }
});

test("hidden and wrap toggles change the tree and the content axis", async ({ page }) => {
  const ctx = await filesServer();
  try {
    await openProject(page, ctx.server.url, ctx.project);
    await openFiles(page);
    await expect(row(page, ".secret.txt")).toHaveCount(0);

    await page.locator("#files-hidden-toggle").click();
    await expect(page.locator("#files-hidden-toggle")).toHaveAttribute("aria-pressed", "true");
    await expect(row(page, ".secret.txt")).toBeVisible();
    await expect(announcer(page)).toHaveText("Hidden files shown.");

    await openFile(page, "long.txt");
    const scroll = page.locator("#files-content-scroll");
    await expect(scroll).toHaveAttribute("data-wrap", "false");
    expect(await page.locator("#files-content .files-body").evaluate(el => getComputedStyle(el).whiteSpace)).toBe("pre");
    expect(await page.locator("#files-content .files-gutter").evaluate(el => getComputedStyle(el).lineHeight)).toBe("21px");

    await page.locator("#files-wrap-toggle").click();
    await expect(scroll).toHaveAttribute("data-wrap", "true");
    await expect(page.locator("#files-wrap-toggle")).toHaveAttribute("aria-pressed", "true");
    expect(await page.locator("#files-content .files-body").evaluate(el => getComputedStyle(el).whiteSpace)).toBe("pre-wrap");
    expect(await page.locator("#files-content .files-gutter").evaluate(el => getComputedStyle(el).display)).toBe("none");
    await expect(announcer(page)).toHaveText("Long lines wrap.");
  } finally { await ctx.dispose(); }
});

test("Refresh files re-lists every open folder and re-reads the open file once", async ({ page }) => {
  const ctx = await filesServer();
  const frames = sentFrames<WireFrame>(page);
  try {
    await openProject(page, ctx.server.url, ctx.project);
    await openFiles(page);
    await row(page, "sub").click();
    await expect(row(page, "sub/nested.txt")).toBeVisible();
    await openFile(page, "sub/nested.txt");
    const before = frames.length;

    await page.locator("#files-refresh").click();
    await expect.poll(() => filesFrames(frames.slice(before), "files/list").length).toBe(2);
    await expect.poll(() => filesFrames(frames.slice(before), "files/read").length).toBe(1);
    expect(filesFrames(frames.slice(before), "files/list").map(frame => frame.path).sort()).toEqual(["", "sub"]);
    expect(filesFrames(frames.slice(before), "files/read")[0].path).toBe("sub/nested.txt");
    assertProjectRelative(frames);
  } finally { await ctx.dispose(); }
});

test("hidden→visible re-reads once while open and never while closed or on focus", async ({ page }) => {
  const ctx = await filesServer();
  const frames = sentFrames<WireFrame>(page);
  try {
    await openProject(page, ctx.server.url, ctx.project);
    await openFiles(page);
    await openFile(page, "hello.txt");

    const setVisibility = async (state: "hidden" | "visible") => {
      await page.evaluate(value => {
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => value });
        document.dispatchEvent(new Event("visibilitychange"));
      }, state);
    };

    let before = frames.length;
    await setVisibility("hidden");
    await page.waitForTimeout(150);
    expect(frames.length).toBe(before); // never while hidden
    await setVisibility("visible");
    await expect.poll(() => filesFrames(frames.slice(before), "files/list").length).toBe(1);
    await expect.poll(() => filesFrames(frames.slice(before), "files/read").length).toBe(1);

    // focus/blur alone issues nothing
    before = frames.length;
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.waitForTimeout(150);
    expect(frames.length).toBe(before);

    // closed → returning to visible issues nothing
    await page.locator("#files-close").click();
    await expect(page.locator("#shell-body")).toHaveAttribute("data-files", "closed");
    before = frames.length;
    await setVisibility("hidden");
    await setVisibility("visible");
    await page.waitForTimeout(200);
    expect(frames.length).toBe(before);
  } finally { await ctx.dispose(); }
});


// Stage 6.4 (proposal S1): "No file open" is a neutral empty state, not an
// error. Real refusals keep the error-toned heading.
test("the no-file empty state is neutral, not error-coloured", async ({ page }) => {
  const ctx = await filesServer();
  try {
    await openProject(page, ctx.server.url, ctx.project);
    await openFiles(page);
    const title = page.locator("[data-role='files-content'] .acp-empty-title");
    await expect(title).toHaveText("No file open");
    const colors = await page.evaluate(() => {
      const content = document.querySelector("[data-role='files-content']") as HTMLElement;
      const titleElement = content.querySelector(".acp-empty-title") as HTMLElement;
      const probe = document.createElement("span");
      probe.style.color = "var(--acp-bad)";
      content.append(probe);
      const bad = getComputedStyle(probe).color;
      probe.remove();
      return { title: getComputedStyle(titleElement).color, bad };
    });
    expect(colors.title).not.toBe(colors.bad);
  } finally { await ctx.dispose(); }
});

// Stage 6.4: the title band, the tree rows and the content path inset by the
// same 8px, so the heading, the first row's icon and the content path sit on
// one left rail. A narrow pane keeps "Files" whole by shrinking the path chip.
test("the Files heading, tree icons and content path share one left rail at desktop and narrow", async ({ page }) => {
  const ctx = await filesServer();
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openProject(page, ctx.server.url, ctx.project);
    await openFiles(page);
    await openFile(page, "hello.txt");
    expectOneLeftRail(await leftRail(page));

    // Crossing into the narrow layout moves the open region into the drawer.
    await page.setViewportSize({ width: 365, height: 800 });
    await expect(page.locator("#shell-drawer")).toBeVisible();
    await page.locator("#shell-drawer-close").click();
    await expect(page.locator("#shell-drawer")).toBeHidden();
    await page.locator("#strip-files").click();
    await expect(page.locator("#shell-drawer")).toBeVisible();
    await expect(page.locator("#files-tree [data-path]").first()).toBeVisible();
    await openFile(page, "hello.txt");

    const drawer = await page.evaluate(() => {
      const head = document.querySelector("#files-head") as HTMLElement;
      const heading = document.querySelector("#files-heading") as HTMLElement;
      // While hosted the region heading is sr-only; the drawer title is its
      // visible counterpart, so the no-clipping check reads that one.
      const title = document.querySelector("#shell-drawer-title") as HTMLElement;
      const drawerBox = document.querySelector("#shell-drawer") as HTMLElement;
      const controls = Array.from(document.querySelectorAll("#files-controls .acp-icon-btn")) as HTMLElement[];
      return {
        headingText: heading.textContent,
        titleText: title.textContent,
        titleScrollWidth: title.scrollWidth,
        titleClientWidth: title.clientWidth,
        headHeight: head.getBoundingClientRect().height,
        headRight: head.getBoundingClientRect().right,
        drawerRight: drawerBox.getBoundingClientRect().right,
        controlWidths: controls.filter(node => node.offsetParent !== null).map(node => node.getBoundingClientRect().width),
      };
    });
    // One 40px band plus its 1px border, never two rows, inside the drawer.
    expect(drawer.headHeight, JSON.stringify(drawer)).toBeLessThanOrEqual(41);
    expect(drawer.headRight).toBeLessThanOrEqual(drawer.drawerRight + 1);
    expect(drawer.headingText).toBe("Files");
    expect(drawer.titleText).toBe("Files");
    expect(drawer.titleScrollWidth, JSON.stringify(drawer)).toBeLessThanOrEqual(drawer.titleClientWidth + 1);
    expect(drawer.controlWidths.length).toBeGreaterThan(0);
    for (const width of drawer.controlWidths) expect(width).toBeGreaterThanOrEqual(32);
    expectOneLeftRail(await leftRail(page));

    // The tab that names the pane must stay whole in the narrow column instead
    // of collapsing to "F…".
    await page.setViewportSize({ width: 800, height: 800 });
    await expect(page.locator("#shell-drawer")).toBeHidden();
    await page.locator("#files-toggle").click();
    await expect(page.locator("#shell-body")).toHaveAttribute("data-files", "column");
    await expect(page.locator("#right-tab-files")).toBeVisible();
    await openFile(page, "hello.txt");
    const heading = await page.evaluate(() => {
      const node = document.querySelector("#right-tab-files") as HTMLElement;
      return { text: node.textContent, scrollWidth: node.scrollWidth, clientWidth: node.clientWidth };
    });
    expect(heading.text).toBe("Files");
    expect(heading.scrollWidth, JSON.stringify(heading)).toBeLessThanOrEqual(heading.clientWidth + 1);
    expectOneLeftRail(await leftRail(page));
  } finally { await ctx.dispose(); }
});

test("the preview header shows the relative path as a breadcrumb at body text size with actions on the right", async ({ page }) => {
  const ctx = await filesServer();
  try {
    await openProject(page, ctx.server.url, ctx.project);
    await openFiles(page);
    await row(page, "sub").click();
    await openFile(page, "sub/nested.txt");
    const info = await page.evaluate(() => {
      const path = document.querySelector("#files-content-path") as HTMLElement;
      const head = document.querySelector("#files-content-head") as HTMLElement;
      const body = document.querySelector("#files-content .files-body") as HTMLElement;
      const dir = path.querySelector(".files-crumb-dir") as HTMLElement | null;
      const file = path.querySelector(".files-crumb-file") as HTMLElement | null;
      const wrap = document.querySelector("#files-wrap-toggle") as HTMLElement;
      const pathRect = path.getBoundingClientRect();
      const wrapRect = wrap.getBoundingClientRect();
      return {
        text: path.textContent,
        title: path.title,
        dirText: dir === null ? null : dir.textContent,
        fileText: file === null ? null : file.textContent,
        dirColor: dir === null ? null : getComputedStyle(dir).color,
        fileColor: file === null ? null : getComputedStyle(file).color,
        fileWeight: file === null ? null : getComputedStyle(file).fontWeight,
        pathSize: getComputedStyle(path).fontSize,
        bodySize: getComputedStyle(body).fontSize,
        wrapInHead: head.contains(wrap),
        wrapRight: wrapRect.left > pathRect.right - 1,
        wrapLabel: wrap.getAttribute("aria-label"),
      };
    });
    expect(info.text).toBe("sub/nested.txt");
    expect(info.title).toBe("sub/nested.txt");
    expect(info.dirText).toBe("sub");
    expect(info.fileText).toBe("nested.txt");
    expect(info.fileColor).not.toBe(info.dirColor);
    expect(info.fileWeight).toBe("400");
    expect(info.pathSize).toBe(info.bodySize);
    expect(info.wrapInHead).toBe(true);
    expect(info.wrapRight).toBe(true);
    expect(info.wrapLabel).toBe("Wrap lines");
  } finally { await ctx.dispose(); }
});

test("the tree/preview splitter resizes by keyboard and drag and persists its height", async ({ page }) => {
  const ctx = await filesServer();
  try {
    await openProject(page, ctx.server.url, ctx.project);
    await openFiles(page);
    const split = page.getByRole("separator", { name: "Resize file tree" });
    const pane = page.locator("#files-tree-pane");
    await expect(split).toBeVisible();
    await expect(split).toHaveAttribute("aria-orientation", "horizontal");
    await expect(split).toHaveAttribute("aria-valuemin", "80");
    await expect(split).toHaveAttribute("aria-valuenow", "180");
    const height = () => pane.evaluate(el => el.getBoundingClientRect().height);
    const initial = await height();
    expect(Math.abs(initial - 180)).toBeLessThanOrEqual(1.5);

    await split.focus();
    await page.keyboard.press("ArrowDown");
    await expect(split).toHaveAttribute("aria-valuenow", "188");
    expect(await height()).toBeGreaterThan(initial + 7);
    await page.keyboard.press("Shift+ArrowDown");
    await expect(split).toHaveAttribute("aria-valuenow", "220");
    const beforeDrag = await height();

    const box = (await split.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 30, { steps: 3 });
    await page.mouse.up();
    await expect.poll(async () => Number(await split.getAttribute("aria-valuenow"))).toBeGreaterThanOrEqual(245);
    expect(await height()).toBeGreaterThan(beforeDrag + 20);

    await split.focus();
    await page.keyboard.press("Home");
    await expect(split).toHaveAttribute("aria-valuenow", "180");
    expect(Math.abs((await height()) - 180)).toBeLessThanOrEqual(1.5);
    expect(await page.evaluate(() => sessionStorage.getItem("schaltpult.files.treeHeight"))).toBe("180");
  } finally { await ctx.dispose(); }
});

test("edit-kind tool calls mark the changed file and its parent directories in the tree", async ({ page }) => {
  const ctx = await filesServer();
  try {
    await openProject(page, ctx.server.url, ctx.project);
    await startAgent(page, "visual");
    const composer = page.locator("textarea[data-role='composer-input']");
    await composer.fill("Harden the retry logic in the http client");
    await composer.press("Enter");
    await expect(page.getByText("One test still fails", { exact: false })).toBeVisible({ timeout: 30_000 });
    await openFiles(page);

    const src = row(page, "src");
    await expect(src.locator(".files-row-dot")).toHaveCount(1);
    await expect(src.locator(".files-row-dot")).toHaveAttribute("title", "Contains changed files");
    await expect(src).toHaveAttribute("aria-label", /contains changed files/);
    await src.click();
    await expect(row(page, "src/http")).toBeVisible();
    await expect(row(page, "src/http").locator(".files-row-dot")).toHaveCount(1);
    await row(page, "src/http").click();
    const file = row(page, "src/http/client.ts");
    await expect(file).toBeVisible();
    await expect(file.locator(".files-row-badge")).toHaveText("M");
    await expect(file.locator(".files-row-badge")).toHaveAttribute("title", "Changed in this conversation");
    await expect(file).toHaveAttribute("aria-label", /changed in this conversation/);
    await expect(row(page, "hello.txt").locator(".files-row-badge")).toHaveCount(0);
  } finally { await ctx.dispose(); }
});

test("a stored location outside the project shows the cannot-open refusal and opens nothing", async ({ page }) => {
  const ctx = await filesServer();
  const frames = sentFrames<WireFrame>(page);
  try {
    await chatWithStoredLocation(page, ctx);
    await page.locator("#app .loc").filter({ hasText: "Open file — outside.txt:1" }).click();
    await expect(announcer(page)).toHaveText("This location is outside the selected project and cannot be opened.");
    const content = page.locator("#files-content");
    await expect(content.locator(".files-state-heading")).toHaveText("Outside project");
    await expect(content.locator(".files-state-body")).toContainText("cannot be opened");
    await expect(page.locator("#files-content-path")).not.toHaveText("outside.txt");
    expect(filesFrames(frames, "files/read").some(frame => String(frame.path).includes("outside"))).toBe(false);
    expect(frames.some(frame => frame.command === "tool/open-location")).toBe(false);
  } finally { await ctx.dispose(); }
});
