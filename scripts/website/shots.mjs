// Visual check of the built docs site: serves website/dist and saves dark and
// light screenshots (1440x900 viewport, plus a full-page shot of the landing
// page and a 390px phone shot of it) into temp/website-shots/ (gitignored).
// Run: npm run build:website && npm run website:shots
import { createServer } from "node:http";
import { existsSync, statSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { chromium } from "@playwright/test";

const DIST = join(process.cwd(), "website/dist");
const OUT = join(process.cwd(), "temp/website-shots");
const PAGES = ["/", "/tutorials/webapp/", "/gallery/webapp/", "/reference/configuration/", "/faq/"];
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".webm": "video/webm", ".woff2": "font/woff2", ".woff": "font/woff", ".wasm": "application/wasm" };

if (!existsSync(join(DIST, "index.html"))) {
  console.error("website/dist is missing: run npm run build:website first");
  process.exit(1);
}

const server = createServer(async (request, response) => {
  const path = normalize(decodeURIComponent(new URL(request.url ?? "/", "http://x").pathname));
  let file = join(DIST, path);
  if (!file.startsWith(DIST)) { response.writeHead(403).end(); return; }
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
  try {
    response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(await readFile(file));
  } catch {
    response.writeHead(404).end("not found");
  }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const slug = path => (path === "/" ? "landing" : path.replaceAll("/", " ").trim().replaceAll(" ", "-"));
await mkdir(OUT, { recursive: true });
const browser = await chromium.launch();
try {
  for (const scheme of ["dark", "light"]) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme, reducedMotion: "reduce" });
    const page = await context.newPage();
    for (const path of PAGES) {
      await page.goto(base + path, { waitUntil: "load" });
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: join(OUT, `${slug(path)}-${scheme}.png`) });
      if (path === "/") await page.screenshot({ path: join(OUT, `landing-full-${scheme}.png`), fullPage: true });
    }
    await context.close();
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: scheme, reducedMotion: "reduce" });
    const mobile = await phone.newPage();
    await mobile.goto(base + "/", { waitUntil: "load" });
    await mobile.evaluate(() => document.fonts.ready);
    await mobile.screenshot({ path: join(OUT, `landing-390-${scheme}.png`), fullPage: true });
    await phone.close();
  }
  console.log(`[website-shots] wrote ${OUT}`);
} finally {
  await browser.close();
  server.close();
}
