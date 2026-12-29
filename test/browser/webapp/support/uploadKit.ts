// The attachment surface's locator vocabulary, file picker, paste gestures
// and `prompt-blocks` marker parser shared by the upload specs.
import { expect, type Page } from "@playwright/test";

/** A 1×1 transparent PNG, hex-encoded, for real-byte paste tests. */
export const PNG_1X1_HEX =
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489" +
  "0000000d4944415478da63fcffff3f0000050002ff9c0f3f0000000049454e44ae426082";

export const attach = (page: Page) => page.locator("[data-role='composer-attach']");
export const fileInput = (page: Page) => page.locator("[data-role='composer-file-input']");
export const chips = (page: Page) => page.locator("[data-role='attachment-row'] .attachment-chip");
export const fileNote = (page: Page) => page.locator("[data-role='composer-file-note']");

export type PickOptions = {
  name?: string;
  body?: string | Buffer;
  mimeType?: string;
  /** Wait until one chip is rendered (default true). */
  waitForChips?: boolean;
};

/** Pick one local file through the composer's hidden input. */
export async function pick(page: Page, options: PickOptions = {}): Promise<void> {
  await fileInput(page).setInputFiles({
    name: options.name ?? "notes.txt",
    mimeType: options.mimeType ?? "text/plain",
    buffer: Buffer.from(options.body ?? ""),
  });
  if (options.waitForChips !== false) await expect(chips(page)).toHaveCount(1, { timeout: 30_000 });
}

/** Every `prompt-blocks` marker payload, in order. */
export function promptBlocks(lines: readonly string[]): Array<Array<Record<string, unknown>>> {
  return lines
    .filter(line => line.startsWith("prompt-blocks "))
    .map(line => JSON.parse(line.slice("prompt-blocks ".length)) as Array<Record<string, unknown>>);
}

/** The blocks of the newest prompt since `from` (undefined when none arrived). */
export function sendBlocks(lines: readonly string[], from = 0): Array<Record<string, unknown>> | undefined {
  return promptBlocks(lines.slice(from)).at(-1);
}

async function dispatchPaste(page: Page, kind: "png" | "uri" | "text", value: string, mime: string): Promise<void> {
  await page.evaluate(({ kind, value, mime }) => {
    const dt = new DataTransfer();
    if (kind === "png") {
      const raw = Uint8Array.from(value.match(/../g)!, pair => Number.parseInt(pair, 16));
      dt.items.add(new File([raw], "pasted.png", { type: mime }));
    } else if (kind === "uri") {
      dt.setData("text/uri-list", value);
      dt.setData("text/plain", value);
    } else {
      dt.setData("text/plain", value);
    }
    const target = document.querySelector("textarea[data-role='composer-input']") as HTMLTextAreaElement | null;
    if (target === null) throw new Error("composer textarea missing");
    target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, { kind, value, mime });
}

/** Dispatch a clipboard paste carrying a PNG File. */
export function pastePng(page: Page, bytesHex = PNG_1X1_HEX, mime = "image/png"): Promise<void> {
  return dispatchPaste(page, "png", bytesHex, mime);
}

/** Dispatch a clipboard paste carrying plain prose. */
export function pasteText(page: Page, text: string): Promise<void> {
  return dispatchPaste(page, "text", text, "text/plain");
}

/** Dispatch a clipboard paste carrying a `text/uri-list` entry. */
export function pasteUri(page: Page, uri: string): Promise<void> {
  return dispatchPaste(page, "uri", uri, "text/plain");
}
