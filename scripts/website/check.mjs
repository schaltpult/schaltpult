#!/usr/bin/env node
// Fast website validation gate: no browser and no Astro build. Checks docs
// internal routes and anchors, the VS Code reference tables against
// package.json, hardcoded media shot ids, one source for external URLs, and
// generated tutorial freshness.
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { TUTORIALS } from "../tutorials/content.mjs";
import { staleTutorials } from "../tutorials/generate.mjs";
import { manifestPath } from "../lib/siteLayout.mjs";
import { CLIPS, FEATURED_SHOT, SURFACES, SURFACE_CARD_ORDER } from "../lib/siteMedia.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** Commands documented in prose rather than the reference table (menu/tree only). */
export const MENU_ONLY_COMMANDS = [
  "schaltpult.editAgent",
  "schaltpult.copySessionId",
  "schaltpult.forgetSession",
  "schaltpult.loadMoreSessions",
];

/** GitHub-style heading slug, matching Starlight's generated ids. */
export function slugify(text) {
  return text
    .replace(/<[^>]+>/g, "")
    .replace(/[`*_~]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s+/g, "-");
}

/** Remove fenced code blocks and inline code before scanning prose. */
export function stripCode(markdown) {
  return markdown
    .replace(/^```[\s\S]*?^```[^\n]*$/gm, "")
    .replace(/`[^`\n]*`/g, "");
}

function stripFrontmatter(text) {
  return text.replace(/^---\n[\s\S]*?\n---\n/, "");
}

async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await walk(path));
    else if (entry.name.endsWith(".mdx") || entry.name.endsWith(".md")) out.push(path);
  }
  return out;
}

function routeFor(docsDir, file) {
  const rel = relative(docsDir, file).split(sep).join("/");
  if (rel === "index.mdx") return "/";
  if (rel.endsWith("/index.mdx")) return `/${rel.slice(0, -"/index.mdx".length)}/`;
  return `/${rel.replace(/\.mdx?$/, "")}/`;
}

function headingAnchors(text) {
  const anchors = new Set();
  const seen = new Map();
  for (const line of stripCode(stripFrontmatter(text)).split("\n")) {
    const match = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
    if (match === null) continue;
    const base = slugify(match[2]);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    anchors.add(count === 0 ? base : `${base}-${count}`);
  }
  for (const match of text.matchAll(/\bid="([^"]+)"/g)) anchors.add(match[1]);
  return anchors;
}

/** All internal link targets in one MDX file, as `{ route, anchor }`.
 * A same-page link has route null and is resolved against the page it came from. */
export function internalLinks(text) {
  const body = stripCode(stripFrontmatter(text));
  const urls = new Set();
  for (const match of body.matchAll(/\]\(([^)\s]+)\)/g)) urls.add(match[1]);
  for (const match of body.matchAll(/href="([^"]+)"/g)) urls.add(match[1]);
  for (const match of body.matchAll(/href='([^']+)'/g)) urls.add(match[1]);
  const links = [];
  for (const url of urls) {
    if (url.startsWith("#")) {
      links.push({ route: null, anchor: url.slice(1) });
      continue;
    }
    if (!url.startsWith("/") || url.startsWith("//")) continue;
    const [path, anchor] = url.split("#");
    links.push({ route: path, anchor: anchor ?? null });
  }
  return links;
}

/** Read every docs page: route -> anchors, and each page's internal links. */
export async function readDocs(root) {
  const docsDir = join(root, "website/src/content/docs");
  const pages = new Map();
  const links = [];
  for (const file of await walk(docsDir)) {
    const text = await readFile(file, "utf8");
    const route = routeFor(docsDir, file);
    const anchors = headingAnchors(text);
    // Gallery pages also carry one anchor per manifest shot.
    const gallery = /^\/gallery\/([^/]+)\/$/.exec(route);
    if (gallery !== null) {
      const surface = SURFACES.find((entry) => entry.id === gallery[1]);
      const manifest = surface === undefined ? null : await readManifest(root, surface.id);
      if (manifest !== null) {
        for (const shot of manifest.shots ?? []) {
          if (typeof shot.id === "string") anchors.add(`shot-${surface.id}-${shot.id}`);
        }
      }
    }
    pages.set(route, anchors);
    for (const link of internalLinks(text)) links.push({ file: relative(root, file), page: route, ...link });
  }
  return { pages, links };
}

