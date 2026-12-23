export type GallerySurface = 'vscode' | 'webapp' | 'mobile' | 'tui';

/** Stable anchor id for one screenshot card, shared with the route TOC entries. */
export function galleryAnchor(surface: GallerySurface, id: string): string {
  return `shot-${surface}-${id}`;
}
