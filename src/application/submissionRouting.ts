// One host-neutral queue-vs-send decision for both submission hosts.

import type { ChatAggregate } from "../chat/chatTypes.js";
import type { ProtocolVersion } from "../domain/agentProtocol.js";
import type { SubmissionMode } from "../wire/protocol.js";

/** `later`: the message has a time of its own. */
export type SubmissionRoute = "queue" | "send" | "next" | "later";

export type SubmissionRouteInput = {
  /** Host truth: an active turn, in-flight request, or waiting/next rows. */
  busyForSend: boolean;
  /** Host owns the queue/failed-work path; without it busy was refused already. */
  queueAvailable: boolean;
  /** Explicit submission mode; queue is the default. */
  mode?: SubmissionMode;
  /** Negotiated ACP version; undefined = not yet known (v1 behavior). */
  protocolVersion?: ProtocolVersion;
  /** A request holds the operation slot (in-flight session/prompt/first send). */
  requestInFlight?: boolean;
};

/** Queue submissions never overtake waiting work; idle sends take the direct
 * path. Send-now bypasses the FIFO: on v2 it sends directly unless a request is
 * in flight (then a next row); on v1/unknown while busy it is a queue
 * submission. */
export function routeSubmission({
  busyForSend,
  queueAvailable,
  mode = "queue",
  protocolVersion,
  requestInFlight = false,
}: SubmissionRouteInput): SubmissionRoute {
  switch (mode) {
    case "queue":
      return queueAvailable && busyForSend ? "queue" : "send";
    case "send-now":
      if (protocolVersion !== 2) {
        return queueAvailable && busyForSend ? "queue" : "send";
      }
      if (requestInFlight) return queueAvailable ? "next" : "send";
      return "send";
  }
}

/** The mode stored on an acceptance record after routing (v1 busy downgrades). */
export function recordedSubmissionMode(
  requested: SubmissionMode,
  route: SubmissionRoute,
): SubmissionMode {
  return route === "queue" ? "queue" : requested;
}

export type ChatSubmissionTarget = Pick<
  ChatAggregate,
  "busyForSend" | "protocolVersion" | "requestInFlight"
>;

/** One host-neutral route decision from a live chat: the callers supply the
 * explicit mode and whether the host owns the queue/failed-work path. */
export function routeChatSubmission(
  chat: ChatSubmissionTarget,
  options: { mode?: SubmissionMode; queueAvailable: boolean },
): SubmissionRoute {
  return routeSubmission({
    busyForSend: chat.busyForSend(),
    protocolVersion: chat.protocolVersion(),
    requestInFlight: typeof chat.requestInFlight === "function" ? chat.requestInFlight() : false,
    queueAvailable: options.queueAvailable,
    mode: options.mode,
  });
}
