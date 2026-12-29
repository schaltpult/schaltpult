//@ts-check
// Website asset layout: one source for the paths that the screenshot, video,
// tutorial and marketplace generators write and read.
import { join, relative } from "node:path";
import { SURFACE_IDS as SURFACES, VIDEO_SURFACES } from "./siteMedia.mjs";

/** Gallery screenshot surfaces, in generation order. */
export { SURFACES, VIDEO_SURFACES };

/** @param {string} [root] */
export function siteRoot(root = process.cwd()) {
  return join(root, "website", "src");
}

/**
 * @param {string} root
 * @param {string} surface
 * @param {string} scheme
 * @param {string} id
 * @param {"screenshots" | "tutorials"} [collection]
 */
export function shotPath(root, surface, scheme, id, collection = "screenshots") {
  return join(siteRoot(root), "assets", collection, surface, scheme, `${id}.png`);
}

/**
 * @param {string} root
 * @param {string} surface
 * @param {string} scheme
 */
export function videoPath(root, surface, scheme) {
  return join(siteRoot(root), "assets", "videos", scheme, `${surface}.webm`);
}

/**
 * @param {string} root
 * @param {string} surface
 * @param {string} scheme
 */
export function videoPosterPath(root, surface, scheme) {
  return join(siteRoot(root), "assets", "videos", scheme, `${surface}.png`);
}

/**
 * @param {string} root
 * @param {string} surface
 */
export function manifestPath(root, surface) {
  return join(siteRoot(root), "data", "screenshots", `${surface}.json`);
}

/** @param {string} [root] */
export function tutorialsDocsDir(root = process.cwd()) {
  return join(siteRoot(root), "content", "docs", "tutorials");
}

export const MARKETPLACE_SHOTS = [
  { surface: "vscode", id: "01-chat", name: "vscode-chat.png" },
  { surface: "vscode", id: "03-diff", name: "vscode-diff.png" },
  { surface: "vscode", id: "06-editor-tab", name: "vscode-editor-tab.png" },
  { surface: "webapp", id: "04-chat", name: "webapp-chat.png" },
];
export const MARKETPLACE_VIDEO = "vscode-demo.webm";
export const MARKETPLACE_TOUR_VIDEO = "tour-demo.webm";
export const MARKETPLACE_TOUR_POSTER = "tour-poster.png";

/**
 * Relative source/target pairs for the marketplace copy pass.
 * @param {string} [root]
 */
export function marketplaceSources(root = process.cwd()) {
  const publicDir = join(root, "website", "public", "marketplace");
  return [
    ...MARKETPLACE_SHOTS.map(({ surface, id, name }) => ({
      from: relative(root, shotPath(root, surface, "dark", id)),
      to: relative(root, join(publicDir, name)),
    })),
    {
      from: relative(root, videoPath(root, "vscode", "dark")),
      to: relative(root, join(publicDir, MARKETPLACE_VIDEO)),
    },
    {
      from: relative(root, videoPath(root, "tour", "dark")),
      to: relative(root, join(publicDir, MARKETPLACE_TOUR_VIDEO)),
    },
    {
      from: relative(root, videoPosterPath(root, "tour", "dark")),
      to: relative(root, join(publicDir, MARKETPLACE_TOUR_POSTER)),
    },
  ];
}
