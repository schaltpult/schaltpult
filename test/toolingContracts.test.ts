// Tooling contract checks: shared asset layout, font coordinates, playwright
// suite metadata, package version/artifact helpers, site dispatcher plans and
// the installer's packaging input list.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const ROOT = join(__dirname, "..", "..");
const requireFromTest = createRequire(__filename);

interface SiteLayoutApi {
  SURFACES: readonly string[];
  VIDEO_SURFACES: readonly string[];
  siteRoot(root?: string): string;
  shotPath(root: string, surface: string, scheme: string, id: string, collection?: string): string;
  videoPath(root: string, surface: string, scheme: string): string;
  videoPosterPath(root: string, surface: string, scheme: string): string;
  manifestPath(root: string, surface: string): string;
  tutorialsDocsDir(root?: string): string;
  MARKETPLACE_SHOTS: readonly { surface: string; id: string; name: string }[];
  MARKETPLACE_VIDEO: string;
  MARKETPLACE_TOUR_VIDEO: string;
  MARKETPLACE_TOUR_POSTER: string;
  marketplaceSources(root?: string): { from: string; to: string }[];
}

interface FontsApi {
  FONTS: Record<string, { package: string; file: string; asset: string }>;
  WEBAPP_FONTS: readonly { request: string; asset: string }[];
  fontFile(root: string, name: string): string;
}

interface PackageVersionApi {
  nextBuildVersion(manifest: string, last: string): string;
  readBuildVersion(root?: string): string;
  vsixArtifactPath(root: string, version: string): string;
  webappTarballName(version: string): string;
  webappTarballPath(root: string, version: string): string;
  tuiTarballName(version: string): string;
  tuiTarballPath(root: string, version: string): string;
  vscePackageArgs(options: { version?: string; out: string }): string[];
  PACKAGING_INPUTS: readonly string[];
}

interface PlaywrightSuitesApi {
  PLAYWRIGHT_SUITES: readonly { config: string; dir: string; suite: string }[];
  suiteEntry(suite: string): { config: string; dir: string; suite: string };
}

interface SiteApi {
  sitePlan(kind: string, surfaces: string[]): {
    builds: string[];
    steps: { kind: string; config: string; files: string[]; tutorials: string[]; generatesTutorials: boolean }[];
  };
}

interface ExecApi {
  toolInvocation(name: string, args?: readonly string[], options?: Record<string, unknown>): {
    command: string;
    args: string[];
    shell?: boolean;
  };
  execTool(name: string, args: readonly string[], options?: Record<string, unknown>): string | Buffer;
}

const siteLayout = requireFromTest("../../scripts/lib/siteLayout.mjs") as SiteLayoutApi;
const fonts = requireFromTest("../../scripts/lib/fonts.mjs") as FontsApi;
const versions = requireFromTest("../../scripts/package-version.mjs") as PackageVersionApi;
const suites = requireFromTest("../../config/playwrightSuites.mjs") as PlaywrightSuitesApi;
const site = requireFromTest("../../scripts/site.mjs") as SiteApi;
const execLib = requireFromTest("../../scripts/lib/exec.mjs") as ExecApi;

