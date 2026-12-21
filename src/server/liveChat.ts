import type { ChatAggregate } from "../chat/chatTypes.js";
import type { ProjectRuntimes } from "./projects.js";

/** The live chat aggregate of one project, or `undefined` when the project, its
 * application or the chat is gone. Call sites keep their own "unknown chat" log. */
export function liveChat(projects: Pick<ProjectRuntimes, "get">, projectId: string, chatId: string): ChatAggregate | undefined {
  return projects.get(projectId)?.application()?.registry.get(chatId)?.chat;
}
