// A recorded page that shows several live pages at once, each in a device frame.
// Every device's screencast is drawn into a canvas, so the clip shows what the
// real clients do at the same moment; nothing is cut or replayed.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Browser, Locator, Page } from "@playwright/test";
import { VIEWPORT, type Scheme, type Viewport } from "../screenshots/shared";

const FONT = join(process.cwd(), "website/node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2");
const MOVE_MS = 900;
const QUALITY = 92;

const COLORS: Record<Scheme, { field: string; ink: string; bar: string; dots: string; mark: string }> = {
  dark: { field: "#11111b", ink: "#cdd6f4", bar: "#313244", dots: "#585b70", mark: "#fab387" },
  light: { field: "#dce0e8", ink: "#3b3d52", bar: "#ccd0da", dots: "#9ca0b0", mark: "#fe640b" },
};

/** Where a device stands: its left top corner and the width of its screen. */
export type Place = { readonly x: number; readonly y: number; readonly width: number; readonly front?: boolean };

export type Stage = {
  readonly page: Page;
  /** Add a device that shows `source`, out of sight until it is placed. */
  add(id: string, source: Page, options: { size: Viewport; kind: "window" | "phone"; title?: string }): Promise<void>;
  /** Move devices to their places; a device that is not named leaves the stage. */
  arrange(places: Record<string, Place>, options?: { instant?: boolean }): Promise<void>;
  caption(text: string): Promise<void>;
  /** Where the centre of `target`, on the page of device `id`, appears on the stage. */
  point(id: string, target: Locator): Promise<{ x: number; y: number }>;
  dispose(): Promise<void>;
};

export async function openStage(browser: Browser, scheme: Scheme): Promise<Stage> {
  const color = COLORS[scheme];
  const context = await browser.newContext({ viewport: VIEWPORT, colorScheme: scheme });
  const page = await context.newPage();
  const font = (await readFile(FONT)).toString("base64");
  await page.setContent(`<!doctype html><style>
    @font-face { font-family: Stage; src: url(data:font/woff2;base64,${font}); font-weight: 100 900; }
    body { margin: 0; height: 100vh; overflow: hidden; background: ${color.field}; font-family: Stage, sans-serif; }
    .device { position: absolute; left: 0; top: 0; transform-origin: 0 0; background: ${color.bar};
      box-shadow: 0 24px 70px rgba(0, 0, 0, ${scheme === "dark" ? 0.55 : 0.28}); }
    .window { border-radius: 14px; overflow: hidden; }
    .phone { padding: 12px; border-radius: 46px; background: #000; box-shadow: 0 0 0 3px ${color.dots}, 0 24px 70px rgba(0, 0, 0, 0.45); }
    .phone canvas { border-radius: 34px; }
    .bar { display: flex; align-items: center; gap: 9px; height: 38px; padding: 0 16px; color: ${color.ink}; font-size: 17px; font-weight: 500; }
    .bar i { width: 13px; height: 13px; border-radius: 50%; background: ${color.dots}; }
    .bar span { margin-left: 10px; }
    canvas { display: block; }
    #caption { position: absolute; inset: auto 0 34px; text-align: center; color: ${color.ink};
      font-size: 46px; font-weight: 650; letter-spacing: -0.025em; line-height: 1.1; }
  </style><div id="caption"></div>`);
  await page.evaluate(() => document.fonts.load("650 46px Stage").then(() => undefined));

  const devices = new Map<string, { source: Page; width: number }>();
  let height = 0;
  return {
    page,
    async add(id, source, { size, kind, title = "" }) {
      await page.evaluate(({ id, size, kind, title }) => {
        const device = document.createElement("div");
        device.id = id;
        device.className = `device ${kind}`;
        device.style.transform = "translate(2200px, 200px)";
        if (kind === "window") {
          const bar = document.createElement("div");
          bar.className = "bar";
          const label = document.createElement("span");
          label.textContent = title;
          bar.append(...[0, 1, 2].map(() => document.createElement("i")), label);
          device.append(bar);
        }
        const canvas = document.createElement("canvas");
        canvas.width = size.width;
        canvas.height = size.height;
        device.append(canvas);
        document.body.append(device);
      }, { id, size, kind, title });
      devices.set(id, { source, width: size.width });
      // Only the newest frame counts: one that arrives while another is drawn waits.
      let next: Buffer | undefined;
      let drawing = false;
      const draw = async (): Promise<void> => {
        if (drawing) return;
        drawing = true;
        try {
          while (next !== undefined) {
            const frame = next.toString("base64");
            next = undefined;
            await page.evaluate(async ({ id, frame }) => {
              const image = new Image();
              image.src = `data:image/jpeg;base64,${frame}`;
              await image.decode();
              const canvas = document.querySelector<HTMLCanvasElement>(`#${id} canvas`)!;
              canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
            }, { id, frame });
          }
        } catch (error) {
          if (!page.isClosed()) throw error;
        } finally {
          drawing = false;
        }
      };
      await source.screencast.start({ size, quality: QUALITY, onFrame: ({ data }) => { next = data; return draw(); } });
    },
    async arrange(places, { instant = false } = {}) {
      const all = [...devices].map(([id, { width }]) => ({ id, width, place: places[id] }));
      height += 1;
      await page.evaluate(({ all, duration, layer }) => {
        for (const { id, width, place } of all) {
          const device = document.getElementById(id)!;
          device.style.transition = duration === 0 ? "none" : `transform ${duration}ms cubic-bezier(0.3, 0, 0.15, 1)`;
          if (place?.front) device.style.zIndex = String(layer);
          if (place !== undefined) {
            device.style.transform = `translate(${place.x}px, ${place.y}px) scale(${place.width / width})`;
          } else if (device.getBoundingClientRect().left < innerWidth) {
            device.style.transform = `translate(-2200px, 120px) ${/scale\(.*\)/.exec(device.style.transform)?.[0] ?? ""}`;
          }
        }
      }, { all, duration: instant ? 0 : MOVE_MS, layer: height });
      if (!instant) await page.waitForTimeout(MOVE_MS + 60);
    },
    async caption(text) {
      await page.evaluate(text => {
        const caption = document.getElementById("caption")!;
        caption.textContent = text;
        caption.animate([{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }], { duration: 300, easing: "ease-out" });
      }, text);
    },
    async point(id, target) {
      const source = devices.get(id)!.source;
      await target.scrollIntoViewIfNeeded();
      const box = await target.boundingBox();
      if (box === null) throw new Error("stage target has no bounding box");
      const view = await source.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      return page.evaluate(({ id, x, y }) => {
        const screen = document.querySelector(`#${id} canvas`)!.getBoundingClientRect();
        return { x: screen.left + x * screen.width, y: screen.top + y * screen.height };
      }, { id, x: (box.x + box.width / 2) / view.width, y: (box.y + box.height / 2) / view.height });
    },
    async dispose() {
      for (const { source } of devices.values()) await source.screencast.stop().catch(() => {});
      await context.close().catch(() => {});
    },
  };
}
