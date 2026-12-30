// Starlight route-data middleware. The sidebar shortens labels under their group
// ("Web app" under Tutorials), so the pager shows full page titles instead.
import { getEntry } from 'astro:content';
import { defineRouteMiddleware } from '@astrojs/starlight/route-data';

export const onRequest = defineRouteMiddleware(async (context) => {
  const route = context.locals.starlightRoute;
  for (const link of [route.pagination.prev, route.pagination.next]) {
    if (link === undefined) continue;
    const page = await getEntry('docs', link.href.replace(/^\/|\/$/g, ''));
    if (page !== undefined) link.label = page.data.title;
  }
});
