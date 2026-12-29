// Refreshed secondary surfaces: empty states, launcher, drawers, Files, diagnostics.
// Split from standaloneStyles.ts, which composes the sheet.

import surfaces from "./surfaces.css";

/** The secondary surfaces — empty states, the launcher
 * cards, the Projects drawer, Files, Diagnostics, and the Settings /
 * configuration chips. Appended last; every rule is standalone-only. */
export const REFRESH_SURFACES = `
${surfaces}`;
