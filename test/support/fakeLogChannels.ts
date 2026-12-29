// In-memory log channels for the traffic/logging suites: one shared clock and
// recorder so the tests never roll their own createLogChannels wiring.

import { createLogChannels, type LogChannel, type LogChannels } from "../../src/util/logging.js";
import type { LogLevel } from "../../src/util/log.js";
import { FIXED_STAMP } from "./manualClock.js";

/** The fixed instant the logging fixtures use for every line. */
export const LOG_NOW = new Date(FIXED_STAMP);

export type FakeLogChannel = LogChannel & {
  lines: string[];
  shown: number;
  showArgs: Array<boolean | undefined>;
};

/** One in-memory channel; `show` is omitted when `omitShow` is set. */
export function fakeLogChannel(options: { omitShow?: boolean } = {}): FakeLogChannel {
  const lines: string[] = [];
  const ch: FakeLogChannel = {
    lines,
    shown: 0,
    showArgs: [],
    appendLine: (line: string) => { lines.push(line); },
  };
  if (options.omitShow !== true) {
    ch.show = (preserveFocus?: boolean) => {
      ch.shown += 1;
      ch.showArgs.push(preserveFocus);
    };
  }
  return ch;
}

export type FakeLogChannels = {
  channels: LogChannels;
  /** Created channel names, in creation order. */
  created: string[];
  /** Channels by name. */
  byName: Map<string, FakeLogChannel>;
  /** Line lists by channel name. */
  lines: Map<string, string[]>;
};

/** The shared in-memory channels factory over a fixed clock. */
export function fakeLogChannels(options: {
  logTraffic: boolean;
  logLevel?: LogLevel;
  omitShow?: boolean;
}): FakeLogChannels {
  const created: string[] = [];
  const byName = new Map<string, FakeLogChannel>();
  const lines = new Map<string, string[]>();
  const channels = createLogChannels({
    createChannel: (name) => {
      created.push(name);
      const ch = fakeLogChannel({ omitShow: options.omitShow });
      byName.set(name, ch);
      lines.set(name, ch.lines);
      return ch;
    },
    logTraffic: options.logTraffic,
    logLevel: options.logLevel ?? "info",
    now: () => new Date(LOG_NOW),
  });
  return { channels, created, byName, lines };
}
