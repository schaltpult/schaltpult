import type { MediaSurface } from '../../../scripts/lib/siteMedia.mjs';

export type GallerySurface = MediaSurface;

/** Stable anchor id for one screenshot card, shared with the route TOC entries. */
export function galleryAnchor(surface: GallerySurface, id: string): string {
  return `shot-${surface}-${id}`;
}
