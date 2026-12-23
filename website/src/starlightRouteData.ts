// Starlight route-data middleware. The sidebar shortens labels under their group
// ("Web app" under Tutorials), so the pager shows full page titles instead. And: list each screenshot of a gallery page in
// the "On this page" table of contents, using the card's title as link text.
import { getEntry } from 'astro:content';
import { defineRouteMiddleware } from '@astrojs/starlight/route-data';
import { galleryAnchor, type GallerySurface } from './lib/galleryAnchors';

interface ManifestShot {
  id?: unknown;
  title?: unknown;
}
interface Manifest {
  shots?: ManifestShot[];
}

const manifests = import.meta.glob<Manifest>('/src/data/screenshots/*.json', {
  eager: true,
  import: 'default',
});
const images = import.meta.glob('/src/assets/screenshots/**/*.png');

const GALLERY_ROUTES: Record<string, GallerySurface> = {
  'gallery/vscode': 'vscode',
  'gallery/webapp': 'webapp',
  'gallery/mobile': 'mobile',
  'gallery/tui': 'tui',
};

export const onRequest = defineRouteMiddleware(async (context) => {
  const route = context.locals.starlightRoute;
  for (const link of [route.pagination.prev, route.pagination.next]) {
    if (link === undefined) continue;
    const page = await getEntry('docs', link.href.replace(/^\/|\/$/g, ''));
    if (page !== undefined) link.label = page.data.title;
  }
  const surface = GALLERY_ROUTES[route.id];
  if (surface === undefined || route.toc === undefined) return;
  const manifest = manifests[`/src/data/screenshots/${surface}.json`];
  const shots = Array.isArray(manifest?.shots) ? manifest.shots : [];
  for (const shot of shots) {
    if (shot === null || typeof shot !== 'object' || typeof shot.id !== 'string') continue;
    // Mirror Gallery.astro's tolerant filter: skip shots without either image.
    const hasImage = images[`/src/assets/screenshots/${surface}/dark/${shot.id}.png`] !== undefined
      || images[`/src/assets/screenshots/${surface}/light/${shot.id}.png`] !== undefined;
    if (!hasImage) continue;
    route.toc.items.push({
      depth: 2,
      slug: galleryAnchor(surface, shot.id),
      text: typeof shot.title === 'string' ? shot.title : shot.id,
      children: [],
    });
  }
});
