/** Poll (every 25 ms) until at least `minCount` marker lines start with `prefix`. */
export async function waitForMarkerCount(
  markerLines: () => Promise<string[]>,
  prefix: string,
  minCount: number,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await markerLines()).filter(line => line.startsWith(prefix)).length >= minCount) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(`marker ${prefix} x${minCount} never appeared`);
}
