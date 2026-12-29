// Clipboard/paste fixtures for composer and image specs: real synthetic paste
// events dispatched inside the page against the production renderer. Every
// helper resolves only after the renderer had its turn: synchronous handlers
// finish inside dispatchEvent; async arrayBuffer/getAsString callbacks and any
// rAF-scheduled DOM follow-up are drained before the helper resolves, so a
// negative assertion needs no wall-clock sleep.
import type { Locator } from "@playwright/test";
import { PNG_1X1_B64 } from "../../support/png.js";

/** Real-encoder 1×1 PNG shared with the paste/attachment suites. */
export const TINY_PNG_B64 = PNG_1X1_B64;
/** Minimal valid 1×1 GIF for motion/gif tests. */
export const TINY_GIF_B64 = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
/** 70-byte 1×1 PNG whose byte size is part of the image metadata fixtures. */
export const PNG_70_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

export interface PastedFlavor {
  type: string;
  payload: string;
}

export interface PasteOptions {
  b64?: string;
  name?: string;
  mime?: string;
  uriList?: string;
  delayMs?: number;
}

/** Drain the page's microtasks, one task turn and one paint after a paste. */
async function settlePaste(input: Locator): Promise<void> {
  await input.evaluate(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  });
}

/** Dispatch a paste whose clipboardData is a DataTransfer holding one image File. */
export async function pasteImageFile(input: Locator, opts: PasteOptions = {}): Promise<boolean> {
  const prevented = await input.evaluate((el, args) => {
    const { b64, name, mime, uriList } = args;
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], name, { type: mime }));
    if (uriList !== undefined) dt.setData("text/uri-list", uriList);
    const ev = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "clipboardData", { value: dt });
    el.dispatchEvent(ev);
    return ev.defaultPrevented;
  }, {
    b64: opts.b64 ?? TINY_PNG_B64,
    name: opts.name ?? "image.png",
    mime: opts.mime ?? "image/png",
    uriList: opts.uriList,
  });
  await settlePaste(input);
  return prevented;
}

/** ClipboardData with only `files` populated (items empty). */
export async function pasteFilesFallback(input: Locator, opts: PasteOptions = {}): Promise<boolean> {
  const prevented = await input.evaluate((el, args) => {
    const bytes = Uint8Array.from(atob(args.b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], args.name, { type: args.mime }));
    const ev = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "clipboardData", { value: { items: [], files: dt.files } });
    el.dispatchEvent(ev);
    return ev.defaultPrevented;
  }, { b64: opts.b64 ?? TINY_PNG_B64, name: opts.name ?? "image.png", mime: opts.mime ?? "image/png" });
  await settlePaste(input);
  return prevented;
}

/** A file-kind item whose getAsFile() returns null (optionally with a files fallback). */
export async function pasteNullGetAsFile(input: Locator, opts: { withFiles?: boolean } & PasteOptions = {}): Promise<boolean> {
  const prevented = await input.evaluate((el, args) => {
    const dt = new DataTransfer();
    if (args.withFiles) {
      const bytes = Uint8Array.from(atob(args.b64), (c) => c.charCodeAt(0));
      dt.items.add(new File([bytes], args.name, { type: args.mime }));
    }
    const items = [{ kind: "file", type: args.mime, getAsFile: () => null }];
    const ev = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "clipboardData", { value: { items, files: args.withFiles ? dt.files : [] } });
    el.dispatchEvent(ev);
    return ev.defaultPrevented;
  }, { withFiles: opts.withFiles === true, b64: opts.b64 ?? TINY_PNG_B64, name: opts.name ?? "image.png", mime: opts.mime ?? "image/png" });
  await settlePaste(input);
  return prevented;
}

/** File-kind item whose arrayBuffer() rejects. */
export async function pasteBrokenRead(input: Locator): Promise<boolean> {
  const prevented = await input.evaluate(async (el) => {
    const file = {
      name: "image.png", size: 70, type: "image/png",
      arrayBuffer: () => Promise.reject(new Error("read failed")),
    };
    const items = [{ kind: "file", type: "image/png", getAsFile: () => file }];
    const ev = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "clipboardData", { value: { items, files: [] } });
    el.dispatchEvent(ev);
    await Promise.resolve();
    await Promise.resolve();
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    return ev.defaultPrevented;
  });
  await settlePaste(input);
  return prevented;
}

/** A real 8 MiB+ image File whose bytes are never read (early size drop). */
export async function pasteOversizeBytes(input: Locator): Promise<boolean> {
  const prevented = await input.evaluate((el) => {
    const bytes = new Uint8Array(8 * 1024 * 1024 + 1);
    bytes[0] = 0x89; bytes[1] = 0x50; // PNG magic — only size differs
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], "image.png", { type: "image/png" }));
    const ev = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "clipboardData", { value: dt });
    el.dispatchEvent(ev);
    return ev.defaultPrevented;
  });
  return prevented;
}

/** One file-kind item far above the image size limit. */
export async function pasteOversize(input: Locator): Promise<boolean> {
  const prevented = await input.evaluate((el) => {
    const file = { name: "huge.png", size: 8 * 1024 * 1024 + 1, type: "image/png", arrayBuffer: async () => new ArrayBuffer(4) };
    const items = [{ kind: "file", type: "image/png", getAsFile: () => file }];
    const ev = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "clipboardData", { value: { items, files: [] } });
    el.dispatchEvent(ev);
    return ev.defaultPrevented;
  });
  return prevented;
}

