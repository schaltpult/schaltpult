// Marketplace README assets: the generated dark VS Code shots and demo clip
// copied to website/public/marketplace/. Plain ESM so ensure.mjs and the
// Playwright generators share the one mapping and copy rule.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export const MARKETPLACE_SHOTS = {
  "01-chat": "vscode-chat.png",
  "03-diff": "vscode-diff.png",
  "06-editor-tab": "vscode-editor-tab.png",
};
export const MARKETPLACE_VIDEO = "vscode-demo.webm";

const SOURCES = [
  ...Object.entries(MARKETPLACE_SHOTS).map(([id, name]) => ({
    from: join("website", "src", "assets", "screenshots", "vscode", "dark", `${id}.png`),
    to: join("website", "public", "marketplace", name),
  })),
  {
    from: join("website", "src", "assets", "videos", "dark", "vscode.webm"),
    to: join("website", "public", "marketplace", MARKETPLACE_VIDEO),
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
