// Soak renderer budgets (10-02 Task 3, D-04/D-05): measured in real Chromium
// against the BUILT production bundles, for BOTH bridges (Chat webview +
// independent overview renderer) in BOTH theme modes (ordinary + forced
// high-contrast emulation). Budgets are frozen from 10-CONTEXT D-05 — a miss
// is a FAIL, never a renegotiation.
//
// Budget families:
//   switch paint  — snapshot reconciliation → first painted update, p95 ≤ 100 ms
//                    at 500 items (p50 also recorded)
//   burst work    — DOM nodes touched per streaming burst at 500 items ≤ 2× the
//                    same burst at 50 items
//   re-serialize  — full-timeline re-serialization per token: 0 removed nodes
//                    per burst (append-only)
//   heap          — no monotonic heap growth across soak cycles after warmup

import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { existsSync, rmSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { openRenderer, type Renderer } from "./support/rendererHarness.js";
import {
  SOAK_IMAGE_GIF_BASE64,
  SOAK_IMAGE_PNG_BASE64,
  soakHeavyImageBase64,
} from "../mocks/soakFixtures.js";
import {
  openOverviewRenderer,
  makeCard,
  makeSnapshot,
  type OverviewRenderer,
} from "./support/overviewHarness.js";

const ROOT = resolve(__dirname, "../..");
const CHAT_JS = resolve(ROOT, "dist/webview.js");
const OVERVIEW_JS = resolve(ROOT, "dist/src/webview/agentOverview.js");

const PAINT_RUNS = 20;
const HEAP_WARMUP = 3;
const HEAP_CYCLES = 8;
const BURSTS_PER_CYCLE = 10;

// IMG-10: 500 items with ~200 small and 30 near-cap images; both theme modes.
// Originally frozen at 150 ms on 2026-10-28; post-optimization p95 was
// 84.8–131.0 ms ordinary and 85.9–86.5 ms forced-high-contrast across four runs.
// Owner decision 2026-11-01: raise only this ceiling to 500 ms; optimize later.
const IMAGE_SWITCH_P95_MS = 500;

function pct(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;
}

/** In-page measurement instrumentation (no production change). */
async function installSoakProbe(page: import("@playwright/test").Page, selector: string): Promise<void> {
  await page.evaluate((sel) => {
    const painted = (): Promise<number> =>
      new Promise((res) =>
        requestAnimationFrame(() => requestAnimationFrame(() => res(performance.now()))),
      );
    (window as unknown as Record<string, unknown>).__soak = {
      async measurePaint(msg: unknown): Promise<number> {
        const t0 = performance.now();
        window.postMessage(msg, "*");
        const t1 = await painted();
        return t1 - t0;
      },
      async observeBurst(msg: unknown): Promise<{ added: number; removed: number }> {
        const root = document.querySelector(sel);
        if (root === null) throw new Error(`soak probe: ${sel} not found`);
        let added = 0;
        let removed = 0;
        const mo = new MutationObserver((records) => {
          for (const m of records) {
            added += m.addedNodes.length;
            removed += m.removedNodes.length;
          }
        });
        mo.observe(root, { childList: true, subtree: true });
        window.postMessage(msg, "*");
        await painted();
        mo.disconnect();
        return { added, removed };
      },
      heap(): number | null {
        const m = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
        return m ? m.usedJSHeapSize : null;
      },
    };
  }, selector);
}

type Probe = {
  measurePaint(msg: Record<string, unknown>): Promise<number>;
  observeBurst(msg: Record<string, unknown>): Promise<{ added: number; removed: number }>;
  heap(): Promise<number | null>;
};

/** Node-side handle over the in-page probe (methods cross via evaluate). */
function probe(page: import("@playwright/test").Page): Probe {
  return {
    measurePaint: (msg) =>
      page.evaluate((m) => (window as unknown as { __soak: Probe }).__soak.measurePaint(m), msg),
    observeBurst: (msg) =>
      page.evaluate((m) => (window as unknown as { __soak: Probe }).__soak.observeBurst(m), msg),
    heap: () => page.evaluate(() => (window as unknown as { __soak: Probe }).__soak.heap()),
  };
}

// --- Chat bridge fixtures -------------------------------------------------

const userItem = (i: number) => ({ type: "user" as const, id: `u${i}`, text: `soak item ${i}` });
const chatSnapshot = (rev: number, n: number) => ({
  t: "snapshot", chatId: "c1", rev, items: Array.from({ length: n }, (_, i) => userItem(i)),
});
const chatBurst = (rev: number, i: number) => ({
  t: "op", chatId: "c1", rev,
  op: { kind: "append" as const, item: { type: "user" as const, id: `burst-${i}`, text: `burst ${i}` } },
});

/** 16-02 (IMG-10): install the image-heavy snapshot builder IN-PAGE
 * (Pitfall 3) — the ~84 MB of near-cap payload is constructed inside the page
 * BEFORE any timed postMessage; each timed run only bumps the revision, so
 * payload construction sits outside measurePaint's t0. */
async function installImageChatBuilder(page: import("@playwright/test").Page): Promise<void> {
  const heavyB64 = soakHeavyImageBase64(1602);
  await page.evaluate(
    ({ pngB64, gifB64, heavyB64 }) => {
      const smallItem = (i: number) =>
        i % 2 === 0
          ? {
              type: "image", id: `img-s${i}`, src: "data:image/png;base64," + pngB64,
              width: 1, height: 1, size: 70, hash: `soak-img-s${i}`,
              alt: `soak png ${i}`, title: "soak png", animated: false, playLabel: "Play animation",
            }
          : {
              type: "image", id: `img-s${i}`, src: "data:image/gif;base64," + gifB64,
              width: 8, height: 8, size: 173, hash: `soak-img-s${i}`,
              alt: `soak gif ${i}`, title: "soak gif", animated: true, playLabel: "Play animation",
            };
      const heavyItem = (i: number) => ({
        type: "image", id: `img-h${i}`, src: "data:image/png;base64," + heavyB64,
        width: 1, height: 1, size: 2_097_000, hash: `soak-img-h${i}`,
        alt: `soak near-cap ${i}`, title: "soak near-cap", animated: false, playLabel: "Play animation",
      });
      (window as unknown as Record<string, unknown>).__imgSnap = (rev: number) => {
        const items: unknown[] = [];
        let small = 0;
        let heavy = 0;
        for (let i = 0; i < 500; i++) {
          const slot = i % 10;
          if (slot >= 3 && slot <= 6 && small < 200) {
            items.push(smallItem(small++));
          } else if (slot === 7 && heavy < 30) {
            items.push(heavyItem(heavy++));
          } else {
            items.push({ type: "user", id: `u${i}`, text: `soak item ${i}` });
          }
        }
        return { t: "snapshot", chatId: "c1", rev, items };
      };
    },
    { pngB64: SOAK_IMAGE_PNG_BASE64, gifB64: SOAK_IMAGE_GIF_BASE64, heavyB64 },
  );
}

// --- Overview bridge fixtures ----------------------------------------------

const overviewCards = (n: number) => Array.from({ length: n }, (_, i) => makeCard(`c${i}`));
const overviewSnapshot = (rev: number, n: number, flipUnread = -1) => ({
  t: "overview",
  snapshot: makeSnapshot(rev, overviewCards(n).map((c, i) => (i === flipUnread ? { ...c, unread: true } : c))),
});

// --- Shared budget measurements --------------------------------------------

async function measureSwitchPaint(
  p: Probe,
  msg: (rev: number) => Record<string, unknown>,
  label: string,
  nextRev: () => number,
): Promise<{ p50: number; p95: number }> {
  await p.measurePaint(msg(nextRev()));
  const samples: number[] = [];
  for (let i = 0; i < PAINT_RUNS; i++) samples.push(await p.measurePaint(msg(nextRev())));
  const p50 = pct(samples, 50);
  const p95 = pct(samples, 95);
  console.log(`[budget] ${label} switch paint: p50=${p50.toFixed(1)}ms p95=${p95.toFixed(1)}ms`);
  expect(p95, `${label}: switch paint p95 ≤ 100 ms at 500 items`).toBeLessThanOrEqual(100);
  return { p50, p95 };
}

async function measureBurstRatio(
  p: Probe,
  prime: (n: number, rev: number) => Record<string, unknown>,
  burst: (n: number, rev: number) => Record<string, unknown>,
  label: string,
  nextRev: () => number,
): Promise<{ small: number; large: number }> {
  await p.measurePaint(prime(50, nextRev()));
  const smallBurst = await p.observeBurst(burst(50, nextRev()));
  await p.measurePaint(prime(500, nextRev()));
  const largeBurst = await p.observeBurst(burst(500, nextRev()));
  const touched = (b: { added: number; removed: number }) => b.added + b.removed;
  console.log(`[budget] ${label} burst nodes: 50→${touched(smallBurst)} 500→${touched(largeBurst)}`);
  expect(largeBurst.removed, `${label}: no full-timeline re-serialization per token (removed nodes)`).toBe(0);
  expect(
    touched(largeBurst),
    `${label}: per-burst work at 500 items ≤ 2× the same burst at 50 items`,
  ).toBeLessThanOrEqual(2 * Math.max(touched(smallBurst), 1));
  return { small: touched(smallBurst), large: touched(largeBurst) };
}

async function measureHeap(
  p: Probe,
  cycle: () => Array<Record<string, unknown>>,
  label: string,
): Promise<number[]> {
  const heaps: number[] = [];
  for (let c = 0; c < HEAP_WARMUP + HEAP_CYCLES; c++) {
    for (const msg of cycle(c)) await p.measurePaint(msg);
    const h = await p.heap();
    if (h === null) throw new Error("performance.memory unavailable (Chromium only)");
    if (c >= HEAP_WARMUP) heaps.push(h);
  }
  const growth = heaps[heaps.length - 1]! - heaps[0]!;
  console.log(`[budget] ${label} heap per cycle (bytes): ${heaps.join(", ")} growth=${growth}`);
  // Frozen budget: bounded per-cycle delta after warmup — no monotonic growth.
  // 16-review WR-02: assert the delta bound on EVERY cycle (with the frozen
  // 1 MB slack), not a count of increases — a slow leak on all-but-one cycle
  // must still FAIL. Tightens the assertion only; the budget is unchanged.
  const bounded = heaps.slice(1).every((h, i) => h <= heaps[i]! + 1024 * 1024);
  expect(bounded, `${label}: per-cycle heap delta ≤ 1 MB after warmup (no monotonic growth)`).toBe(true);
  expect(growth, `${label}: bounded heap growth (< 20 MB) across cycles`).toBeLessThan(20 * 1024 * 1024);
  return heaps;
}

// --- Specs ------------------------------------------------------------------

/** Monotonic revision source per page — renderers may drop stale revisions. */
function makeRevAllocator(): () => number {
  let rev = 0;
  return () => ++rev;
}

const MODES = ["ordinary", "forced-high-contrast"] as const;

/** Pitfall 3 (T-10-06): measurements must run against FRESH bundles. mtime
 * alone is defeatable (checkouts rewrite mtimes without content changes), so
 * the suite builds from the current source itself and asserts the bundles it
 * just produced. */
test.beforeAll(() => {
  // Remove first: webpack's cache skips writing content-identical assets, so
  // a surviving bundle proves THIS build produced it.
  for (const bundle of [CHAT_JS, OVERVIEW_JS]) rmSync(bundle, { force: true });
  const started = Date.now() - 2000;
  execFileSync("npm", ["run", "build:vscode"], {
    cwd: ROOT,
    stdio: "ignore",
    shell: process.platform === "win32",
  });
  for (const bundle of [CHAT_JS, OVERVIEW_JS]) {
    expect(existsSync(bundle), `missing build output: ${bundle}`).toBe(true);
    expect(
      statSync(bundle).mtimeMs,
      `stale bundle ${bundle}: not produced by this suite's fresh build`,
    ).toBeGreaterThanOrEqual(started);
  }
});

for (const mode of MODES) {
  test.describe(`mode: ${mode}`, () => {
    test(`chat bridge: switch paint p95 and burst budgets at 500 items`, async ({ browser }) => {
      const ctx = await browser.newContext();
      const r: Renderer = await openRenderer(ctx);
      try {
        if (mode === "forced-high-contrast") await r.page.emulateMedia({ forcedColors: "active" });
        await r.showChat({ chatId: "c1" });
        await installSoakProbe(r.page, "[data-role='timeline']");
        const p = probe(r.page);
        const nextRev = makeRevAllocator();
        await measureSwitchPaint(p, (rev) => chatSnapshot(rev, 500), `chat/${mode}`, nextRev);
        await measureBurstRatio(
          p,
          (n, rev) => chatSnapshot(rev, n),
          (_n, rev) => chatBurst(rev, 0),
          `chat/${mode}`,
          nextRev,
        );
        expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
      } finally {
        await ctx.close();
      }
    });

    test(`chat bridge: heap across soak cycles`, async ({ browser }) => {
      const ctx = await browser.newContext();
      const r: Renderer = await openRenderer(ctx);
      try {
        if (mode === "forced-high-contrast") await r.page.emulateMedia({ forcedColors: "active" });
        await r.showChat({ chatId: "c1" });
        await installSoakProbe(r.page, "[data-role='timeline']");
        const p = probe(r.page);
        const nextRev = makeRevAllocator();
        await p.measurePaint(chatSnapshot(nextRev(), 500));
        await measureHeap(
          p,
          () => [
            chatSnapshot(nextRev(), 500),
            ...Array.from({ length: BURSTS_PER_CYCLE }, (_, i) => chatBurst(nextRev(), i)),
          ],
          `chat/${mode}`,
        );
        expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
      } finally {
        await ctx.close();
      }
    });

    test(`chat bridge: image-heavy switch paint p95 (IMG-10 row)`, async ({ browser }) => {
      const ctx = await browser.newContext();
      const r: Renderer = await openRenderer(ctx);
      try {
        if (mode === "forced-high-contrast") await r.page.emulateMedia({ forcedColors: "active" });
        await r.showChat({ chatId: "c1" });
        await installSoakProbe(r.page, "[data-role='timeline']");
        await installImageChatBuilder(r.page);
        // Pitfall 3: the heavy payload is built in-page; only the revision
        // crosses the wire per timed run.
        const run = (rev: number) =>
          r.page.evaluate(
            (rv) => {
              const w = window as unknown as {
                __soak: Probe;
                __imgSnap: (rev: number) => Record<string, unknown>;
              };
              return w.__soak.measurePaint(w.__imgSnap(rv));
            },
            rev,
          );
        const nextRev = makeRevAllocator();
        await run(nextRev()); // warm-up delivery
        const samples: number[] = [];
        for (let i = 0; i < PAINT_RUNS; i++) samples.push(await run(nextRev()));
        const p50 = pct(samples, 50);
        const p95 = pct(samples, 95);
        console.log(`[budget] chat-imageheavy/${mode} switch paint: p50=${p50.toFixed(1)}ms p95=${p95.toFixed(1)}ms`);
        expect(
          p95,
          `chat-imageheavy/${mode}: switch paint p95 ≤ ${IMAGE_SWITCH_P95_MS} ms at 500 items (owner revision 2026-11-01)`,
        ).toBeLessThanOrEqual(IMAGE_SWITCH_P95_MS);
        expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
      } finally {
        await ctx.close();
      }
    });

    test(`overview bridge: switch paint p95 and burst budgets at 500 cards`, async ({ browser }) => {
      const ctx = await browser.newContext();
      const r: OverviewRenderer = await openOverviewRenderer(ctx);
      try {
        if (mode === "forced-high-contrast") await r.page.emulateMedia({ forcedColors: "active" });
        await installSoakProbe(r.page, "[data-role='overview-list']");
        const p = probe(r.page);
        const nextRev = makeRevAllocator();
        await measureSwitchPaint(p, (rev) => overviewSnapshot(rev, 500), `overview/${mode}`, nextRev);
        await measureBurstRatio(
          p,
          (n, rev) => overviewSnapshot(rev, n),
          (n, rev) => overviewSnapshot(rev, n, 0),
          `overview/${mode}`,
          nextRev,
        );
        expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
      } finally {
        await ctx.close();
      }
    });

    test(`overview bridge: heap across soak cycles`, async ({ browser }) => {
      const ctx = await browser.newContext();
      const r: OverviewRenderer = await openOverviewRenderer(ctx);
      try {
        if (mode === "forced-high-contrast") await r.page.emulateMedia({ forcedColors: "active" });
        await installSoakProbe(r.page, "[data-role='overview-list']");
        const p = probe(r.page);
        const nextRev = makeRevAllocator();
        await p.measurePaint(overviewSnapshot(nextRev(), 500));
        await measureHeap(
          p,
          () => [
            overviewSnapshot(nextRev(), 500),
            ...Array.from({ length: BURSTS_PER_CYCLE }, (_, i) => overviewSnapshot(nextRev(), 500, i % 500)),
          ],
          `overview/${mode}`,
        );
        expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
      } finally {
        await ctx.close();
      }
    });
  });
}
