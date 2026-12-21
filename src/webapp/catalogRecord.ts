// The effective agent catalog of the bound project (GET /api/projects/:id/catalog).
// Shared by main's catalog load and the launcher/palette projections; projects
// owns the fetch until 8F7.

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
