// build:website pre-step. Screenshots, hero videos and tutorial shots are
// gitignored and regenerated only on request (`npm run screenshots` /
// `npm run videos` / `npm run tutorials`, or `npm run build:website-incl-assets`
// for everything plus the site build): a surface is generated here only when
// its files are missing, existing ones are never rebuilt.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { syncMarketplace } from "./marketplace.mjs";
import { TUTORIALS } from "../tutorials/content.mjs";
import { shotPresent } from "../lib/siteMedia.mjs";
import {
  SURFACES,
  VIDEO_SURFACES,
  manifestPath,
  shotPath,
  videoPath,
  videoPosterPath,
} from "../lib/siteLayout.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SITE_SCRIPT = join(ROOT, "scripts/site.mjs");

function generate(kind, surface) {
  execFileSync(process.execPath, [SITE_SCRIPT, kind, surface], { cwd: ROOT, stdio: "inherit" });
}

/** True when the surface's manifest exists and every shot has at least one
 * scheme on disk (the site shows that file for the other theme too). */
function complete(surface) {
  const manifest = manifestPath(ROOT, surface);
  if (!existsSync(manifest)) return false;
  const { shots } = JSON.parse(readFileSync(manifest, "utf8"));
  return shots.every(({ id }) => shotPresent(scheme =>
    existsSync(shotPath(ROOT, surface, scheme, id))));
}

for (const surface of SURFACES) {
  if (complete(surface)) {
    console.log(`[screenshots] ${surface}: present, kept as is (refresh manually: npm run screenshots:${surface})`);
    continue;
  }
  console.log(`[screenshots] ${surface}: missing, generating once`);
  generate("screenshots", surface);
}

for (const surface of VIDEO_SURFACES) {
  // The tour clip is copied to the marketplace, which also needs its poster.
  const videos = ["dark", "light"].flatMap(scheme => surface === "tour"
    ? [videoPath(ROOT, surface, scheme), videoPosterPath(ROOT, surface, scheme)]
    : [videoPath(ROOT, surface, scheme)]);
  if (videos.every(video => existsSync(video))) {
    console.log(`[videos] ${surface}: present, kept as is (refresh manually: npm run videos:${surface})`);
    continue;
  }
  console.log(`[videos] ${surface}: missing, generating once`);
  generate("videos", surface);
}

/** True when every tutorial step has at least one scheme on disk. */
function tutorialsComplete(surface) {
  return TUTORIALS[surface].steps.every(({ id }) =>
    shotPresent(scheme =>
      existsSync(shotPath(ROOT, surface, scheme, id, "tutorials"))));
}

for (const surface of Object.keys(TUTORIALS)) {
  if (tutorialsComplete(surface)) {
    console.log(`[tutorials] ${surface}: present, kept as is (refresh manually: npm run tutorials:${surface})`);
    continue;
  }
  console.log(`[tutorials] ${surface}: missing, generating once`);
  generate("tutorials", surface);
}

const missingMarketplace = await syncMarketplace(ROOT);
if (missingMarketplace.length > 0) {
  console.error(`[marketplace] missing generated assets:\n${missingMarketplace.map(file => `  ${file}`).join("\n")}`);
  process.exitCode = 1;
}
