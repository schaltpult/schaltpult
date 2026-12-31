// Site asset dispatcher: `node scripts/site.mjs <kind> [surface...]`.
// Kinds: screenshots, videos, tutorials, or all (screenshots + videos +
// tutorials with the builds deduplicated across all three).
// Surfaces default to every surface of the kind.
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execTool } from "./lib/exec.mjs";
import { SURFACES, VIDEO_SURFACES } from "./lib/siteLayout.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PLAYWRIGHT_CLI = join(ROOT, "node_modules", "playwright", "cli.js");

const KINDS = {
  screenshots: {
    config: "config/playwright.screenshots.config.ts",
    file: (surface) => `${surface}.shot.ts`,
    builds: { webapp: ["webapp"], mobile: ["webapp"], vscode: ["vscode"], tui: ["standalone"] },
    defaultSurfaces: SURFACES,
    generateTutorials: false,
  },
  videos: {
    config: "config/playwright.videos.config.ts",
    file: (surface) => `${surface}.video.ts`,
    builds: {
      tour: ["standalone"],
      webapp: ["webapp"],
      mobile: ["webapp"],
      vscode: ["vscode"],
      tui: ["standalone"],
    },
    defaultSurfaces: VIDEO_SURFACES,
    generateTutorials: false,
  },
  tutorials: {
    config: "config/playwright.tutorials.config.ts",
    file: (surface) => `${surface}.tutorial.ts`,
    builds: { webapp: ["webapp"], vscode: ["vscode"], tui: ["standalone"] },
    defaultSurfaces: ["webapp", "vscode", "tui"],
    generateTutorials: true,
  },
};

/** The npm scripts `build:<name>`. */
const BUILD_ORDER = ["vscode", "webapp", "standalone"];

/**
 * @param {string} kind
 * @param {string[]} surfaces
 */
export function sitePlan(kind, surfaces) {
  const kinds = kind === "all" ? ["screenshots", "videos", "tutorials"] : [kind];
  for (const name of kinds) {
    if (!(name in KINDS)) throw new Error(`unknown site kind: ${kind}`);
  }
  const steps = [];
  const buildSet = new Set();
  if (kind === "all") {
    for (const name of kinds) {
      const definition = KINDS[name];
      for (const surface of definition.defaultSurfaces) {
        for (const build of definition.builds[surface] ?? []) buildSet.add(build);
      }
      steps.push({
        kind: name,
        config: definition.config,
        files: definition.defaultSurfaces.map(definition.file),
        tutorials: definition.defaultSurfaces,
        generatesTutorials: definition.generateTutorials,
      });
    }
  } else {
    const definition = KINDS[kind];
    const requested = surfaces.length > 0 ? surfaces : [...definition.defaultSurfaces];
    for (const surface of requested) {
      if (!(surface in definition.builds)) {
        throw new Error(`unknown ${kind} surface: ${surface} (expected ${definition.defaultSurfaces.join(", ")})`);
      }
      for (const build of definition.builds[surface]) buildSet.add(build);
    }
    steps.push({
      kind,
      config: definition.config,
      files: requested.map(definition.file),
      tutorials: definition.generateTutorials ? requested : [],
      generatesTutorials: definition.generateTutorials,
    });
  }
  // It holds the web app too.
  if (buildSet.has("standalone")) buildSet.delete("webapp");
  return {
    builds: BUILD_ORDER.filter((name) => buildSet.has(name)),
    steps,
  };
}

/** @param {{ builds: string[], steps: any[] }} plan */
export function runSitePlan(plan) {
  for (const build of plan.builds) {
    execTool("npm", ["run", `build:${build}`], { cwd: ROOT, root: ROOT, stdio: "inherit" });
  }
  for (const step of plan.steps) {
    execFileSync(process.execPath, [PLAYWRIGHT_CLI, "test", "--config", step.config, ...step.files], {
      cwd: ROOT,
      stdio: "inherit",
    });
    if (step.generatesTutorials) {
      execFileSync(process.execPath, [join(ROOT, "scripts/tutorials/generate.mjs"), ...step.tutorials], {
        cwd: ROOT,
        stdio: "inherit",
      });
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [kind, ...surfaces] = process.argv.slice(2);
  if (kind === undefined || kind === "--help" || kind === "-h") {
    console.error("usage: node scripts/site.mjs screenshots|videos|tutorials|all [surface...]");
    process.exit(kind === undefined ? 2 : 0);
  }
  try {
    runSitePlan(sitePlan(kind, surfaces));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
