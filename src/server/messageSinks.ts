// One project-message-sink policy for the connection and the handlers: missing
// message host or project yields no sink; otherwise the project's center is
// wrapped as a `StatusSink`. `existing` additionally requires the project
// runtime to be open, so a forged project id never creates a center.

import { hostStatusSink, type StatusSink } from "../messages/deliveryMessages.js";
import type { MessageCenter } from "../messages/messageCenter.js";
import type { ProjectMessageCenters } from "./messageCenters.js";
import type { ProjectRuntimes } from "./projects.js";

export type MessageSinkOptions = { readonly existing?: boolean };

export function resolveMessageSink(
  messages: ProjectMessageCenters | undefined,
  projects: Pick<ProjectRuntimes, "get">,
  projectId: string | undefined,
  options?: MessageSinkOptions,
): StatusSink | undefined {
  if (projectId === undefined || messages === undefined) return undefined;
  if (options?.existing === true && projects.get(projectId) === undefined) return undefined;
  return hostStatusSink(messages.forProject(projectId));
}

/** Wrap an already-resolved center, keeping the undefined arm in one place. */
export function statusSinkOf(center: Pick<MessageCenter, "raise" | "clear"> | undefined): StatusSink | undefined {
  return center === undefined ? undefined : hostStatusSink(center);
}
