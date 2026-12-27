// The question before a project is forgotten: what goes, and what stays.

export function forgetProjectCopy(name: string): { title: string; paragraphs: readonly string[]; confirm: string } {
  return {
    title: `Forget ${name}?`,
    paragraphs: [
      "Its entry in the project list, its saved session list and its saved messages are removed from this server.",
      "Its agent definitions stay on this server, including environment values, which may be API keys. Its settings, agent consents, favourites and permission rules stay too.",
      "The project folder and the agents' own sessions are not touched.",
    ],
    confirm: "Forget project",
  };
}
