// Website tooling contracts: the shared media contract, the docs check gate
// and its parsers.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const ROOT = join(__dirname, "..", "..");
const requireFromTest = createRequire(__filename);

interface MediaApi {
  SHOT_SCHEMES: readonly string[];
  SURFACES: readonly { id: string; label: string; route: string; gallery: string; card: { shot: string; text: string } }[];
  SURFACE_IDS: readonly string[];
  GALLERY_NAV_ORDER: readonly string[];
  SURFACE_CARD_ORDER: readonly string[];
  CLIPS: readonly { id: string; label: string; shot: string; description: string }[];
  VIDEO_SURFACES: readonly string[];
  FEATURED_SHOT: { surface: string; id: string };
  surfaceById(id: string): { id: string } | undefined;
  surfaceForGalleryRoute(route: string): string | undefined;
  shotPresent(has: (scheme: string) => boolean): boolean;
}

interface LayoutApi {
  SURFACES: readonly string[];
  VIDEO_SURFACES: readonly string[];
  manifestPath(root: string, surface: string): string;
}

interface CheckApi {
  MENU_ONLY_COMMANDS: readonly string[];
  slugify(text: string): string;
  internalLinks(text: string): { route: string | null; anchor: string | null }[];
  readDocs(root: string): Promise<{ pages: Map<string, Set<string>>; links: unknown[] }>;
  parseReferenceTables(markdown: string): { settings: Map<string, string>; commands: Map<string, string> };
  checkDocsLinks(root: string): Promise<string[]>;
  checkReferenceTables(root: string): Promise<string[]>;
  checkMediaShots(root: string): Promise<string[]>;
  checkLinkSources(root: string): Promise<string[]>;
  checkTutorialPages(root: string): Promise<string[]>;
  checkAgentConfigSnippets(root: string): Promise<string[]>;
  checkWebsite(root?: string): Promise<string[]>;
}

interface ShotsApi {
  PAGES: readonly { path: string; slug: string; fullPage?: boolean; phone?: boolean; gallery?: boolean }[];
  GALLERY_HOOKS: Record<string, string>;
  THEME_HOOK: string;
  LANDING_HOOKS: Record<string, string>;
}

interface AgentsApi {
  AGENTS: readonly { name: string; configKey: string; command: string; args: readonly string[] }[];
}

const siteMedia = requireFromTest("../../scripts/lib/siteMedia.mjs") as MediaApi;
const siteLayout = requireFromTest("../../scripts/lib/siteLayout.mjs") as LayoutApi;
const check = requireFromTest("../../scripts/website/check.mjs") as CheckApi;

