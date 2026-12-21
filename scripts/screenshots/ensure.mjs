// build:website pre-step. Screenshots and hero videos are gitignored and
// regenerated only on request (`npm run screenshots` / `npm run videos`, or
// `npm run build:website-incl-assets` for everything plus the site build): a surface is
// generated here only when its files are missing, existing ones are never
// rebuilt.
import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { syncMarketplace } from "./marketplace.mjs";

const SITE = join(process.cwd(), "website/src");

/** True when the surface's manifest and every dark/light image exist. */
function complete(surface) {
  const manifest = join(SITE, "data/screenshots", `${surface}.json`);
  if (!existsSync(manifest)) return false;
  const { shots } = JSON.parse(readFileSync(manifest, "utf8"));
  return shots.every(({ id }) => ["dark", "light"].every(scheme =>
    existsSync(join(SITE, "assets/screenshots", surface, scheme, `${id}.png`))));
}

for (const surface of ["webapp", "mobile", "vscode"]) {
  if (complete(surface)) {
    console.log(`[screenshots] ${surface}: present, kept as is (refresh manually: npm run screenshots:${surface})`);
    continue;
  }
  console.log(`[screenshots] ${surface}: missing, generating once`);
  execSync(`npm run screenshots:${surface}`, { stdio: "inherit" });
}

for (const surface of ["webapp", "mobile", "vscode"]) {
  const videos = ["dark", "light"].map(scheme => join(SITE, "assets/videos", scheme, `${surface}.webm`));
  if (videos.every(video => existsSync(video))) {
    console.log(`[videos] ${surface}: present, kept as is (refresh manually: npm run videos:${surface})`);
    continue;
  }
  console.log(`[videos] ${surface}: missing, generating once`);
  execSync(`npm run videos:${surface}`, { stdio: "inherit" });
}

const missingMarketplace = await syncMarketplace();
if (missingMarketplace.length > 0) {
  console.error(`[marketplace] missing generated assets:\n${missingMarketplace.map(file => `  ${file}`).join("\n")}`);
  process.exitCode = 1;
}
