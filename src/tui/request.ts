// Answers that arrive later on frames: each request waits under a key, and a
// matching frame settles every waiter it answers.

export type AnswerQueue<Request, Answer, Frame> = {
  /** Resolves with the answer, or undefined when no answer will come. */
  ask(request: Request): Promise<Answer | undefined>;
  /** Settle the waiters a frame answers. */
  settle(frame: Frame): void;
  /** The connection ended: every waiter gets undefined. */
  close(): void;
};

export type AnswerQueueOptions<Request, Answer, Frame> = {
  keyOf(request: Request): string;
  send(request: Request): void;
  /** The keys a frame answers and the value it carries; undefined: none. */
  answerOf(frame: Frame): { where(key: string): boolean; value: Answer } | undefined;
  /** Waiters with the same key share one request and one answer. */
  share?: boolean;
};

type Waiter<Answer> = {
  readonly key: string;
  readonly promise: Promise<Answer | undefined>;
  resolve(answer: Answer | undefined): void;
};

export function createAnswerQueue<Request, Answer, Frame>(
  options: AnswerQueueOptions<Request, Answer, Frame>,
): AnswerQueue<Request, Answer, Frame> {
  const waiters: Waiter<Answer>[] = [];

  function ask(request: Request): Promise<Answer | undefined> {
    const key = options.keyOf(request);
    if (options.share === true) {
      const shared = waiters.find(waiter => waiter.key === key);
      if (shared !== undefined) return shared.promise;
    }
    let resolve: (answer: Answer | undefined) => void = () => {};
    const promise = new Promise<Answer | undefined>(done => { resolve = done; });
    waiters.push({ key, promise, resolve });
    options.send(request);
    return promise;
  }

  function settle(frame: Frame): void {
    const answer = options.answerOf(frame);
    if (answer === undefined) return;
    for (let at = waiters.length - 1; at >= 0; at--) {
      const waiter = waiters[at]!;
      if (!answer.where(waiter.key)) continue;
      waiters.splice(at, 1);
      waiter.resolve(answer.value);
    }
  }

  function close(): void {
    for (const waiter of waiters.splice(0)) waiter.resolve(undefined);
  }

  return { ask, settle, close };
}
