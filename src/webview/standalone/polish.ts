// Polish layer: appearance controls, command palette, density and motion.
// Split from standaloneStyles.ts, which composes the sheet.

import polish from "./polish.css";

/** Polish. Per-browser appearance (theme toggle, density),
 * the command palette and the new micro-motion. Appended last; every rule is
 * standalone-only. The palette lives outside `#app`, so it carries its own
 * reset, forced-colors and reduced-motion rules. */
export const REFRESH_POLISH = `
${polish}`;
