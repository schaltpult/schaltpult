// Shared screenshot resolution for the site: one glob per asset root and one
// missing-asset policy. A shot exists when at least one colour scheme does;
// the other theme then shows the same file.
import type { ImageMetadata } from 'astro';
import type { MediaScheme, MediaSurface } from '../../../scripts/lib/siteMedia.mjs';

export type Surface = MediaSurface;
export type Scheme = MediaScheme;
export type TutorialSurface = Exclude<MediaSurface, 'mobile'>;
export type ShotCollection = 'screenshots' | 'tutorials';
export type Orientation = 'landscape' | 'portrait';
export type WidthRole = 'card' | 'themed' | 'tutorial' | 'full';

export interface Shot {
  id: string;
  title?: string;
  caption?: string;
}

export interface Manifest {
  generatedAt?: string;
  viewport?: { width: number; height: number };
  shots?: Shot[];
}

export interface ShotSet {
  /** Image for dark mode; falls back to the light file when dark is missing. */
  dark: ImageMetadata | undefined;
  /** Image for light mode; falls back to the dark file when light is missing. */
  light: ImageMetadata | undefined;
  /** Both dark and light files exist. */
  complete: boolean;
}

const SCREENSHOT_FILES = import.meta.glob<{ default: ImageMetadata }>(
  '/src/assets/screenshots/**/*.png',
  { eager: true },
);
const TUTORIAL_FILES = import.meta.glob<{ default: ImageMetadata }>(
  '/src/assets/tutorials/**/*.png',
  { eager: true },
);

/** Every generated screenshot, keyed by its `/src/assets/...` source path. */
export const screenshots: Readonly<Record<string, ImageMetadata>> = Object.fromEntries(
  Object.entries({ ...SCREENSHOT_FILES, ...TUTORIAL_FILES }).map(([path, module]) => [path, module.default]),
);

/** Gallery manifests, keyed by `/src/data/screenshots/<surface>.json`. */
export const manifests = import.meta.glob<Manifest>('/src/data/screenshots/*.json', {
  eager: true,
  import: 'default',
});

export function manifestFor(surface: Surface): Manifest | undefined {
  return manifests[`/src/data/screenshots/${surface}.json`];
}

const shotKey = (surface: string, scheme: Scheme, id: string, collection: ShotCollection) =>
  `/src/assets/${collection}/${surface}/${scheme}/${id}.png`;

/** One scheme's image, without fallback. */
export function shotFor(
  surface: Surface,
  scheme: Scheme,
  id: string,
  collection: ShotCollection = 'screenshots',
): ImageMetadata | undefined {
  return screenshots[shotKey(surface, scheme, id, collection)];
}

/** Optional cropped thumbnail (`<id>.focus.png`); the full image stays the dialog's source. */
export function focusFor(
  surface: Surface,
  scheme: Scheme,
  id: string,
  collection: ShotCollection = 'screenshots',
): ImageMetadata | undefined {
  return screenshots[shotKey(surface, scheme, `${id}.focus`, collection)];
}

/** The pair to render, with the same fallback for both themes. */
export function shotPair(
  surface: Surface,
  id: string,
  collection: ShotCollection = 'screenshots',
): ShotSet {
  const dark = shotFor(surface, 'dark', id, collection);
  const light = shotFor(surface, 'light', id, collection);
  return { dark: dark ?? light, light: light ?? dark, complete: dark !== undefined && light !== undefined };
}

/** A shot is present when at least one colour scheme exists. */
export function hasImage(
  surface: Surface,
  id: string,
  collection: ShotCollection = 'screenshots',
): boolean {
  return shotFor(surface, 'dark', id, collection) !== undefined
    || shotFor(surface, 'light', id, collection) !== undefined;
}

/** Manifest shots that have an image, in manifest order. */
export function listShots(surface: Surface): Shot[] {
  const manifest = manifestFor(surface);
  const shots = Array.isArray(manifest?.shots) ? manifest.shots : [];
  return shots.filter((shot): shot is Shot =>
    shot !== null && typeof shot === 'object' && typeof shot.id === 'string' && hasImage(surface, shot.id));
}

/** Responsive widths for a shot's role; the full role carries its single full width. */
export function widthsFor(surface: Surface, orientation: Orientation, role: WidthRole): number[] {
  switch (role) {
    case 'card':
      return orientation === 'portrait' ? [360, 540, 720] : [480, 800, 1200];
    case 'themed':
      return surface === 'mobile' ? [360, 540, 720] : [640, 960, 1280, 1920];
    case 'tutorial':
      return [480, 800, 1200, 1600];
    case 'full':
      return [orientation === 'portrait' ? 1080 : 1920];
  }
}
