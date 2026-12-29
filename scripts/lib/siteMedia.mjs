// @ts-check
// Website media contract: the surfaces, gallery cards, clips and featured shot
// ids that both the site (Astro components, route data) and the asset
// generators refer to. One list; no second copy of a surface or shot id.

/** @typedef {"webapp" | "mobile" | "vscode" | "tui"} MediaSurface */
/** @typedef {"dark" | "light"} MediaScheme */
/** @typedef {"tour" | MediaSurface} VideoSurface */

/** @typedef {{ id: MediaSurface, label: string, route: string, gallery: string, card: { shot: string, text: string } }} MediaSurfaceEntry */
/** @typedef {{ id: VideoSurface, label: string, shot: string, description: string }} MediaClip */

/** @type {readonly MediaScheme[]} */
export const SHOT_SCHEMES = ["dark", "light"];

/** Gallery surfaces, in generation order, with their route and landing card. */
/** @type {readonly MediaSurfaceEntry[]} */
export const SURFACES = [
  { id: "webapp", label: "Web app", route: "/gallery/webapp/", gallery: "gallery/webapp", card: { shot: "05-diff", text: "Projects, chats, diffs and settings" } },
  { id: "mobile", label: "Mobile", route: "/gallery/mobile/", gallery: "gallery/mobile", card: { shot: "07-permission", text: "The web app at phone size" } },
  { id: "vscode", label: "VS Code", route: "/gallery/vscode/", gallery: "gallery/vscode", card: { shot: "01-chat", text: "Sidebar, editor tab and native diffs" } },
  { id: "tui", label: "Terminal client", route: "/gallery/tui/", gallery: "gallery/tui", card: { shot: "01-chat", text: "The same chats, drawn in a terminal" } },
];

/** @type {readonly MediaSurface[]} */
export const SURFACE_IDS = SURFACES.map(surface => surface.id);

/** Sidebar order of the gallery pages (VS Code first, as in the navigation). */
/** @type {readonly MediaSurface[]} */
export const GALLERY_NAV_ORDER = ["vscode", "webapp", "mobile", "tui"];

/** Order of the surfac cards on the gallery overview. */
/** @type {readonly MediaSurface[]} */
export const SURFACE_CARD_ORDER = ["webapp", "vscode", "mobile", "tui"];

/** Video clips and their poster shot, in player tab order. */
/** @type {readonly MediaClip[]} */
export const CLIPS = [
  { id: "tour", label: "All in one", shot: "webapp/07-permission", description: "One chat in the browser, on a phone and in the terminal" },
  { id: "webapp", label: "Browser", shot: "webapp/05-diff", description: "The web app" },
  { id: "mobile", label: "Phone", shot: "mobile/07-permission", description: "The web app on a phone" },
  { id: "tui", label: "Terminal", shot: "tui/01-chat", description: "The terminal client" },
  { id: "vscode", label: "VS Code", shot: "vscode/01-chat", description: "The VS Code extension" },
];

/** Video surfaces in generation order: the clips plus the marketplace tour. */
/** @type {readonly VideoSurface[]} */
export const VIDEO_SURFACES = ["tour", ...SURFACE_IDS];

/** The screenshot featured beside the landing page's project section. */
export const FEATURED_SHOT = { surface: /** @type {MediaSurface} */ ("webapp"), id: "10-all-projects" };

/**
 * @param {string} id
 * @returns {MediaSurfaceEntry | undefined}
 */
export function surfaceById(id) {
  return SURFACES.find(surface => surface.id === id);
}

/**
 * @param {string} route
 * @returns {MediaSurface | undefined}
 */
export function surfaceForGalleryRoute(route) {
  return SURFACES.find(surface => surface.gallery === route)?.id;
}

/**
 * The site's missing-asset rule, shared with the generators: a shot is present
 * when at least one colour scheme exists; the site shows that scheme's file
 * for the other theme too.
 * @param {(scheme: MediaScheme) => boolean} has
 */
export function shotPresent(has) {
  return SHOT_SCHEMES.some(has);
}
