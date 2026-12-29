import type { Page } from "@playwright/test";

export type WireFrame = { command?: string; t?: string; [key: string]: unknown };

/** Every JSON frame this page sends, appended to `frames`. Install BEFORE the navigation. */
export function collectSentFrames<T extends Record<string, unknown> = WireFrame>(page: Page, frames: T[] = []): T[] {
  page.on("websocket", ws => {
    ws.on("framesent", event => {
      const payload = (event as unknown as { payload: string }).payload;
      try { frames.push(JSON.parse(payload) as T); } catch { /* non-JSON */ }
    });
  });
  return frames;
}

/** Every JSON frame this page sends. Install BEFORE the navigation. */
export function sentFrames<T extends Record<string, unknown> = WireFrame>(page: Page): T[] {
  return collectSentFrames<T>(page);
}

/** Every JSON frame this page receives. Install BEFORE the navigation.
 *  `binary` also parses non-string payloads (via `toString()`); by default
 *  only string payloads are read. */
export function receivedFrames<T extends Record<string, unknown> = WireFrame>(page: Page, options: { binary?: boolean } = {}): T[] {
  const frames: T[] = [];
  page.on("websocket", ws => {
    ws.on("framereceived", event => {
      const payload = (event as unknown as { payload: string | Buffer }).payload;
      if (options.binary === true) {
        try { frames.push(JSON.parse(payload.toString()) as T); } catch { /* non-JSON */ }
        return;
      }
      if (typeof payload !== "string") return;
      try { frames.push(JSON.parse(payload) as T); } catch { /* non-JSON frame */ }
    });
  });
  return frames;
}

/** Forward the page's stream to the real server, rewriting the `projectId` of
 *  every outgoing `command` frame to `projectId` (a forged claim). Everything
 *  else, including non-JSON frames, is forwarded verbatim. */
export async function forgeProjectClaim(page: Page, command: string, projectId: string): Promise<void> {
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    const server = ws.connectToServer();
    ws.onMessage(message => {
      const text = typeof message === "string" ? message : message.toString("utf8");
      let outgoing = text;
      try {
        const frame = JSON.parse(text) as Record<string, unknown> | null;
        if (frame !== null && typeof frame === "object" && frame.command === command) {
          frame.projectId = projectId;
          outgoing = JSON.stringify(frame);
        }
      } catch { /* non-JSON frames are forwarded verbatim */ }
      server.send(outgoing);
    });
  });
}

/** Wire commands sent since an index (JSON envelopes only). */
export function commandsSince(frames: WireFrame[], from: number): string[] {
  return frames.slice(from)
    .map(frame => frame.command)
    .filter((command): command is string => typeof command === "string");
}

export function chatOrAuthFrames(commands: readonly string[]): string[] {
  return commands.filter(command => command.startsWith("chat/") || command.startsWith("consent/") || command.startsWith("auth/"));
}
