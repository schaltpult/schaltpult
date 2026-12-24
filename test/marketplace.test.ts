// Marketplace asset sync: one mapping + copy pass over the generated website
// assets. A missing video (screenshots are generated first) must not throw;
// equal targets are left untouched so an unchanged run keeps timestamps clean.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

interface MarketplaceApi {
  readonly MARKETPLACE_SHOTS: readonly { surface: string; id: string; name: string }[];
  readonly MARKETPLACE_VIDEO: string;
  readonly MARKETPLACE_TOUR_VIDEO: string;
  readonly MARKETPLACE_TOUR_POSTER: string;
  syncMarketplace(root?: string): Promise<string[]>;
}

// Plain ESM outside the TypeScript build; Node 24 loads it through require(esm).
const api = createRequire(__filename)("../../scripts/screenshots/marketplace.mjs") as MarketplaceApi;

const SHOTS = [
  { surface: "vscode", id: "01-chat", name: "vscode-chat.png" },
  { surface: "vscode", id: "03-diff", name: "vscode-diff.png" },
  { surface: "vscode", id: "06-editor-tab", name: "vscode-editor-tab.png" },
  { surface: "webapp", id: "04-chat", name: "webapp-chat.png" },
];
const VIDEO = "vscode-demo.webm";
const VIDEO_SOURCE = join("website", "src", "assets", "videos", "dark", "vscode.webm");
const TOUR_VIDEO = "tour-demo.webm";
const TOUR_VIDEO_SOURCE = join("website", "src", "assets", "videos", "dark", "tour.webm");
const TOUR_POSTER = "tour-poster.png";
const TOUR_POSTER_SOURCE = join("website", "src", "assets", "videos", "dark", "tour.png");

async function makeRoot(options: { video?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), "schaltpult-marketplace-"));
  const site = join(root, "website", "src");
  for (const surface of ["vscode", "webapp"]) {
    await mkdir(join(site, "assets", "screenshots", surface, "dark"), { recursive: true });
  }
  await mkdir(join(site, "assets", "videos", "dark"), { recursive: true });
  for (const { surface, id } of SHOTS) {
    await writeFile(join(site, "assets", "screenshots", surface, "dark", `${id}.png`), `shot:${id}`);
  }
  if (options.video !== false) {
    await writeFile(join(site, "assets", "videos", "dark", "vscode.webm"), "video-bytes");
    await writeFile(join(site, "assets", "videos", "dark", "tour.webm"), "tour-video-bytes");
    await writeFile(join(site, "assets", "videos", "dark", "tour.png"), "tour-poster-bytes");
  }
  return { root, site, out: join(root, "website", "public", "marketplace") };
}

const names = async (dir: string): Promise<string[]> => (await readdir(dir)).sort();

describe("marketplace asset sync", () => {
  it("holds the single mapping and copies every file when every source exists", async () => {
    const { root, out } = await makeRoot();
    try {
      assert.deepEqual(api.MARKETPLACE_SHOTS, SHOTS);
      assert.equal(api.MARKETPLACE_VIDEO, VIDEO);
      assert.equal(api.MARKETPLACE_TOUR_VIDEO, TOUR_VIDEO);
      assert.equal(api.MARKETPLACE_TOUR_POSTER, TOUR_POSTER);
      const missing = await api.syncMarketplace(root);
      assert.deepEqual(missing, []);
      assert.deepEqual(await names(out), [
        "tour-demo.webm",
        "tour-poster.png",
        "vscode-chat.png",
        "vscode-demo.webm",
        "vscode-diff.png",
        "vscode-editor-tab.png",
        "webapp-chat.png",
      ]);
      const expected: [string, string][] = [
        ["vscode-chat.png", "shot:01-chat"],
        ["vscode-diff.png", "shot:03-diff"],
        ["vscode-editor-tab.png", "shot:06-editor-tab"],
        ["webapp-chat.png", "shot:04-chat"],
        ["vscode-demo.webm", "video-bytes"],
        ["tour-demo.webm", "tour-video-bytes"],
        ["tour-poster.png", "tour-poster-bytes"],
      ];
      for (const [name, bytes] of expected) {
        assert.equal(await readFile(join(out, name), "utf8"), bytes, name);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("copies the shots and reports a missing video without throwing", async () => {
    const { root, out } = await makeRoot({ video: false });
    try {
      const missing = await api.syncMarketplace(root);
      assert.deepEqual(missing, [VIDEO_SOURCE, TOUR_VIDEO_SOURCE, TOUR_POSTER_SOURCE]);
      assert.deepEqual(await names(out), ["vscode-chat.png", "vscode-diff.png", "vscode-editor-tab.png", "webapp-chat.png"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("recopies a changed source and leaves unchanged targets alone", async () => {
    const { root, site, out } = await makeRoot();
    try {
      assert.deepEqual(await api.syncMarketplace(root), []);
      const stamp = new Date("2000-01-01T00:00:00.000Z");
      const diff = join(out, "vscode-diff.png");
      await utimes(diff, stamp, stamp);
      const unchanged = (await stat(diff)).mtimeMs;
      await writeFile(join(site, "assets", "screenshots", "vscode", "dark", "01-chat.png"), "shot:01-chat:v2");

      assert.deepEqual(await api.syncMarketplace(root), []);
      assert.equal(await readFile(join(out, "vscode-chat.png"), "utf8"), "shot:01-chat:v2");
      assert.equal((await stat(diff)).mtimeMs, unchanged, "an equal target stays untouched");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
