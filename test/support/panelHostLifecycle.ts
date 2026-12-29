// Automatic host-panel teardown for mocha runs. `loadHostPanel` registers each
// created host here; the root `afterEach` in panelHostHooks disposes its
// registry chats and the host subscriptions even when a test throws before its
// own cleanup. Tracking stays inert outside mocha (Playwright specs load the
// harness directly and own their teardown).

type HostDisposer = () => Promise<void>;

const live = new Set<HostDisposer>();
let hooksEnabled = false;

/** Called by panelHostHooks when loaded through mocha's require config. */
export function enableTrackedHosts(): void {
  hooksEnabled = true;
}

/** Register a created host's disposer (no-op outside mocha). */
export function trackHost(dispose: HostDisposer): void {
  if (hooksEnabled || typeof (globalThis as { afterEach?: unknown }).afterEach === "function") live.add(dispose);
}

/** Dispose every tracked host, even if one rejects; clears the registry. */
export async function disposeTrackedHosts(): Promise<void> {
  const disposers = [...live];
  live.clear();
  const results = await Promise.allSettled(disposers.map((dispose) => dispose()));
  const failed = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
  if (failed !== undefined) throw failed.reason;
}