describe("tooling contracts", () => {
  it("site layout keeps assets under one root and one scheme layout", () => {
    const root = "/tmp/example-root";
    assert.equal(siteLayout.siteRoot(root), join(root, "website", "src"));
    assert.equal(
      siteLayout.shotPath(root, "webapp", "dark", "01-start"),
      join(root, "website", "src", "assets", "screenshots", "webapp", "dark", "01-start.png"),
    );
    assert.equal(
      siteLayout.shotPath(root, "tui", "light", "02-new-chat", "tutorials"),
      join(root, "website", "src", "assets", "tutorials", "tui", "light", "02-new-chat.png"),
    );
    assert.equal(
      siteLayout.videoPath(root, "vscode", "dark"),
      join(root, "website", "src", "assets", "videos", "dark", "vscode.webm"),
    );
    assert.equal(
      siteLayout.videoPosterPath(root, "tour", "light"),
      join(root, "website", "src", "assets", "videos", "light", "tour.png"),
    );
    assert.equal(
      siteLayout.manifestPath(root, "mobile"),
      join(root, "website", "src", "data", "screenshots", "mobile.json"),
    );
    assert.equal(
      siteLayout.tutorialsDocsDir(root),
      join(root, "website", "src", "content", "docs", "tutorials"),
    );
    assert.deepEqual(siteLayout.SURFACES, ["webapp", "mobile", "vscode", "tui"]);
    assert.deepEqual(siteLayout.VIDEO_SURFACES, ["tour", "webapp", "mobile", "vscode", "tui"]);
  });

  it("marketplace sources derive from the same layout", () => {
    const root = "/tmp/example-root";
    const sources = siteLayout.marketplaceSources(root);
    assert.equal(sources.length, 7);
    assert.deepEqual(sources[0], {
      from: join("website", "src", "assets", "screenshots", "vscode", "dark", "01-chat.png"),
      to: join("website", "public", "marketplace", "vscode-chat.png"),
    });
    assert.deepEqual(sources[4], {
      from: join("website", "src", "assets", "videos", "dark", "vscode.webm"),
      to: join("website", "public", "marketplace", siteLayout.MARKETPLACE_VIDEO),
    });
    assert.deepEqual(sources[6], {
      from: join("website", "src", "assets", "videos", "dark", "tour.png"),
      to: join("website", "public", "marketplace", siteLayout.MARKETPLACE_TOUR_POSTER),
    });
  });

  it("fonts resolve from the root node_modules and share emitted asset names", () => {
    const root = "/tmp/example-root";
    assert.equal(
      fonts.fontFile(root, "inter"),
      join(root, "node_modules", "@fontsource-variable/inter", "files", "inter-latin-wght-normal.woff2"),
    );
    assert.equal(
      fonts.fontFile(root, "mono"),
      join(root, "node_modules", "@fontsource-variable/jetbrains-mono", "files", "jetbrains-mono-latin-wght-normal.woff2"),
    );
    assert.deepEqual(fonts.WEBAPP_FONTS, [
      { request: "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2", asset: "fonts/inter.woff2" },
      { request: "@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2", asset: "fonts/mono.woff2" },
    ]);
    assert.ok(existsSync(fonts.fontFile(ROOT, "inter")));
    assert.ok(existsSync(fonts.fontFile(ROOT, "mono")));
  });

  it("package version helpers own every artifact path and vsce argument", () => {
    const root = "/tmp/example-root";
    assert.deepEqual(
      ["0.5.0,0.4.25", "0.5.0,0.5.1", "5.5.9,0.5.3"].map(c => {
        const [manifest, last] = c.split(",");
        return versions.nextBuildVersion(manifest!, last!);
      }),
      ["0.5.1", "0.5.2", "5.5.10"],
    );
    assert.equal(versions.vsixArtifactPath(root, "1.2.3"), join(root, "artifacts", "schaltpult-1.2.3.vsix"));
    assert.equal(versions.webappTarballPath(root, "1.2.3"), join(root, "artifacts", "schaltpult-webapp-1.2.3.tar.gz"));
    assert.equal(versions.tuiTarballPath(root, "1.2.3"), join(root, "artifacts", "schaltpult-tui-1.2.3.tar.gz"));
    assert.deepEqual(versions.vscePackageArgs({ version: "1.2.3", out: "/tmp/out.vsix" }), [
      "vsce", "package", "1.2.3", "--no-dependencies", "--no-update-package-json",
      "--readme-path", "MARKETPLACE.md", "--changelog-path", "docs/CHANGELOG.md", "--out", "/tmp/out.vsix",
    ]);
    assert.deepEqual(versions.vscePackageArgs({ out: "/tmp/out.vsix" }).slice(0, 3), ["vsce", "package", "--no-dependencies"]);
    assert.equal(versions.readBuildVersion(ROOT), versions.readBuildVersion(ROOT));
  });

  it("test archive helper and verify-vsix use the shared VSIX artifact path", () => {
    const archive = requireFromTest("./support/vsixArchive.js") as { vsixPath(): string; vsixVersion(): string };
    assert.equal(archive.vsixVersion(), versions.readBuildVersion(ROOT));
    assert.equal(archive.vsixPath(), versions.vsixArtifactPath(ROOT, archive.vsixVersion()));
    const verifySource = readFileSync(join(ROOT, "scripts", "verify-vsix.mjs"), "utf8");
    assert.ok(verifySource.includes("vsixArtifactPath(root, version)"));
    assert.ok(!verifySource.includes("`schaltpult-${version}.vsix`"));
  });

  it("Playwright suite metadata names every test-suite config", () => {
    assert.deepEqual(
      suites.PLAYWRIGHT_SUITES.map(entry => [entry.suite, entry.dir]),
      [
        ["browser", "test/browser"],
        ["webapp", "test/browser/webapp"],
        ["proof", "test/browser/proof"],
        ["harnessProof", "test/browser/harnessProof"],
      ],
    );
    for (const entry of suites.PLAYWRIGHT_SUITES) {
      assert.ok(existsSync(join(ROOT, entry.config)), `missing config ${entry.config}`);
    }
    assert.throws(() => suites.suiteEntry("nope"), /unknown Playwright suite/);
  });

  it("site dispatcher derives builds and files from one table", () => {
    assert.deepEqual(site.sitePlan("screenshots", ["webapp"]), {
      builds: ["webapp"],
      steps: [{
        kind: "screenshots",
        config: "config/playwright.screenshots.config.ts",
        files: ["webapp.shot.ts"],
        tutorials: [],
        generatesTutorials: false,
      }],
    });
    assert.deepEqual(site.sitePlan("videos", ["tour"]).builds, ["webapp", "tui"]);
    assert.deepEqual(site.sitePlan("videos", []).steps[0]!.files, [
      "tour.video.ts", "webapp.video.ts", "mobile.video.ts", "vscode.video.ts", "tui.video.ts",
    ]);
    const tutorials = site.sitePlan("tutorials", ["webapp"]);
    assert.equal(tutorials.steps[0]!.generatesTutorials, true);
    assert.deepEqual(tutorials.steps[0]!.tutorials, ["webapp"]);
    const all = site.sitePlan("all", []);
    assert.deepEqual(all.builds, ["vscode", "webapp", "tui"]);
    assert.deepEqual(all.steps.map(step => step.kind), ["screenshots", "videos", "tutorials"]);
    assert.throws(() => site.sitePlan("nope", []), /unknown site kind/);
    assert.throws(() => site.sitePlan("videos", ["tour", "nope"]), /unknown videos surface/);
  });

  it("tool invocation resolves tools without a shell on POSIX", () => {
    const posix = { platform: "linux", execPath: "/usr/bin/node", env: {}, exists: () => true, root: "/repo" };
    for (const name of ["npm", "npx", "mocha", "playwright", "tar"]) {
      const invocation = execLib.toolInvocation(name, ["--version"], posix);
      assert.deepEqual(invocation, { command: name, args: ["--version"] });
      assert.equal(invocation.shell, undefined);
    }
  });

  it("tool invocation resolves Windows shims through node JS entries or a shell fallback", () => {
    const root = "/repo";
    const execPath = join("/node", "node.exe");
    const base = { platform: "win32", execPath, env: {}, exists: () => false, root };
    const mocha = execLib.toolInvocation("mocha", ["--config", "c"], base);
    assert.deepEqual(mocha, {
      command: execPath,
      args: [join(root, "node_modules", "mocha", "bin", "mocha.js"), "--config", "c"],
    });
    assert.equal(mocha.shell, undefined);
    const playwright = execLib.toolInvocation("playwright", ["test"], base);
    assert.deepEqual(playwright, {
      command: execPath,
      args: [join(root, "node_modules", "playwright", "cli.js"), "test"],
    });
    assert.equal(playwright.shell, undefined);

    const npmEntry = join("/npm", "bin", "npm-cli.js");
    const npxEntry = join("/npm", "bin", "npx-cli.js");
    const withNpm = {
      ...base,
      env: { npm_execpath: npmEntry },
      exists: (path: string) => path === npmEntry || path === npxEntry,
    };
    assert.deepEqual(execLib.toolInvocation("npm", ["run", "test"], withNpm), {
      command: execPath,
      args: [npmEntry, "run", "test"],
    });
    assert.deepEqual(execLib.toolInvocation("npx", ["vsce"], withNpm), {
      command: execPath,
      args: [npxEntry, "vsce"],
    });

    const nodeInstallEntry = join(dirname(execPath), "node_modules", "npm", "bin", "npm-cli.js");
    const fromExecPath = { ...base, exists: (path: string) => path === nodeInstallEntry };
    assert.deepEqual(execLib.toolInvocation("npm", ["--version"], fromExecPath), {
      command: execPath,
      args: [nodeInstallEntry, "--version"],
    });

    const fallback = execLib.toolInvocation("npm", ["run", "build webapp"], base);
    assert.equal(fallback.command, "npm.cmd");
    assert.equal(fallback.shell, true);
    assert.deepEqual(fallback.args, ["run", '"build webapp"'], "fallback arguments are Windows-quoted");

    const tar = execLib.toolInvocation("tar", ["-czf", "out.tgz", "x"], base);
    assert.deepEqual(tar, { command: "tar", args: ["-czf", "out.tgz", "x"] });

    for (const invocation of [mocha, playwright, fallback, tar]) {
      assert.ok(!invocation.command.endsWith(".cmd") || invocation.shell === true, "no bare .cmd without a shell");
    }
  });

  it("execTool runs a direct executable and reports a missing one", () => {
    assert.equal(execLib.execTool("node", ["-e", "process.stdout.write('ok')"], { encoding: "utf8" }), "ok");
    assert.throws(() => execLib.execTool("schaltpult-no-such-tool", []), /was not found on PATH/);
  });

  it("install-vsix input list matches the packaging inputs", () => {
    const script = readFileSync(join(ROOT, "scripts", "install-vsix.sh"), "utf8");
    const findBlock = /find ([\s\S]*?)-newer/.exec(script)?.[1];
    assert.ok(findBlock, "install-vsix.sh must keep its find input list");
    for (const input of versions.PACKAGING_INPUTS) {
      assert.ok(
        findBlock.split(/\s+/).includes(input),
        `install-vsix.sh input list is missing ${input}`,
      );
    }
    assert.ok(script.includes("require('./package.json').publisher"), "install-vsix.sh must derive EXT_ID from package.json");
    assert.ok(script.includes("scripts/package-version.mjs"), "install-vsix.sh must use the shared version helper");
  });
});
