/** One shape for a settings diagnostic: `settings.<key> must be <allowed> — got <raw>`. */
export function invalidSettingDiagnostic(key: string, allowed: string, raw: unknown): string {
  return `settings.${key} must be ${allowed} — got ${JSON.stringify(raw) ?? String(raw)}`;
}
