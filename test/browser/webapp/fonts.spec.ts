// Stage 2.5 (UI refresh): the two bundled Latin variable faces. The browser
// must be able to fetch them BEFORE the session exchange (the @font-face rules
// live in the stylesheet the login document already loads), so the routes are
// public, immutable and typed as font/woff2 — and the document CSP has to allow
// them at all, since default-src 'none' would otherwise refuse every fetch.
import { expect } from "@playwright/test";
import { startServerWith, test } from "./support/serverHarness";

const FONTS = ["/fonts/inter.woff2", "/fonts/mono.woff2"] as const;

test("serves both bundled faces publicly with an immutable woff2 response", async ({ page, request }) => {
  const server = await startServerWith();
  // server.url carries the one-time token in its fragment; assets resolve off
  // the bare origin.
  const origin = new URL(server.url).origin;
  try {
    // The `request` fixture owns a context with no schaltpult_session cookie: exactly
    // what the pre-session document can make.
    for (const path of FONTS) {
      const response = await request.get(`${origin}${path}`);
      expect(response.status(), `${path} must answer without a session`).toBe(200);
      expect(response.headers()["content-type"]).toBe("font/woff2");
      expect(response.headers()["cache-control"]).toBe("public, max-age=31536000, immutable");
      expect((await response.body()).byteLength, `${path} must carry the face`).toBeGreaterThan(1000);
    }

    const document = await page.goto(server.url);
    expect(document, "document response must be observed").not.toBeNull();
    const csp = (await document!.allHeaders())["content-security-policy"] ?? "";
    expect(csp).toContain("font-src 'self'");
  } finally { await server.dispose(); }
});

test("the shipped page loads both faces through @font-face", async ({ page }) => {
  const server = await startServerWith();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    const loaded = await page.evaluate(async () => {
      await document.fonts.ready;
      // `load` resolves with the matching faces that actually loaded; an empty
      // list means the URL 404'd, the CSP refused it or the asset is broken.
      const inter = await document.fonts.load('14px "Inter var"');
      const mono = await document.fonts.load('12px "JetBrains Mono"');
      return {
        inter: inter.map(face => face.family),
        mono: mono.map(face => face.family),
      };
    });
    expect(loaded.inter).toEqual(["Inter var"]);
    expect(loaded.mono).toEqual(["JetBrains Mono"]);
    expect(errors).toEqual([]);
  } finally { await server.dispose(); }
});
