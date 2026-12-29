// Starlight route-data middleware. The sidebar shortens labels under their group
// ("Web app" under Tutorials), so the pager shows full page titles instead. And: list each screenshot of a gallery page in
// the "On this page" table of contents, using the card's title as link text.
import { getEntry } from 'astro:content';
import { defineRouteMiddleware } from '@astrojs/starlight/route-data';
import { surfaceForGalleryRoute } from '../../scripts/lib/siteMedia.mjs';
import { galleryAnchor } from './lib/galleryAnchors';
import { listShots } from './lib/media';

export const onRequest = defineRouteMiddleware(async (context) => {
  const route = context.locals.starlightRoute;
  for (const link of [route.pagination.prev, route.pagination.next]) {
    if (link === undefined) continue;
    const page = await getEntry('docs', link.href.replace(/^\/|\/$/g, ''));
    if (page !== undefined) link.label = page.data.title;
  }
  const surface = surfaceForGalleryRoute(route.id);
  if (surface === undefined || route.toc === undefined) return;
  for (const shot of listShots(surface)) {
    route.toc.items.push({
      depth: 2,
      slug: galleryAnchor(surface, shot.id),
      text: typeof shot.title === 'string' ? shot.title : shot.id,
      children: [],
    });
  }
});
