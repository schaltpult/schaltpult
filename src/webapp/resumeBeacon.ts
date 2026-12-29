// The unload mark that makes this tab's context resumable. sendBeacon survives
// the unload; a refused beacon falls back to a keepalive fetch. Never carries
// draft or form text.

export const RESUME_BEACON_PATH = "/api/tab/pagehide";

/** Name this document's connection so a late beacon cannot mark a context that
 * a newer owner already holds. */
export function resumeBeaconBody(projectId: string, token: string, tabId: string | undefined): string {
  return JSON.stringify({
    projectId,
    token,
    ...(tabId === undefined ? {} : { tabId }),
  });
}

export type ResumeBeaconTransport = {
  readonly sendBeacon: (url: string, data: Blob) => boolean;
  readonly fetch: (url: string, init: RequestInit) => unknown;
};

export function sendResumeBeacon(body: string, transport: ResumeBeaconTransport): void {
  try {
    if (transport.sendBeacon(RESUME_BEACON_PATH, new Blob([body], { type: "application/json" }))) return;
  } catch { /* fall through to the keepalive request */ }
  try {
    void transport.fetch(RESUME_BEACON_PATH, {
      method: "POST",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body,
    });
  } catch { /* the page is going away; the beacon is best effort */ }
}
