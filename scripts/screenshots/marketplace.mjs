// README and Marketplace assets: the generated dark shots, VS Code demo clip
// and landing-page tour copied to website/public/marketplace/. Plain ESM so
// ensure.mjs and the Playwright generators share the one mapping and copy rule.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export const MARKETPLACE_SHOTS = [
  { surface: "vscode", id: "01-chat", name: "vscode-chat.png" },
  { surface: "vscode", id: "03-diff", name: "vscode-diff.png" },
  { surface: "vscode", id: "06-editor-tab", name: "vscode-editor-tab.png" },
  { surface: "webapp", id: "04-chat", name: "webapp-chat.png" },
];
export const MARKETPLACE_VIDEO = "vscode-demo.webm";
export const MARKETPLACE_TOUR_VIDEO = "tour-demo.webm";
export const MARKETPLACE_TOUR_POSTER = "tour-poster.png";

const SOURCES = [
  ...MARKETPLACE_SHOTS.map(({ surface, id, name }) => ({
    from: join("website", "src", "assets", "screenshots", surface, "dark", `${id}.png`),
    to: join("website", "public", "marketplace", name),
  })),
  {
    from: join("website", "src", "assets", "videos", "dark", "vscode.webm"),
    to: join("website", "public", "marketplace", MARKETPLACE_VIDEO),
  },
  {
    from: join("website", "src", "assets", "videos", "dark", "tour.webm"),
    to: join("website", "public", "marketplace", MARKETPLACE_TOUR_VIDEO),
  },
  {
    from: join("website", "src", "assets", "videos", "dark", "tour.png"),
    to: join("website", "public", "marketplace", MARKETPLACE_TOUR_POSTER),
  },
];

/** Copy every source that exists, skipping targets with equal bytes.
 * Returns the missing sources (paths relative to root) without throwing. */
export async function syncMarketplace(root = process.cwd()) {
  const missing = [];
  for (const { from, to } of SOURCES) {
    let bytes;
    try {
      bytes = await readFile(join(root, from));
    } catch (error) {
      if (error?.code === "ENOENT") {
        missing.push(from);
        continue;
      }
      throw error;
    }
    const target = join(root, to);
    const existing = await readFile(target).catch(() => null);
    if (existing !== null && existing.equals(bytes)) continue;
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  return missing;
}
