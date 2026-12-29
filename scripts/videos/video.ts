// Playwright-native demo video helpers for the website: the recording is
// page.screencast (Chromium screencast + Playwright's bundled ffmpeg, WebM).
// Captions, end card and the pointer are a page overlay drawn with CSSOM/Web
// Animations (inline <style> is blocked by the app CSP); no screenshot/jpeg
// frame loop. Mobile recordings scale the overlay to the phone CSS viewport and
// use tap ripples instead of a desktop pointer.
import { mkdir, stat } from "node:fs/promises";
import { dirname } from "node:path";
import type { Locator, Page } from "@playwright/test";
import type { VideoSurface } from "../lib/siteMedia.mjs";
import { MOBILE_VIEWPORT, VIEWPORT, type Scheme } from "../screenshots/shared";
import { videoPath as siteVideoPath, videoPosterPath as siteVideoPosterPath } from "../lib/siteLayout.mjs";
export const FPS = 25;
const QUALITY = 90;
const OVERLAY_ID = "sp-video-overlay";
/** Pointer glide: slow enough to follow, scaled with distance. */
const MOVE_MIN_MS = 500;
const MOVE_MAX_MS = 1100;
const MOVE_MS_PER_PX = 0.9;
/** Touch taps have no pointer glide, so give each one a readable beat. */
const TAP_DELAY_MS = 450;

export type { VideoSurface };

/** One clip per surface and colour scheme; the website hero plays the clip
 * that matches the site theme. */
export function videoPath(surface: VideoSurface, scheme: Scheme): string {
  return siteVideoPath(process.cwd(), surface, scheme);
}

export function videoPosterPath(surface: VideoSurface, scheme: Scheme): string {
  return siteVideoPosterPath(process.cwd(), surface, scheme);
}

type OverlayMetrics = {
  touch: boolean;
  cursor: { width: number; height: number; startX: number; startY: number };
  caption: {
    offset: string;
    bottom: string;
    maxWidth: string;
    padding: string;
    gap: string;
    radius: string;
    fontSize: string;
    dot: string;
    shadow: string;
    blur: string;
  };
  end: { title: string; tagline: string; gap: string };
  ripple: { size: number };
};

const DESKTOP_METRICS: OverlayMetrics = {
  touch: false,
  cursor: { width: 20, height: 30, startX: 1280, startY: 760 },
  caption: {
    offset: "32px",
    bottom: "32px",
    maxWidth: "min(78%, 1100px)",
    padding: "14px 24px 14px 20px",
    gap: "12px",
    radius: "12px",
    fontSize: "22px",
    dot: "8px",
    shadow: "0 6px 28px rgba(0, 0, 0, 0.38)",
    blur: "8px",
  },
  end: { title: "68px", tagline: "24px", gap: "14px" },
  ripple: { size: 18 },
};

const MOBILE_METRICS: OverlayMetrics = {
  touch: true,
  cursor: { width: 12, height: 18, startX: 300, startY: 560 },
  caption: {
    offset: "10px",
    bottom: "10px",
    maxWidth: "calc(100% - 20px)",
    padding: "8px 10px 8px 9px",
    gap: "6px",
    radius: "8px",
    fontSize: "12px",
    dot: "5px",
    shadow: "0 3px 14px rgba(0, 0, 0, 0.38)",
    blur: "6px",
  },
  end: { title: "30px", tagline: "12px", gap: "8px" },
  ripple: { size: 16 },
};

export type ClickOptions = {
  /** Where the target appears in the recorded page, when it lives on another page. */
  at?: { x: number; y: number };
  /** Tap: a larger ripple and no pointer. Defaults to the recorded surface. */
  touch?: boolean;
};

export type Video = {
  readonly path: string;
  /** Replace the visible lower-third caption. */
  caption(text: string, options?: { side?: "left" | "right" }): Promise<void>;
  pause(ms: number): Promise<void>;
  /** Glide the pointer to the locator (desktop) or tap it (mobile) and show a ripple. */
  click(locator: Locator, options?: ClickOptions): Promise<void>;
  /** Glide the pointer to `from`, press, drag to `to` and release. */
  drag(from: { x: number; y: number }, to: { x: number; y: number }): Promise<void>;
  /** Fade in the closing card, hold it, and leave it on the last frame. */
  endCard(card: { title: string; tagline: string; cta?: string }, holdMs?: number): Promise<void>;
  stop(): Promise<{ path: string; bytes: number }>;
};

