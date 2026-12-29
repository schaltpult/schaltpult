// Shared lifetime guard for child-mode fixture agents. A closed or errored
// transport is the only signal that the server which owned the agent is gone;
// a pending timer or a gated prompt must not outlive it (AGENTS.md: mocha runs
// without exit, so a surviving fixture process hangs the whole run).

/** Wire the process's transport-close signals to process.exit(0); returns the
 *  abort signal that fires if the transport closes first. */
export function installTransportLifetime(
  mark: (line: string) => void = () => {},
  options: { stdout?: boolean } = {},
): AbortSignal {
  const closed = new AbortController();
  const onClosed = (): void => { closed.abort(); };
  process.stdin.once("end", onClosed);
  process.stdin.once("close", onClosed);
  process.stdin.once("error", onClosed);
  if (options.stdout !== false) process.stdout.once("error", onClosed);
  process.once("disconnect", onClosed);
  closed.signal.addEventListener("abort", () => {
    try { mark("transport-closed"); } catch { /* markers are best-effort evidence */ }
    process.exit(0);
  }, { once: true });
  return closed.signal;
}
