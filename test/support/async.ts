/** Cancellable wait bounds shared by server/browser helpers. */

const TIMED_OUT = Symbol("timed-out");

/** Races `promise` against a cancellable bound; `undefined` means the bound won. */
export async function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<typeof TIMED_OUT>(resolve => { timer = setTimeout(() => resolve(TIMED_OUT), ms); });
  try {
    const result = await Promise.race([promise, expired]);
    return result === TIMED_OUT ? undefined : result;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Races `promise` against a cancellable bound; true when the bound won. */
export async function boundedWait(promise: Promise<unknown>, ms: number): Promise<boolean> {
  return (await within(promise.then(() => true as const), ms)) === undefined;
}
