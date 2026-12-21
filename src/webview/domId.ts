let nextId = 0;

/** Allocate a document-wide identifier without embedding protocol values. */
export function allocateDomId(kind: string): string {
  return `acpgui-${kind}-${++nextId}`;
}
