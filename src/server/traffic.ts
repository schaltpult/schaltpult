// The standalone, explicitly-enabled traffic inspector.
// One bounded ring per project; capture defaults off on every server start and
// is never persisted. A line is rendered and redacted at capture time through
// the unchanged VSIX contract, so the ring never holds a raw frame. Lines
// within MAX_TRAFFIC_LINE_CHARS are byte-identical to VSIX output; oversized
// lines are bounded for retention safety (G-PARITY holds within the bound).
// Only the owning project may read its ring (the channel revalidates the
// bound project).

import {
  oneLine,
  renderTrafficLine,
  trafficFrameKind,
  type TrafficDirection,
} from "../util/logging.js";
import type { Log } from "../util/log.js";
import { createWireTrace } from "../util/wireTrace.js";

export type TrafficClass = "request" | "response" | "notification" | "raw";

export type TrafficLine = {
  seq: number;
  at: string;
  connection: "chat" | "discovery";
  chatId?: string;
  generation?: number;
  agentName?: string;
  operationId?: string;
  /** Transport direction, kept separately: RAW text omits the direction. */
  direction: TrafficDirection;
  class: TrafficClass;
  /** Host-rendered, already-redacted line; the renderer adds nothing. */
  text: string;
};

export type TrafficSnapshot = {
  projectId: string;
  enabled: boolean;
  lines: TrafficLine[];
  /** How many oldest lines this project's ring dropped. */
  dropped: number;
};

export type TrafficConnectionScope =
  | { kind: "chat"; chatId: string; generation: number }
  | { kind: "discovery"; agentName: string; operationId: string };

export type TrafficTap = (direction: TrafficDirection, frame: string) => void;

export type TrafficStore = {
  /** Undefined = this project never produced a ring (no data to leak). */
  read(projectId: string): TrafficSnapshot | undefined;
  setEnabled(projectId: string, enabled: boolean): TrafficSnapshot;
  /** Removes retained lines; never changes `enabled`. */
  clear(projectId: string): TrafficSnapshot;
  tapFor(projectId: string, scope: TrafficConnectionScope): TrafficTap;
  projects(): number;
};

export const DEFAULT_TRAFFIC_LIMIT = 200;
/** Per-line bound: one frame is agent-controlled and the transport does not
 * cap frame size, so a single multi-megabyte frame must not be stored whole. */
export const MAX_TRAFFIC_LINE_CHARS = 64 * 1024;

type Ring = { enabled: boolean; lines: TrafficLine[]; dropped: number; seq: number };

export function createTrafficStore(opts: {
  limit?: number;
  now?: () => Date;
  /** Receives the content-free debug trace of every connection, capture on or off. */
  log?: Log;
} = {}): TrafficStore {
  const limit = opts.limit ?? DEFAULT_TRAFFIC_LIMIT;
  const now = opts.now ?? (() => new Date());
  const rings = new Map<string, Ring>();

  const ringFor = (projectId: string): Ring => {
    let ring = rings.get(projectId);
    if (ring === undefined) {
      ring = { enabled: false, lines: [], dropped: 0, seq: 0 };
      rings.set(projectId, ring);
    }
    return ring;
  };

  const snapshot = (projectId: string, ring: Ring): TrafficSnapshot => ({
    projectId,
    enabled: ring.enabled,
    // Copies: a repeated read never mutates stored lines.
    lines: ring.lines.map(line => ({ ...line })),
    dropped: ring.dropped,
  });

  const empty = (projectId: string): TrafficSnapshot => ({ projectId, enabled: false, lines: [], dropped: 0 });

  return {
    read(projectId) {
      const ring = rings.get(projectId);
      return ring === undefined ? undefined : snapshot(projectId, ring);
    },
    setEnabled(projectId, enabled) {
      const ring = ringFor(projectId);
      ring.enabled = enabled;
      return snapshot(projectId, ring);
    },
    clear(projectId) {
      const ring = rings.get(projectId);
      if (ring === undefined) return empty(projectId);
      ring.lines = [];
      ring.dropped = 0;
      return snapshot(projectId, ring);
    },
    tapFor(projectId, scope) {
      const ring = ringFor(projectId);
      const prefix = scope.kind === "chat"
        ? `[chat=${scope.chatId} generation=${scope.generation}]`
        : `[discovery agent=${oneLine(scope.agentName)} op=${scope.operationId}]`;
      const trace = opts.log === undefined ? undefined : createWireTrace(opts.log, prefix);
      return (direction, frame) => {
        trace?.(direction, frame);
        // Zero per-frame work while capture is off: no classification and no
        // redaction may run.
        if (!ring.enabled) return;
        const rendered = renderTrafficLine(prefix, direction, frame);
        const line: TrafficLine = {
          seq: ++ring.seq,
          at: now().toISOString(),
          connection: scope.kind,
          ...(scope.kind === "chat"
            ? { chatId: scope.chatId, generation: scope.generation }
            : { agentName: scope.agentName, operationId: scope.operationId }),
          direction,
          class: trafficFrameKind(frame),
          // Same bytes as the VSIX traffic channel within MAX_TRAFFIC_LINE_CHARS
          // (G-PARITY); longer lines are truncated with an explicit suffix.
          text: rendered.length <= MAX_TRAFFIC_LINE_CHARS
            ? rendered
            : `${rendered.slice(0, MAX_TRAFFIC_LINE_CHARS)}…[${rendered.length - MAX_TRAFFIC_LINE_CHARS} chars omitted]`,
        };
        ring.lines.push(line);
        while (ring.lines.length > limit) {
          ring.lines.shift();
          ring.dropped++;
        }
      };
    },
    projects: () => rings.size,
  };
}
