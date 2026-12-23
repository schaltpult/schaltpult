// build:website pre-step. Screenshots, hero videos and tutorial shots are
// gitignored and regenerated only on request (`npm run screenshots` /
// `npm run videos` / `npm run tutorials`, or `npm run build:website-incl-assets`
// for everything plus the site build): a surface is generated here only when
// its files are missing, existing ones are never rebuilt.
import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { syncMarketplace } from "./marketplace.mjs";
import { TUTORIALS } from "../tutorials/content.mjs";

const SITE = join(process.cwd(), "website/src");

/** True when the surface's manifest and every dark/light image exist. */
function complete(surface) {
  const manifest = join(SITE, "data/screenshots", `${surface}.json`);
  if (!existsSync(manifest)) return false;
  const { shots } = JSON.parse(readFileSync(manifest, "utf8"));
  return shots.every(({ id }) => ["dark", "light"].every(scheme =>
    existsSync(join(SITE, "assets/screenshots", surface, scheme, `${id}.png`))));
}

for (const surface of ["webapp", "mobile", "vscode", "tui"]) {
  if (complete(surface)) {
    console.log(`[screenshots] ${surface}: present, kept as is (refresh manually: npm run screenshots:${surface})`);
    continue;
  }
  console.log(`[screenshots] ${surface}: missing, generating once`);
  execSync(`npm run screenshots:${surface}`, { stdio: "inherit" });
}

for (const surface of ["tour", "webapp", "mobile", "vscode", "tui"]) {
  // The tour also has the picture that the player shows before a clip loads.
  const files = surface === "tour" ? ["tour.webm", "tour.png"] : [`${surface}.webm`];
  const videos = ["dark", "light"].flatMap(scheme => files.map(file => join(SITE, "assets/videos", scheme, file)));
  if (videos.every(video => existsSync(video))) {
    console.log(`[videos] ${surface}: present, kept as is (refresh manually: npm run videos:${surface})`);
    continue;
  }
  console.log(`[videos] ${surface}: missing, generating once`);
  execSync(`npm run videos:${surface}`, { stdio: "inherit" });
}

/** True when every tutorial step has its dark and light screenshot. */
function tutorialsComplete(surface) {
  return TUTORIALS[surface].steps.every(({ id }) =>
    ["dark", "light"].every(scheme =>
      existsSync(join(SITE, "assets/tutorials", surface, scheme, `${id}.png`))));
}

for (const surface of Object.keys(TUTORIALS)) {
  if (tutorialsComplete(surface)) {
    console.log(`[tutorials] ${surface}: present, kept as is (refresh manually: npm run tutorials:${surface})`);
    continue;
  }
  console.log(`[tutorials] ${surface}: missing, generating once`);
  execSync(`npm run tutorials:${surface}`, { stdio: "inherit" });
}

const missingMarketplace = await syncMarketplace();
if (missingMarketplace.length > 0) {
  console.error(`[marketplace] missing generated assets:\n${missingMarketplace.map(file => `  ${file}`).join("\n")}`);
  process.exitCode = 1;
}