async function initOverlay(page: Page, metrics: OverlayMetrics): Promise<void> {
  await page.evaluate(({ id, metrics }) => {
    if (document.getElementById(id) !== null) return;
    const root = document.createElement("div");
    root.id = id;
    root.setAttribute("aria-hidden", "true");
    Object.assign(root.style, {
      position: "fixed", inset: "0", zIndex: "2147483647", pointerEvents: "none",
      fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif',
    });
    const captionHost = document.createElement("div");
    captionHost.dataset.spCaptionHost = "";
    const cardHost = document.createElement("div");
    cardHost.dataset.spCardHost = "";
    root.append(captionHost, cardHost);
    if (!metrics.touch) {
      const cursor = document.createElement("div");
      cursor.dataset.spCursor = "";
      cursor.dataset.x = String(metrics.cursor.startX);
      cursor.dataset.y = String(metrics.cursor.startY);
      Object.assign(cursor.style, {
        position: "absolute", left: "0", top: "0",
        width: `${metrics.cursor.width}px`, height: `${metrics.cursor.height}px`,
        pointerEvents: "none", willChange: "transform", filter: "drop-shadow(0 1px 2px rgba(0, 0, 0, 0.35))",
        transform: `translate(${metrics.cursor.startX}px, ${metrics.cursor.startY}px)`,
      });
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 12 18");
      svg.setAttribute("width", String(metrics.cursor.width));
      svg.setAttribute("height", String(metrics.cursor.height));
      Object.assign(svg.style, { display: "block", overflow: "visible", pointerEvents: "none" });
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", "M0 0 L0 15.8 L3.9 12.4 L6.6 18.6 L8.9 17.6 L6.2 11.4 L11.2 11.4 Z");
      path.setAttribute("fill", "black");
      path.setAttribute("stroke", "white");
      path.setAttribute("stroke-width", "1.6");
      path.setAttribute("stroke-linejoin", "round");
      path.setAttribute("paint-order", "stroke");
      svg.appendChild(path);
      cursor.appendChild(svg);
      root.appendChild(cursor);
    }
    document.body.appendChild(root);
  }, { id: OVERLAY_ID, metrics });
}

async function moveCursorTo(page: Page, x: number, y: number): Promise<void> {
  const from = await page.evaluate(id => {
    const cursor = document.querySelector<HTMLElement>(`#${id} [data-sp-cursor]`);
    if (cursor === null) return null;
    return { x: Number(cursor.dataset.x ?? 0), y: Number(cursor.dataset.y ?? 0) };
  }, OVERLAY_ID);
  if (from === null) return;
  const distance = Math.hypot(x - from.x, y - from.y);
  const duration = Math.round(Math.min(MOVE_MAX_MS, Math.max(MOVE_MIN_MS, distance * MOVE_MS_PER_PX)));
  await page.evaluate(async ({ id, x, y, duration }) => {
    const cursor = document.querySelector<HTMLElement>(`#${id} [data-sp-cursor]`);
    if (cursor === null) return;
    const fromX = Number(cursor.dataset.x ?? x);
    const fromY = Number(cursor.dataset.y ?? y);
    cursor.dataset.x = String(x);
    cursor.dataset.y = String(y);
    cursor.style.visibility = "visible";
    if (typeof cursor.animate !== "function" || duration <= 0) {
      cursor.style.transform = `translate(${x}px, ${y}px)`;
      return;
    }
    const animation = cursor.animate([
      { transform: `translate(${fromX}px, ${fromY}px)` },
      { transform: `translate(${x}px, ${y}px)` },
    ], { duration, easing: "cubic-bezier(0.25, 0.7, 0.3, 1)", fill: "forwards" });
    await animation.finished.catch(() => {});
    cursor.style.transform = `translate(${x}px, ${y}px)`;
    animation.cancel();
  }, { id: OVERLAY_ID, x, y, duration });
}

async function hideCursor(page: Page): Promise<void> {
  await page.evaluate(id => {
    const cursor = document.querySelector<HTMLElement>(`#${id} [data-sp-cursor]`);
    if (cursor !== null) cursor.style.visibility = "hidden";
  }, OVERLAY_ID);
}