async function withTempRoot(body: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "website-check-"));
  try {
    await body(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function write(root: string, path: string, content: string): Promise<void> {
  const file = join(root, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
}

async function readSiteSource(dir: string, extensions: readonly string[]): Promise<string> {
  let text = "";
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) text += await readSiteSource(path, extensions);
    else if (extensions.includes(entry.name.slice(entry.name.lastIndexOf(".")))) text += await readFile(path, "utf8");
  }
  return text;
}

describe("website media contract", () => {
  it("keeps surfaces, clips and layout lists in one place", () => {
    assert.deepEqual(siteMedia.SURFACE_IDS, siteLayout.SURFACES);
    assert.deepEqual(siteMedia.VIDEO_SURFACES, siteLayout.VIDEO_SURFACES);
    assert.deepEqual(siteMedia.SHOT_SCHEMES, ["dark", "light"]);
    const ids = siteMedia.SURFACES.map(entry => entry.id);
    for (const order of [siteMedia.GALLERY_NAV_ORDER, siteMedia.SURFACE_CARD_ORDER]) {
      assert.deepEqual([...order].sort(), [...ids].sort());
    }
    for (const surface of siteMedia.SURFACES) {
      assert.equal(siteMedia.surfaceById(surface.id)?.id, surface.id);
      assert.equal(siteMedia.surfaceForGalleryRoute(surface.gallery), surface.id);
      assert.equal(surface.route, `/${surface.gallery}/`);
    }
    assert.equal(siteMedia.surfaceForGalleryRoute("not/a/gallery"), undefined);
    assert.equal(siteMedia.surfaceById("nope"), undefined);
    assert.equal(siteMedia.CLIPS.length, 5);
    assert.ok(siteMedia.CLIPS.every(clip => clip.shot.includes("/")));
  });

  it("uses one missing-asset rule: a shot exists with either scheme", () => {
    assert.equal(siteMedia.shotPresent(scheme => scheme === "dark"), true);
    assert.equal(siteMedia.shotPresent(scheme => scheme === "light"), true);
    assert.equal(siteMedia.shotPresent(() => false), false);
  });
});

describe("website check gate", () => {
  it("passes on the repository state", async () => {
    assert.deepEqual(await check.checkWebsite(ROOT), []);
  });

  it("parses headings, code spans and internal links", () => {
    assert.equal(check.slugify('Agent fails to spawn ("spawn ENOENT")'), "agent-fails-to-spawn-spawn-enoent");
    assert.equal(check.slugify("Do I need VS Code? Is there a phone or desktop app?"), "do-i-need-vs-code-is-there-a-phone-or-desktop-app");
    assert.deepEqual(
      check.internalLinks("[guide](/guide/#keys) `[x](/not-a-link/)`\n```\n[y](/fenced/)\n```\n<a href='/faq/'>FAQ</a> [self](#here) [web](https://example.com)"),
      [
        { route: "/guide/", anchor: "keys" },
        { route: null, anchor: "here" },
        { route: "/faq/", anchor: null },
      ],
    );
  });

  it("rejects broken docs routes and anchors", async () => {
    await withTempRoot(async root => {
      await write(root, "website/src/content/docs/index.mdx", "---\ntitle: Home\n---\n## Here\n\n[ok](/guide/#present) [missing page](/nope/) [missing anchor](/guide/#absent) [self](#here) [bad self](#gone)\n");
      await write(root, "website/src/content/docs/guide.mdx", "---\ntitle: Guide\n---\n## Present\n");
      const errors = await check.checkDocsLinks(root);
      assert.equal(errors.length, 3);
      assert.ok(errors.some(error => error.includes("/nope/")));
      assert.ok(errors.some(error => error.includes("#absent")));
      assert.ok(errors.some(error => error.includes("#gone")));
      const { pages } = await check.readDocs(root);
      assert.deepEqual([...pages.keys()].sort(), ["/", "/guide/"]);
    });
  });

  it("checks the VS Code reference tables against package.json contributes", async () => {
    await withTempRoot(async root => {
      const pkg = {
        contributes: {
          configuration: { properties: { "schaltpult.agents": {}, "schaltpult.logLevel": {} } },
          commands: [
            { command: "schaltpult.showLog", title: "Schaltpult: Show Log" },
            { command: "schaltpult.editAgent", title: "Schaltpult: Edit Agent" },
            { command: "schaltpult.copySessionId", title: "Schaltpult: Copy Session ID" },
            { command: "schaltpult.forgetSession", title: "Schaltpult: Forget Session" },
            { command: "schaltpult.loadMoreSessions", title: "Schaltpult: Load More Sessions" },
          ],
        },
      };
      const mdx = [
        "## Settings",
        "",
        "| Setting | Default | Description |",
        "|---|---|---|",
        "| `schaltpult.agents` | No default | Agents |",
        "| `schaltpult.logLevel` | `info` | Log level |",
        "",
        "## Commands",
        "",
        "| Command ID | Title |",
        "|---|---|",
        "| `schaltpult.showLog` | Show Log |",
      ].join("\n");
      await write(root, "package.json", JSON.stringify(pkg));
      await write(root, "website/src/content/docs/reference/vscode.mdx", mdx);
      assert.deepEqual(await check.checkReferenceTables(root), []);

      const tables = check.parseReferenceTables(mdx);
      assert.deepEqual([...tables.settings.keys()], ["schaltpult.agents", "schaltpult.logLevel"]);
      assert.deepEqual([...tables.commands.keys()], ["schaltpult.showLog"]);

      await write(root, "website/src/content/docs/reference/vscode.mdx", mdx.replace("| `schaltpult.logLevel` | `info` | Log level |\n", "").replace("| Show Log |", "| Wrong Title |"));
      const errors = await check.checkReferenceTables(root);
      assert.ok(errors.some(error => error.includes("missing schaltpult.logLevel")));
      assert.ok(errors.some(error => error.includes("Wrong Title")));
    });
  });

  it("checks hardcoded shot ids against manifests and tutorial steps", async () => {
    await withTempRoot(async root => {
      const shots = new Map<string, string[]>();
      for (const surface of siteMedia.SURFACES) shots.set(surface.id, [surface.card.shot]);
      for (const clip of siteMedia.CLIPS) {
        const [surface, shot] = clip.shot.split("/");
        if (!shots.get(surface!)!.includes(shot!)) shots.get(surface!)!.push(shot!);
      }
      if (!shots.get(siteMedia.FEATURED_SHOT.surface)!.includes(siteMedia.FEATURED_SHOT.id)) {
        shots.get(siteMedia.FEATURED_SHOT.surface)!.push(siteMedia.FEATURED_SHOT.id);
      }
      for (const [surface, ids] of shots) {
        await write(root, `website/src/data/screenshots/${surface}.json`, JSON.stringify({ shots: ids.map(id => ({ id })) }));
      }
      await write(root, "website/src/content/docs/gallery/webapp.mdx", "<Gallery surface=\"webapp\" ids={['missing-shot']} />\n");
      await write(root, "website/src/content/docs/tutorials/webapp.mdx", "<TutorialShot surface=\"webapp\" id=\"missing-step\" title=\"x\" />\n");
      const errors = await check.checkMediaShots(root);
      assert.ok(errors.some(error => error.includes("missing-shot")));
      assert.ok(errors.some(error => error.includes("missing-step")));
    });
  });

  it("keeps both agent configuration snippets equal to the agent catalogue", async () => {
    assert.deepEqual(await check.checkAgentConfigSnippets(ROOT), []);
    const agents = requireFromTest(join(ROOT, "website/src/lib/agents.ts")) as AgentsApi;
    const expected = Object.fromEntries(agents.AGENTS.map((agent) => [agent.configKey, {
      command: agent.command,
      ...(agent.args.length > 0 ? { args: [...agent.args] } : {}),
      displayName: agent.name,
    }]));
    await withTempRoot(async (root) => {
      const source = await readFile(join(ROOT, "website/src/lib/agents.ts"), "utf8");
      const guide = await readFile(join(ROOT, "website/src/content/docs/guides/agent-configuration.mdx"), "utf8");
      await write(root, "website/src/lib/agents.ts", source);
      await write(root, "website/src/content/docs/guides/agent-configuration.mdx", guide);
      assert.deepEqual(await check.checkAgentConfigSnippets(root), []);

      const agentsJson = JSON.stringify(expected, null, 2);
      const matching = [
        '```json title="settings.json"',
        `"schaltpult.agents": ${agentsJson}`,
        "```",
        "",
        '```json title="~/.config/schaltpult/agents.json"',
        agentsJson,
        "```",
        "",
      ].join("\n");
      await write(root, "website/src/content/docs/guides/agent-configuration.mdx", matching);
      assert.deepEqual(await check.checkAgentConfigSnippets(root), []);
      await write(root, "website/src/content/docs/guides/agent-configuration.mdx", matching.replaceAll("claude-agent-acp", "wrong-agent"));
      const drifted = await check.checkAgentConfigSnippets(root);
      assert.equal(drifted.length, 2);
      assert.ok(drifted.every((error) => error.includes("does not match")));
    });
  });

  it("keeps external project URLs in one module and tutorials fresh", async () => {
    await withTempRoot(async root => {
      await write(root, "website/src/lib/urls.mjs", "export const SOURCE = 'https://github.com/schaltpult/schaltpult';\n");
      await write(root, "website/astro.config.mjs", "export default {};\n");
      await write(root, "website/src/components/Leak.astro", "<a href=\"https://github.com/schaltpult/schaltpult/releases\">x</a>\n");
      const errors = await check.checkLinkSources(root);
      assert.equal(errors.length, 1);
      assert.ok(errors[0]!.includes("Leak.astro"));

      const stale = await check.checkTutorialPages(root);
      assert.equal(stale.length, 3);
    });
    assert.deepEqual(await check.checkTutorialPages(ROOT), []);
  });
});

describe("website shots script", () => {
  const loadShots = (): ShotsApi =>
    requireFromTest(join(ROOT, "scripts/website/shots.mjs")) as ShotsApi;

  it("targets existing documentation routes", async () => {
    const shots = loadShots();
    const { pages } = await check.readDocs(ROOT);
    assert.ok(shots.PAGES.length > 0);
    for (const target of shots.PAGES) {
      const route = target.path === "/" ? "/" : target.path.endsWith("/") ? target.path : `${target.path}/`;
      assert.ok(pages.has(route), `${target.path} maps to a docs page (${route})`);
    }
  });

  it("uses interaction hooks that exist in the site source", async () => {
    const shots = loadShots();
    const source = await readSiteSource(join(ROOT, "website/src"), [".astro", ".ts", ".mjs", ".css"]);
    const hooks = [
      ...Object.values(shots.GALLERY_HOOKS),
      shots.THEME_HOOK,
      ...Object.values(shots.LANDING_HOOKS),
    ];
    for (const hook of hooks) assert.ok(source.includes(hook), `site source contains hook ${hook}`);
  });
});
