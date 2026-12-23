// The agents a project offers (GET /api/projects/:id/catalog) and how a client
// names them when a chat is started.

import { basename } from "../util/format.js";

export type CatalogRecord = {
  name: string;
  description?: string;
  version?: string;
  agentDefinition: {
    command: string;
    args?: string[];
    displayName?: string;
    description?: string;
    version?: string;
  };
};

export type LauncherCatalogEntry = {
  agentKey: string;
  displayName: string;
  /** Agent definition facts — a tooltip, never a primary visible label. */
  title?: string;
  description?: string;
};

export function launcherEntries(entries: readonly CatalogRecord[]): LauncherCatalogEntry[] {
  return entries.map(entry => {
    const description = nonEmptyText(entry.description)
      ?? nonEmptyText(entry.agentDefinition.description)
      ?? commandLine(entry);
    return {
      agentKey: entry.name,
      displayName: entry.agentDefinition.displayName ?? entry.name,
      // The command is a tooltip; the visible meta line uses its basename.
      title: `${entry.name}: ${entry.agentDefinition.command}`,
      ...(description !== undefined ? { description } : {}),
    };
  });
}

function nonEmptyText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function commandLine(entry: CatalogRecord): string | undefined {
  const command = basename(entry.agentDefinition.command.trim());
  if (command === "") return undefined;
  const version = nonEmptyText(entry.version) ?? nonEmptyText(entry.agentDefinition.version);
  return version === undefined ? command : `${command} ${version}`;
}