async function setCursorPosition(page: Page, x: number, y: number): Promise<void> {
  await page.evaluate(({ id, x, y }) => {
    const cursor = document.querySelector<HTMLElement>(`#${id} [data-sp-cursor]`);
    if (cursor === null) return;
    cursor.dataset.x = String(x);
    cursor.dataset.y = String(y);
    cursor.style.visibility = "visible";
    cursor.style.transform = `translate(${x}px, ${y}px)`;
  }, { id: OVERLAY_ID, x, y });
}

async function clickRipple(page: Page, x: number, y: number, size: number): Promise<void> {
  await page.evaluate(({ id, x, y, size }) => {
    const root = document.getElementById(id);
    if (root === null) return;
    const cursor = root.querySelector<HTMLElement>("[data-sp-cursor]");
    const half = size / 2;
    const ripple = document.createElement("span");
    Object.assign(ripple.style, {
      position: "absolute", left: "0", top: "0",
      width: `${size}px`, height: `${size}px`, marginLeft: `${-half}px`, marginTop: `${-half}px`,
      borderRadius: "50%", border: "2px solid rgba(245, 169, 127, 0.9)", background: "rgba(245, 169, 127, 0.18)",
      pointerEvents: "none", transform: `translate(${x}px, ${y}px) scale(1)`,
    });
    root.insertBefore(ripple, cursor);
    if (typeof ripple.animate !== "function") { ripple.remove(); return; }
    ripple.animate([
      { transform: `translate(${x}px, ${y}px) scale(1)`, opacity: 0.95 },
      { transform: `translate(${x}px, ${y}px) scale(3.2)`, opacity: 0 },
    ], { duration: 420, easing: "ease-out" }).finished.then(() => ripple.remove(), () => ripple.remove());
  }, { id: OVERLAY_ID, x, y, size });
}

