// Shared browser-harness predicates and polling for built-renderer specs.
import { expect, type Page } from "@playwright/test";

/** A renderer-shaped object with captured uncaught page errors. */
export interface PageErrorSource {
  pageErrors(): string[];
  sent(): Promise<Record<string, unknown>[]>;
}

/** Assert the page raised no uncaught errors. */
export function expectNoPageErrors(r: Pick<PageErrorSource, "pageErrors">): void {
  expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
}

export interface PageOverflow {
  horizontal: number;
  vertical: number;
}

/** Document scroll overflow beyond the viewport. */
export function pageOverflow(page: Page): Promise<PageOverflow> {
  return page.evaluate(() => {
    const d = document.documentElement;
    return { horizontal: d.scrollWidth - d.clientWidth, vertical: d.scrollHeight - d.clientHeight };
  });
}

/** Assert the document does not scroll horizontally. */
export async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const over = await pageOverflow(page);
  expect(over.horizontal, "no page-level horizontal overflow").toBeLessThanOrEqual(1);
}

/** Assert the document scrolls neither horizontally nor vertically. */
export async function expectNoPageOverflow(page: Page): Promise<void> {
  const over = await pageOverflow(page);
  expect(over.horizontal, "no page-level horizontal overflow").toBeLessThanOrEqual(1);
  expect(over.vertical, "no page-level vertical overflow").toBeLessThanOrEqual(1);
}

const OVERVIEW_READY_INTENTS = ["overview/ready", "overview/local-ui"] as const;

/** Command intents the renderer posted, excluding ready/local-UI chatter. */
export async function visibleIntents(
  r: Pick<PageErrorSource, "sent">,
  ignored: readonly string[] = OVERVIEW_READY_INTENTS,
): Promise<Record<string, unknown>[]> {
  return (await r.sent()).filter((m) => typeof m.command === "string" && !ignored.includes(m.command));
}

/** Poll until a posted message matching `pred` appears; failure dumps what was sent. */
export async function waitForSentMessage(
  r: Pick<PageErrorSource, "sent">,
  pred: (m: Record<string, unknown>) => boolean,
  opts: { timeout?: number } = {},
): Promise<Record<string, unknown>> {
  const timeout = opts.timeout ?? 10_000;
  let observed: Record<string, unknown>[] = [];
  try {
    await expect.poll(async () => {
      observed = await r.sent();
      return observed.some(pred);
    }, { timeout, message: "waiting for a renderer message" }).toBe(true);
  } catch (error) {
    throw new Error(`timed out waiting for renderer message; sent: ${JSON.stringify(observed)}`, { cause: error });
  }
  return (await r.sent()).find(pred)!;
}
