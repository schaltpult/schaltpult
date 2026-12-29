// README and Marketplace assets: the generated dark shots, VS Code demo clip
// and landing-page tour copied to website/public/marketplace/. Plain ESM so
// ensure.mjs and the Playwright generators share the one mapping and copy rule.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  MARKETPLACE_SHOTS,
  MARKETPLACE_TOUR_POSTER,
  MARKETPLACE_TOUR_VIDEO,
  MARKETPLACE_VIDEO,
  marketplaceSources,
} from "../lib/siteLayout.mjs";

export { MARKETPLACE_SHOTS, MARKETPLACE_VIDEO, MARKETPLACE_TOUR_VIDEO, MARKETPLACE_TOUR_POSTER };

/** Copy every source that exists, skipping targets with equal bytes.
 * Returns the missing sources (paths relative to root) without throwing. */
export async function syncMarketplace(root = process.cwd()) {
  const missing = [];
  for (const { from, to } of marketplaceSources(root)) {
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
