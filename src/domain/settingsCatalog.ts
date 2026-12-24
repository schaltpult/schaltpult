// Browser-safe settings key catalog: the single source of truth for keys and
// the scopes each key may be authored in. No Node, VS Code or host imports.

export type SettingsLayerScope = "global" | "project";

type SettingsKeyMetadata = {
  /** Scopes a stored value may be written to; absent scope is never effective. */
  readonly allowedScopes: readonly SettingsLayerScope[];
};

const CATALOG = {
  autoApprovePermissions: { allowedScopes: ["global", "project"] },
  busySendMode: { allowedScopes: ["global", "project"] },
  inactivityWarningSeconds: { allowedScopes: ["global", "project"] },
  promptHistory: { allowedScopes: ["global", "project"] },
  keepUnsent: { allowedScopes: ["global", "project"] },
  logLevel: { allowedScopes: ["global"] },
} as const satisfies Record<string, SettingsKeyMetadata>;

export type SettingsKey = keyof typeof CATALOG;

export const SETTINGS_KEYS: readonly SettingsKey[] = Object.keys(CATALOG) as SettingsKey[];

export function isSettingsKey(key: string): key is SettingsKey {
  return Object.prototype.hasOwnProperty.call(CATALOG, key);
}

export function settingAllowsScope(key: SettingsKey, scope: SettingsLayerScope): boolean {
  return (CATALOG[key].allowedScopes as readonly SettingsLayerScope[]).includes(scope);
}
