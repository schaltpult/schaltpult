export type MediaSurface = "webapp" | "mobile" | "vscode" | "tui";
export type MediaScheme = "dark" | "light";
export type VideoSurface = "tour" | MediaSurface;

export interface MediaSurfaceEntry {
  readonly id: MediaSurface;
  readonly label: string;
  readonly route: string;
  readonly gallery: string;
  readonly card: { readonly shot: string; readonly text: string };
}

export interface MediaClip {
  readonly id: VideoSurface;
  readonly label: string;
  readonly shot: string;
  readonly description: string;
}

export const SHOT_SCHEMES: readonly MediaScheme[];
export const SURFACES: readonly MediaSurfaceEntry[];
export const SURFACE_IDS: readonly MediaSurface[];
export const GALLERY_NAV_ORDER: readonly MediaSurface[];
export const SURFACE_CARD_ORDER: readonly MediaSurface[];
export const CLIPS: readonly MediaClip[];
export const VIDEO_SURFACES: readonly VideoSurface[];
export const FEATURED_SHOT: { readonly surface: MediaSurface; readonly id: string };
export function surfaceById(id: string): MediaSurfaceEntry | undefined;
export function surfaceForGalleryRoute(route: string): MediaSurface | undefined;
export function shotPresent(has: (scheme: MediaScheme) => boolean): boolean;