function normalizeRoute(route) {
  if (route.endsWith("/")) return route;
  return `${route}/`;
}

/** Check every internal docs link resolves to a page and heading anchor. */
export async function checkDocsLinks(root) {
  const { pages, links } = await readDocs(root);
  const errors = [];
  for (const link of links) {
    const route = link.route === null ? link.page : normalizeRoute(link.route);
    const anchors = pages.get(route);
    if (anchors === undefined) {
      errors.push(`${link.file}: link to missing page ${link.route}`);
      continue;
    }
    if (link.anchor !== null && link.anchor !== "" && !anchors.has(link.anchor)) {
      errors.push(`${link.file}: link to missing anchor #${link.anchor} on ${route}`);
    }
  }
  return [...new Set(errors)];
}

export async function readManifest(root, surface) {
  const path = manifestPath(root, surface);
  if (!existsSync(path)) return null;
  return JSON.parse(await readFile(path, "utf8"));
}

/** Settings/command tables in reference/vscode.mdx as sets of ids and titles. */
export function parseReferenceTables(markdown) {
  const settings = new Map();
  const commands = new Map();
  let section = "";
  for (const line of markdown.split("\n")) {
    const heading = /^##\s+(.+)$/.exec(line);
    if (heading !== null) {
      section = heading[1].trim().toLowerCase();
      continue;
    }
    const row = /^\|\s*`(schaltpult\.[^`]+)`\s*\|\s*(.*?)\s*\|/.exec(line);
    if (row === null) continue;
    if (section === "settings") settings.set(row[1], row[2]);
    else if (section === "commands") commands.set(row[1], row[2]);
  }
  return { settings, commands };
}

/** The VS Code reference page documents every contributed setting and command. */
export async function checkReferenceTables(root) {
  const errors = [];
  const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const contributes = manifest.contributes ?? {};
  const properties = Object.keys(contributes.configuration?.properties ?? {});
  const commands = (contributes.commands ?? []).map((entry) => ({ id: entry.command, title: entry.title }));
  const markdown = await readFile(join(root, "website/src/content/docs/reference/vscode.mdx"), "utf8");
  const tables = parseReferenceTables(markdown);

  for (const key of properties) {
    if (!tables.settings.has(key)) errors.push(`reference/vscode.mdx settings table is missing ${key}`);
  }
  for (const key of tables.settings.keys()) {
    if (!properties.includes(key)) errors.push(`reference/vscode.mdx settings table documents unknown ${key}`);
  }
  const commandIds = new Set(commands.map((entry) => entry.id));
  const documented = new Set([...tables.commands.keys(), ...MENU_ONLY_COMMANDS]);
  for (const entry of commands) {
    if (!documented.has(entry.id)) errors.push(`reference/vscode.mdx commands table is missing ${entry.id}`);
    const title = tables.commands.get(entry.id);
    if (title !== undefined) {
      const expected = entry.title.replace(/^Schaltpult:\s*/, "");
      if (title !== expected) errors.push(`reference/vscode.mdx title for ${entry.id} is "${title}", package.json says "${expected}"`);
    }
  }
  for (const id of tables.commands.keys()) {
    if (!commandIds.has(id)) errors.push(`reference/vscode.mdx commands table documents unknown ${id}`);
  }
  for (const id of MENU_ONLY_COMMANDS) {
    if (!commandIds.has(id)) errors.push(`menu-only command allowlist names unknown ${id}`);
  }
  return errors;
}

/** Shot ids for a surface: the manifest when generated, else the generator source. */
export async function shotIdsForSurface(root, surface) {
  const manifest = await readManifest(root, surface);
  if (manifest !== null && Array.isArray(manifest.shots)) {
    return new Set(manifest.shots.map((shot) => shot.id).filter((id) => typeof id === "string"));
  }
  const sourcePath = join(root, "scripts/screenshots", `${surface}.shot.ts`);
  if (!existsSync(sourcePath)) return null;
  const source = await readFile(sourcePath, "utf8");
  return new Set([...source.matchAll(/^\s*\{\s*id:\s*"([^"]+)"/gm)].map((match) => match[1]));
}

function tagAttributes(tag) {
  const attrs = new Map();
  for (const match of tag.matchAll(/([a-zA-Z-]+)=(?:"([^"]*)"|'([^']*)'|\{([^}]*)\})/g)) {
    attrs.set(match[1], match[2] ?? match[3] ?? match[4] ?? "");
  }
  return attrs;
}

/** Every hardcoded shot id in the media contract and the docs exists. */
export async function checkMediaShots(root) {
  const errors = [];
  const ids = new Map();
  for (const surface of SURFACES) ids.set(surface.id, await shotIdsForSurface(root, surface.id));

  for (const surface of SURFACE_CARD_ORDER) {
    if (!ids.has(surface)) errors.push(`SURFACE_CARD_ORDER names unknown surface ${surface}`);
  }
  for (const surface of SURFACES) {
    const known = ids.get(surface.id);
    if (known === null || known === undefined) {
      errors.push(`no shot ids found for surface ${surface.id} (no manifest and no generator)`);
      continue;
    }
    if (!known.has(surface.card.shot)) errors.push(`media contract card shot ${surface.id}/${surface.card.shot} does not exist`);
  }
  for (const clip of CLIPS) {
    const [surface, shot] = clip.shot.split("/");
    if (!ids.get(surface)?.has(shot)) errors.push(`media contract clip ${clip.id} poster ${clip.shot} does not exist`);
  }
  if (!ids.get(FEATURED_SHOT.surface)?.has(FEATURED_SHOT.id)) {
    errors.push(`media contract featured shot ${FEATURED_SHOT.surface}/${FEATURED_SHOT.id} does not exist`);
  }

  const docsDir = join(root, "website/src/content/docs");
  for (const file of await walk(docsDir)) {
    const rel = relative(root, file);
    const text = await readFile(file, "utf8");
    for (const match of text.matchAll(/<Gallery\b[^>]*>/g)) {
      const attrs = tagAttributes(match[0]);
      const surface = attrs.get("surface");
      if (surface === undefined) continue;
      if (!ids.has(surface)) {
        errors.push(`${rel}: Gallery names unknown surface ${surface}`);
        continue;
      }
      const list = attrs.get("ids");
      if (list === undefined) continue;
      for (const id of [...list.matchAll(/["']([^"']+)["']/g)].map((entry) => entry[1])) {
        if (!ids.get(surface)?.has(id)) errors.push(`${rel}: Gallery ${surface} id ${id} does not exist`);
      }
    }
    for (const match of text.matchAll(/<TutorialShot\b[^>]*>/g)) {
      const attrs = tagAttributes(match[0]);
      const surface = attrs.get("surface");
      const id = attrs.get("id");
      if (surface === undefined || id === undefined) continue;
      const steps = TUTORIALS[surface]?.steps ?? [];
      if (!steps.some((step) => step.id === id)) {
        errors.push(`${rel}: TutorialShot ${surface} id ${id} does not exist`);
      }
    }
  }
  return errors;
}

async function filesUnder(dir, extensions) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await filesUnder(path, extensions));
    else if (extensions.includes(entry.name.slice(entry.name.lastIndexOf(".")))) out.push(path);
  }
  return out;
}

/** Source URLs live in one place (lib/urls.mjs), not in components or docs. */
export async function checkLinkSources(root) {
  const errors = [];
  const allowed = join(root, "website/src/lib/urls.mjs");
  const files = await filesUnder(join(root, "website/src"), [".ts", ".mjs", ".astro", ".mdx", ".md"]);
  files.push(join(root, "website/astro.config.mjs"));
  for (const file of files) {
    if (file === allowed) continue;
    const text = await readFile(file, "utf8");
    if (text.includes("https://github.com/schaltpult/")) {
      errors.push(`${relative(root, file)}: hardcoded github.com/schaltpult URL (use lib/links)`);
    }
  }
  return errors;
}

/** Generated tutorial pages must match scripts/tutorials/content.mjs. */
export async function checkTutorialPages(root) {
  return (await staleTutorials(root)).map((surface) => `tutorial ${surface} is stale (run node scripts/tutorials/generate.mjs)`);
}

/** The guide's two JSON snippets must equal the agent catalogue in lib/agents.ts. */
export async function checkAgentConfigSnippets(root) {
  const errors = [];
  const rel = "website/src/content/docs/guides/agent-configuration.mdx";
  const guide = await readFile(join(root, rel), "utf8");
  let agents;
  try {
    ({ AGENTS: agents } = await import(pathToFileURL(join(root, "website/src/lib/agents.ts")).href));
  } catch (error) {
    return [`${rel}: cannot load website/src/lib/agents.ts (${error instanceof Error ? error.message : String(error)})`];
  }
  const expected = {};
  for (const agent of agents) {
    if (typeof agent.configKey !== "string" || agent.configKey === "") {
      errors.push(`website/src/lib/agents.ts: ${agent.name} has no configKey`);
      continue;
    }
    if (agent.configKey in expected) errors.push(`website/src/lib/agents.ts: duplicate configKey ${agent.configKey}`);
    expected[agent.configKey] = {
      command: agent.command,
      ...(agent.args.length > 0 ? { args: [...agent.args] } : {}),
      displayName: agent.name,
    };
  }
  const blocks = [...guide.matchAll(/^```json[^\n]*\btitle="([^"]+)"[^\n]*\n([\s\S]*?)^```[^\n]*$/gm)]
    .map((match) => ({ title: match[1], body: match[2] }));
  const snippet = (title, wrap) => {
    const matches = blocks.filter((block) => block.title === title);
    if (matches.length !== 1) {
      errors.push(`${rel}: expected one ${title} JSON block, found ${matches.length}`);
      return null;
    }
    try {
      return wrap ? JSON.parse(`{${matches[0].body}}`)["schaltpult.agents"] : JSON.parse(matches[0].body);
    } catch (error) {
      errors.push(`${rel}: ${title} snippet is not valid JSON (${error instanceof Error ? error.message : String(error)})`);
      return null;
    }
  };
  const settings = snippet("settings.json", true);
  const agentsJson = snippet("~/.config/schaltpult/agents.json", false);
  if (settings !== null && !isDeepStrictEqual(settings, expected)) {
    errors.push(`${rel}: settings.json snippet does not match website/src/lib/agents.ts`);
  }
  if (agentsJson !== null && !isDeepStrictEqual(agentsJson, expected)) {
    errors.push(`${rel}: ~/.config/schaltpult/agents.json snippet does not match website/src/lib/agents.ts`);
  }
  return errors;
}

/** Run every website check; returns the full error list. */
export async function checkWebsite(root = REPO_ROOT) {
  const groups = [
    await checkDocsLinks(root),
    await checkReferenceTables(root),
    await checkMediaShots(root),
    await checkLinkSources(root),
    await checkTutorialPages(root),
    await checkAgentConfigSnippets(root),
  ];
  return groups.flat();
}

async function main(root) {
  const errors = await checkWebsite(root);
  if (errors.length > 0) {
    console.error(`[website-check] ${errors.length} problem(s):`);
    for (const error of errors) console.error(`  ${error}`);
    process.exitCode = 1;
  } else {
    console.log("[website-check] docs, reference tables, media shots, links and tutorials are up to date");
  }
}

const invoked = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  const rootArg = process.argv.indexOf("--root");
  const root = rootArg === -1 ? REPO_ROOT : resolve(process.argv[rootArg + 1]);
  void main(root);
}