/** One asynchronous string flavor (`text/html`, `text/uri-list`, `text/plain`). */
export function pasteStringFlavor(input: Locator, type: string, payload: string, opts: { delayMs?: number } = {}): Promise<boolean> {
  return pasteStringFlavors(input, [{ type, payload }], opts);
}

/** Several asynchronous string flavors on one clipboardData. Resolves after
 *  every requested getAsString callback (including chained fall-through
 *  requests) has been delivered and the paste settled. */
export async function pasteStringFlavors(input: Locator, flavors: readonly PastedFlavor[], opts: { delayMs?: number } = {}): Promise<boolean> {
  const prevented = await input.evaluate(async (el, args) => {
    let requested = 0;
    let delivered = 0;
    const waiters: (() => void)[] = [];
    const check = (): void => {
      if (delivered >= requested) for (const wake of waiters.splice(0)) wake();
    };
    const items = args.flavors.map((f) => ({
      kind: "string",
      type: f.type,
      getAsString: (cb: (s: string) => void) => {
        requested += 1;
        setTimeout(() => {
          try { cb(f.payload); } finally { delivered += 1; check(); }
        }, args.delayMs);
      },
    }));
    const ev = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "clipboardData", { value: { items, files: [] } });
    el.dispatchEvent(ev);
    for (;;) {
      await Promise.resolve();
      if (delivered >= requested) break;
      await new Promise<void>(resolve => { waiters.push(resolve); });
    }
    return ev.defaultPrevented;
  }, { flavors: [...flavors], delayMs: opts.delayMs ?? 10 });
  await settlePaste(input);
  return prevented;
}

/** An html flavor carrying a data-URI image (async getAsString). */
export function pasteHtmlImage(input: Locator, b64: string = TINY_PNG_B64): Promise<boolean> {
  return pasteStringFlavor(input, "text/html", `<img src="data:image/png;base64,${b64}">`);
}

/** A plain text-only DataTransfer paste. */
export async function pasteTextOnly(input: Locator, text: string): Promise<boolean> {
  const prevented = await input.evaluate((el, payload) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", payload);
    const ev = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "clipboardData", { value: dt });
    el.dispatchEvent(ev);
    return ev.defaultPrevented;
  }, text);
  await settlePaste(input);
  return prevented;
}

/**
 * Start a file-kind paste whose arrayBuffer() stays pending; resolve or reject
 * it with `settleDeferredRead`.
 */
export function pasteDeferredRead(input: Locator): Promise<boolean> {
  return input.evaluate((el) => {
    const file = {
      name: "slow.png",
      size: 70,
      type: "image/png",
      arrayBuffer: () => new Promise<ArrayBuffer>((resolve, reject) => {
        const w = window as unknown as Record<string, unknown>;
        w.__resolveRead = resolve;
        w.__rejectRead = reject;
      }),
    };
    const ev = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "clipboardData", {
      value: { items: [{ kind: "file", type: "image/png", getAsFile: () => file }], files: [] },
    });
    el.dispatchEvent(ev);
    return ev.defaultPrevented;
  });
}

/** Settle the pending read started by `pasteDeferredRead`, then let the
 *  handler's then/catch reaction run. */
export async function settleDeferredRead(input: Locator, mode: "resolve" | "reject"): Promise<void> {
  await input.evaluate(async (_el, which) => {
    const w = window as unknown as Record<string, unknown>;
    if (which === "resolve") (w.__resolveRead as (b: ArrayBuffer) => void)(new ArrayBuffer(8));
    else (w.__rejectRead as (e: Error) => void)(new Error("read failed"));
    await Promise.resolve();
    await Promise.resolve();
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  }, mode);
  await settlePaste(input);
}

export type DeferredFlavorShape = "uri" | "html" | "html-fallback";

/** Start a paste whose string flavor callbacks are held in window globals. */
export function pasteDeferredString(input: Locator, shape: DeferredFlavorShape): Promise<boolean> {
  return input.evaluate((el, which) => {
    const items = which === "uri"
      ? [{ kind: "string", type: "text/uri-list", getAsString: (cb: (s: string) => void) => {
          (window as unknown as Record<string, unknown>).__deliver = cb;
        } }]
      : [
          { kind: "string", type: "text/html", getAsString: (cb: (s: string) => void) => {
            (window as unknown as Record<string, unknown>).__deliverHtml = cb;
          } },
          ...(which === "html-fallback"
            ? [{ kind: "string", type: "text/plain", getAsString: (cb: (s: string) => void) => {
                (window as unknown as Record<string, unknown>).__deliverPlain = cb;
              } }]
            : []),
        ];
    const ev = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "clipboardData", { value: { items, files: [] } });
    el.dispatchEvent(ev);
    return ev.defaultPrevented;
  }, shape);
}

/** Deliver the deferred string flavor started by `pasteDeferredString`. */
export async function settleDeferredString(input: Locator, shape: DeferredFlavorShape, b64: string = TINY_PNG_B64): Promise<void> {
  await input.evaluate(async (_el, args) => {
    const w = window as unknown as Record<string, unknown>;
    if (args.shape === "uri") {
      (w.__deliver as (s: string) => void)("file:///home/u/pics/cat.png");
    } else {
      (w.__deliverHtml as (s: string) => void)(
        args.shape === "html" ? `<img src="data:image/png;base64,${args.b64}">` : "<p>no image here</p>",
      );
    }
    await Promise.resolve();
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  }, { shape, b64 });
  await settlePaste(input);
}
