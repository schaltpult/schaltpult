// Which slash commands match what the user typed, for every client.

export interface SlashCommandLite {
  name: string;
  description: string;
  inputHint?: string;
}

/** Only a bare command name is a prefix: any whitespace starts the arguments. */
export const isSlashPrefix = (value: string): boolean => /^\/\S*$/.test(value);

/** Exact name, then name prefix, then substring; agent order within a rank. */
export function rankMatches(commands: SlashCommandLite[], query: string): SlashCommandLite[] {
  const exact: SlashCommandLite[] = [];
  const prefix: SlashCommandLite[] = [];
  const rest: SlashCommandLite[] = [];
  for (const cmd of commands) {
    const name = cmd.name.toLowerCase();
    if (!name.includes(query)) continue;
    if (name === query) exact.push(cmd);
    else if (name.startsWith(query)) prefix.push(cmd);
    else rest.push(cmd);
  }
  return [...exact, ...prefix, ...rest];
}
