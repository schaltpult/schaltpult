// What a running session load or resume brings into one transcript: the root's
// or a subagent's. A failed load puts the old rows back, and then only the
// messages that are really new may be applied again.

type StagedFrame<T> = { readonly messageId: string | undefined; readonly apply: (target: T) => unknown };

export type ReplayLog<T = void> = {
  /** A frame reached the transcript. */
  track(messageId: string | undefined, apply: (target: T) => unknown): void;
  /** The restore starts: frames from here on are staged. */
  begin(): void;
  /** The transcript starts empty; the replay rebuilds it. */
  forgetMessages(): void;
  /** The restore is over and the transcript stays as it is. */
  end(): void;
  /** The old rows come back. Returns the staged frames to apply again: a failed
   * load cannot tell a replay from the continuation of a known message, so a
   * frame of a known message, or one without an id, is dropped. */
  rollback(discard: boolean): readonly StagedFrame<T>[];
};

export function createReplayLog<T = void>(): ReplayLog<T> {
  let known = new Set<string>();
  let staging: { readonly known: ReadonlySet<string>; readonly frames: StagedFrame<T>[] } | undefined;
  return {
    track(messageId, apply) {
      staging?.frames.push({ messageId, apply });
      if (messageId !== undefined) known.add(messageId);
    },
    begin() { staging = { known: new Set(known), frames: [] }; },
    forgetMessages() { known.clear(); },
    end() { staging = undefined; },
    rollback(discard) {
      if (staging === undefined) return [];
      const { known: before, frames } = staging;
      staging = undefined;
      const fresh = discard ? [] : frames.filter(({ messageId }) => messageId !== undefined && !before.has(messageId));
      known = new Set(before);
      for (const { messageId } of fresh) known.add(messageId!);
      return fresh;
    },
  };
}
