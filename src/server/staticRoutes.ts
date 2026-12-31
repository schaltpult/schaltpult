// The standalone server's static files and index HTML, keyed by
// `METHOD pathname`. Fonts are emitted next to the browser bundle, so they
// resolve from the directory of whichever main.js this server serves.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { WEBAPP_CSP_IMG_SRC } from "../webview/csp.js";
import { STANDALONE_STYLESHEET } from "../webview/standaloneStyles.js";
import { THEMES } from "../presentation/themes.js";
import { themeBootstrapScript } from "../presentation/themeBootstrap.js";
import { acceptsGzip, createCompressedAsset, matchesEtag } from "./compressedAsset.js";
import type { Access } from "./authorize.js";
import type { RouteHandler } from "./projectRoutes.js";

/** The two bundled Latin variable faces. They load before the
 * session exchange, so their routes are public and cached for a year. */
const FONT_FILES: Readonly<Record<string, string>> = {
  "/fonts/inter.woff2": "fonts/inter.woff2",
  "/fonts/mono.woff2": "fonts/mono.woff2",
};

export type AccessRoute = { access: Access; handler: RouteHandler };

export function createStaticRoutes(deps: {
  webappDir: string;
  webappMainPath?: string;
}): Record<string, AccessRoute> {
  const { webappDir, webappMainPath } = deps;
  const routes: Record<string, AccessRoute> = {};
  for (const [path, file] of Object.entries(FONT_FILES)) {
    routes[`GET ${path}`] = {
      access: "public",
      handler: async ({ res, send }) => {
        try {
          const bytes = await readFile(join(webappDir, file));
          res.writeHead(200, { "Content-Type": "font/woff2", "Cache-Control": "public, max-age=31536000, immutable" });
          res.end(bytes);
        } catch { send(404, '{"error":"not found"}'); }
        return;
      },
    };
  }
  routes["GET /"] = { access: "public", handler: ({ res, send }) => {
    const nonce = randomBytes(16).toString("base64");
    res.setHeader("Content-Security-Policy", `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src ${WEBAPP_CSP_IMG_SRC}; base-uri 'none'; frame-ancestors 'none'`);
    // UI refresh 7.1 / round 2: the stored theme must reach the root element
    // before the stylesheet paints, so no reload flashes Mocha. The bootstrap
    // is inlined and carries the same per-request nonce; the CSP never allows
    // 'unsafe-inline'. Mocha is the attribute-less default, and System
    // resolves through matchMedia against the stored dark/light mapping.
    const themeBootstrap = themeBootstrapScript(THEMES.map(theme => theme.id));
    send(200, `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Schaltpult</title><link rel="icon" type="image/svg+xml" href="/favicon.svg"><script nonce="${nonce}">${themeBootstrap}</script><link rel="stylesheet" href="/styles.css"></head><body><main id="app"></main><script nonce="${nonce}" src="/main.js"></script></body></html>`, "text/html; charset=utf-8");
    return;
  } };
  // Read now: after a later build this server would send an app that does not match it.
  const mainScript = createCompressedAsset(webappMainPath ?? join(webappDir, "main.js"));
  routes["GET /main.js"] = { access: "public", handler: async ({ req, res, send }) => {
    try {
      const { plain, gzipped, etag } = await mainScript();
      // `no-cache` keeps the copy but asks on every load, so an updated server shows at once.
      const caching = { "Cache-Control": "no-cache", "ETag": etag, "Vary": "Accept-Encoding" };
      if (matchesEtag(req.headers["if-none-match"], etag)) { res.writeHead(304, caching); res.end(); return; }
      const compress = acceptsGzip(req.headers["accept-encoding"]?.toString());
      const body = compress ? gzipped : plain;
      res.writeHead(200, {
        ...caching,
        "Content-Type": "text/javascript; charset=utf-8",
        "Content-Length": body.length,
        ...(compress ? { "Content-Encoding": "gzip" } : {}),
      });
      res.end(body);
    } catch { send(404, '{"error":"not found"}'); }
    return;
  } };
  routes["GET /styles.css"] = { access: "public", handler: ({ send }) => {
    send(200, STANDALONE_STYLESHEET, "text/css; charset=utf-8");
    return;
  } };
  routes["GET /favicon.svg"] = { access: "public", handler: async ({ res, send }) => {
    try {
      const bytes = await readFile(join(webappDir, "favicon.svg"));
      res.writeHead(200, { "Content-Type": "image/svg+xml", "Cache-Control": "no-store" });
      res.end(bytes);
    } catch { send(404, '{"error":"not found"}'); }
    return;
  } };
  return routes;
}
