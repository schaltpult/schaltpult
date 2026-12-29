//@ts-check
// The two bundled Latin variable faces: their package-relative file, emitted
// webapp asset name, and root node_modules path. Shared by webpack.config.js and
// the screenshot/video generators.
import { join } from "node:path";

export const FONTS = {
  inter: {
    package: "@fontsource-variable/inter",
    file: "files/inter-latin-wght-normal.woff2",
    asset: "fonts/inter.woff2",
  },
  mono: {
    package: "@fontsource-variable/jetbrains-mono",
    file: "files/jetbrains-mono-latin-wght-normal.woff2",
    asset: "fonts/mono.woff2",
  },
};

/** Webpack request and emitted asset for each bundled face. */
export const WEBAPP_FONTS = Object.values(FONTS).map(({ package: name, file, asset }) => ({
  request: `${name}/${file}`,
  asset,
}));

/**
 * Resolve a face from the repository root's node_modules.
 * @param {string} root
 * @param {keyof typeof FONTS} name
 */
export function fontFile(root, name) {
  const font = FONTS[name];
  return join(root, "node_modules", font.package, font.file);
}
