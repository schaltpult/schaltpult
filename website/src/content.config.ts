import { defineCollection } from 'astro:content';
import { docsLoader } from '@astrojs/starlight/loaders';
import { docsSchema } from '@astrojs/starlight/schema';
import { withChangelog } from './lib/changelog';

export const collections = {
  docs: defineCollection({ loader: withChangelog(docsLoader()), schema: docsSchema() }),
};
