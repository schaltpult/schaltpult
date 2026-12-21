// The webapp ships the shared activity-bar icon as its favicon. The build
// copies media/schaltpult.svg into dist/webapp, so this guards the asset, its
// public route and the document link against drift.
import { expect } from "@playwright/test";
import { startServerWith, test } from "./support/serverHarness";

test("serves the built icon as a public favicon", async ({ request }) => {
  const server = await startServerWith();
  const origin = new URL(server.url).origin;
  try {
    const response = await request.get(`${origin}/favicon.svg`);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toBe("image/svg+xml");
    expect(response.headers()["cache-control"]).toBe("no-store");
    const body = await response.text();
    // The Mocha accent plate keeps the icon visible on dark browser chrome.
    expect(body).toContain('fill="#fab387"');
    expect(body).not.toContain("currentColor");
  } finally { await server.dispose(); }
});

test("links the favicon from the webapp document", async ({ page }) => {
  const server = await startServerWith();
  try {
    await page.goto(server.url);
    const icon = page.locator("link[rel='icon']");
    await expect(icon).toHaveAttribute("type", "image/svg+xml");
    await expect(icon).toHaveAttribute("href", "/favicon.svg");
  } finally { await server.dispose(); }
});
