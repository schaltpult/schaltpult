// 15-01 (T-15-01): CSP lockstep — one shared constant + one meta builder feed
// all three webview shells; no template can drift (agentsView semicolon drift
// eliminated by migrating it to the shared composition).
import assert from "node:assert/strict";
import { join } from "node:path";
import { createHtmlShell } from "../../src/host/webviewHtml.js";
import { createStaticRoutes } from "../../src/server/staticRoutes.js";
import { CSP_IMG_SRC, WEBAPP_CSP_IMG_SRC, cspMeta } from "../../src/webview/csp.js";
import { PROJECT_ROOT, disposeSourceParser, namedIdentifiers } from "../support/sourceScan.js";

after(disposeSourceParser);

/** Render the shared shell document with a minimal vscode-shaped stub. */
function shellHtml(): string {
  const shell = createHtmlShell({
    Uri: { joinPath: (_uri: unknown, ...segments: string[]) => segments.join("/") },
  } as unknown as Parameters<typeof createHtmlShell>[0]);
  return shell({
    webview: { asWebviewUri: (path: string) => `vscode-resource:${path}` } as never,
    extensionUri: {} as never,
    scriptSegments: ["dist", "webview.js"],
    title: "Shell",
    styles: "body{}",
  });
}

describe("webview CSP lockstep (15-01)", () => {
  it("CSP_IMG_SRC is exactly 'data:' and the web app adds 'self'", () => {
    assert.equal(CSP_IMG_SRC, "data:");
    assert.equal(WEBAPP_CSP_IMG_SRC, "'self' data:");
  });

  it("cspMeta keeps default-src 'none' and nonce gating, widens only img-src", () => {
    const meta = cspMeta("deadbeef");
    assert.ok(meta.startsWith("default-src 'none';"));
    assert.ok(meta.includes("script-src 'nonce-deadbeef';"));
    assert.ok(meta.includes("style-src 'nonce-deadbeef';"));
    assert.ok(meta.endsWith(`img-src ${CSP_IMG_SRC};`));
  });

  it("all three webview shells compose their CSP meta via cspMeta", () => {
    const html = shellHtml();
    const meta = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html);
    assert.ok(meta, "the shared shell emits a CSP meta tag");
    const nonce = /<script nonce="([^"]+)"/.exec(html)?.[1];
    assert.ok(nonce, "the shared shell emits a nonce'd script");
    assert.equal(meta![1], cspMeta(nonce!), "the shell's CSP meta is exactly cspMeta(nonce)");
    assert.ok(!/img-src (https|http)/.test(meta![1]), "the shell allows no remote image sources");

    const routes = createStaticRoutes({ webappDir: "/nonexistent-webapp" });
    const headers = new Map<string, string>();
    let body = "";
    routes["GET /"]!.handler({
      req: {} as never,
      res: { setHeader: (name: string, value: string) => { headers.set(name, value); } } as never,
      send: (_status: number, text: string) => { body = text; },
    });
    const webCsp = headers.get("Content-Security-Policy");
    assert.ok(webCsp, "the web app sends a CSP header");
    assert.ok(webCsp!.includes(`img-src ${WEBAPP_CSP_IMG_SRC}`), "the web header uses the shared web app img-src token");
    assert.ok(!/img-src (https|http)/.test(webCsp!), "the web app allows no remote image sources");
    const webNonce = /<script nonce="([^"]+)"/.exec(body)?.[1];
    assert.ok(webNonce, "the web document carries a nonce'd script");
    assert.ok(webCsp!.includes(`script-src 'nonce-${webNonce}'`), "the web CSP nonce matches the served document");

    for (const rel of ["src/vscode/panelSurface.ts", "src/agentOverview/provider.ts", "src/agentsView/provider.ts"]) {
      const hits = namedIdentifiers(join(PROJECT_ROOT, rel), ["createHtmlShell", "cspMeta"]);
      assert.equal(hits.some((hit) => hit.endsWith(":createHtmlShell")), true,
        `${rel} must build its document through the shared shell`);
      assert.equal(hits.some((hit) => hit.endsWith(":cspMeta")), false,
        `${rel} must not compose its own CSP`);
    }
  });
});
