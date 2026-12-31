// The question before a project is forgotten: what goes, and what stays.

import { COMMAND_COPY } from "./commandCopy.js";

/** The one refusal sentence when a runtime, tab or chat still uses a project. */
export const FORGET_PROJECT_IN_USE = "Project in use — stop its work first";

export function forgetProjectCopy(name: string): { title: string; paragraphs: readonly string[]; confirm: string } {
  return {
    title: `Forget ${name}?`,
    paragraphs: [
      "Its entry in the project list, its saved history, its saved session list and its saved messages are removed from this server.",
      "Adding the folder again starts a fresh entry without the forgotten history, sessions and saved messages.",
      "The project folder and the agents' own sessions stay as they are.",
      "Its agent definitions stay on this server, including environment values, which may be API keys. Its settings, agent consents, favourites and permission rules stay too.",
    ],
    confirm: COMMAND_COPY["projects.forget"].label,
  };
}