/** Start recording `page` to the website asset for `surface` in `scheme`. */
export async function startVideo(page: Page, surface: VideoSurface, scheme: Scheme): Promise<Video> {
  const path = videoPath(surface, scheme);
  const metrics = surface === "mobile" ? MOBILE_METRICS : DESKTOP_METRICS;
  const recordSize = surface === "mobile" ? MOBILE_VIEWPORT : VIEWPORT;
  await mkdir(dirname(path), { recursive: true });
  await initOverlay(page, metrics);
  await page.screencast.start({
    path,
    size: { width: recordSize.width, height: recordSize.height },
    fps: FPS,
    quality: QUALITY,
  });
  return {
    path,
    async caption(text, options): Promise<void> {
      const side = options?.side ?? "left";
      await page.evaluate(({ id, text, side, caption }) => {
        const host = document.querySelector<HTMLElement>(`#${id} [data-sp-caption-host]`);
        if (host === null) return;
        host.replaceChildren();
        const card = document.createElement("div");
        Object.assign(card.style, {
          position: "absolute",
          left: side === "right" ? "auto" : caption.offset,
          right: side === "right" ? caption.offset : "auto",
          bottom: caption.bottom,
          maxWidth: caption.maxWidth,
          display: "flex",
          alignItems: "center",
          gap: caption.gap,
          padding: caption.padding,
          borderRadius: caption.radius,
          background: "rgba(17, 17, 27, 0.82)",
          color: "#f5f2ff",
          fontSize: caption.fontSize,
          fontWeight: "500",
          lineHeight: "1.35",
          letterSpacing: "-0.01em",
          boxShadow: caption.shadow,
          border: "1px solid rgba(255, 255, 255, 0.12)",
          backdropFilter: `blur(${caption.blur})`,
        });
        const dot = document.createElement("span");
        Object.assign(dot.style, {
          width: caption.dot, height: caption.dot, borderRadius: "50%", background: "#f5a97f", flex: "none",
        });
        const label = document.createElement("span");
        label.textContent = text;
        card.append(dot, label);
        host.appendChild(card);
        if (typeof card.animate === "function") {
          card.animate([{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], { duration: 260, easing: "ease-out" });
        }
      }, { id: OVERLAY_ID, text, side, caption: metrics.caption });
    },
    pause(ms: number): Promise<void> {
      return page.waitForTimeout(ms);
    },
    async click(locator: Locator, options = {}): Promise<void> {
      const touch = options.touch ?? metrics.touch;
      await locator.scrollIntoViewIfNeeded();
      const box = await locator.boundingBox();
      if (box === null) throw new Error("click target has no bounding box");
      const x = Math.round(options.at?.x ?? box.x + box.width / 2);
      const y = Math.round(options.at?.y ?? box.y + box.height / 2);
      if (!touch) await moveCursorTo(page, x, y);
      else await hideCursor(page);
      // A tap on a phone within a larger picture needs a larger ripple to be seen.
      const ripple = clickRipple(page, x, y, touch && !metrics.touch ? 36 : metrics.ripple.size);
      await locator.click();
      await ripple;
      if (touch) await page.waitForTimeout(TAP_DELAY_MS);
    },
    async drag(from, to): Promise<void> {
      await moveCursorTo(page, from.x, from.y);
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      const steps = 16;
      for (let index = 1; index <= steps; index++) {
        const t = index / steps;
        const x = Math.round(from.x + (to.x - from.x) * t);
        const y = Math.round(from.y + (to.y - from.y) * t);
        await page.mouse.move(x, y);
        await setCursorPosition(page, x, y);
        await page.waitForTimeout(22);
      }
      await page.mouse.up();
    },
    async endCard(card, holdMs = 3200): Promise<void> {
      await page.evaluate(({ id, card, end }) => {
        const captionHost = document.querySelector<HTMLElement>(`#${id} [data-sp-caption-host]`);
        const cardHost = document.querySelector<HTMLElement>(`#${id} [data-sp-card-host]`);
        const cursor = document.querySelector<HTMLElement>(`#${id} [data-sp-cursor]`);
        if (captionHost === null || cardHost === null) return;
        captionHost.replaceChildren();
        if (cursor !== null) cursor.style.visibility = "hidden";
        cardHost.replaceChildren();
        const panel = document.createElement("div");
        Object.assign(panel.style, {
          position: "absolute", inset: "0", display: "flex", flexDirection: "column", alignItems: "center",
          justifyContent: "center", gap: end.gap, background: "rgba(12, 12, 22, 0.58)", backdropFilter: "blur(7px)",
          color: "#fff", textAlign: "center",
        });
        const title = document.createElement("div");
        Object.assign(title.style, { fontSize: end.title, fontWeight: "700", letterSpacing: "-0.035em", lineHeight: "1" });
        title.textContent = card.title;
        const tagline = document.createElement("div");
        Object.assign(tagline.style, {
          fontSize: end.tagline, fontWeight: "400", color: "rgba(255, 255, 255, 0.86)", letterSpacing: "-0.01em",
        });
        tagline.textContent = card.tagline;
        panel.append(title, tagline);
        if (card.cta) {
          const cta = document.createElement("div");
          Object.assign(cta.style, {
            marginTop: "18px", padding: "10px 22px", borderRadius: "999px", fontSize: "18px", fontWeight: "500",
            background: "rgba(255, 255, 255, 0.14)", border: "1px solid rgba(255, 255, 255, 0.24)",
          });
          cta.textContent = card.cta;
          panel.appendChild(cta);
        }
        cardHost.appendChild(panel);
        if (typeof panel.animate === "function") {
          panel.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, easing: "ease-out" });
        }
      }, { id: OVERLAY_ID, card, end: metrics.end });
      await page.waitForTimeout(holdMs);
    },
    async stop(): Promise<{ path: string; bytes: number }> {
      try {
        await page.screencast.stop();
      } finally {
        await page.evaluate(id => document.getElementById(id)?.remove(), OVERLAY_ID).catch(() => {});
      }
      const info = await stat(path);
      return { path, bytes: info.size };
    },
  };
}

/** Run a video body and stop the recording on every exit path. */
export async function withVideo<T>(
  page: Page,
  surface: VideoSurface,
  scheme: Scheme,
  body: (video: Video) => Promise<T>,
): Promise<{ value: T; clip: { path: string; bytes: number } }> {
  const video = await startVideo(page, surface, scheme);
  let stopped = false;
  try {
    const value = await body(video);
    const clip = await video.stop();
    stopped = true;
    return { value, clip };
  } catch (error) {
    if (!stopped) await video.stop().catch(() => {});
    throw error;
  }
}
