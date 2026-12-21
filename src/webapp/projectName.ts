// 8F1: the one project display-name projection, shared by the project
// header and the diagnostics groups.

/** The catalog fields the name projection reads. `RecentRecord` is assignable. */
export type ProjectNameRecord = {
  readonly id: string;
  readonly displayName: string;
};

/** The name the header switcher shows for a project — its saved
 * display name, else the folder basename; "" when no directory is known. */
export function projectDisplayName(
  records: readonly ProjectNameRecord[],
  projectId: string,
  canonicalDir: string | undefined,
): string {
  const folder = canonicalDir === undefined
    ? ""
    : canonicalDir.split(/[\\/]/).filter(Boolean).pop() ?? canonicalDir;
  return records.find(record => record.id === projectId)?.displayName || folder;
}
