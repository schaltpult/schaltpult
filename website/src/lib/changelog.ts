// The Changelog page: docs/CHANGELOG.md, read at build time, so there is no second copy.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Loader } from 'astro/loaders';

export const CHANGELOG_ID = 'reference/changelog';

const VERSION = /^## \[(\d[^\]]*)\] - (\d{4})-(\d{2})-(\d{2})$/;
const longDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** Released versions only: no file header, no [Unreleased]. The date and the comparison link go below each heading. */
export function releasedMarkdown(source: string): { markdown: string; versions: string[] } {
  const links = new Map([...source.matchAll(/^\[([^\]]+)\]: (\S+)$/gm)].map(([, name, url]) => [name!, url!]));
  const versions: string[] = [];
  const out: string[] = [];
  let released = false;
  for (const line of source.split('\n')) {
    if (/^\[[^\]]+\]: \S+$/.test(line)) continue;
    if (line.startsWith('## ')) {
      const match = VERSION.exec(line);
      released = match !== null;
      if (match === null) {
        if (line.trim() !== '## [Unreleased]') throw new Error(`docs/CHANGELOG.md: unexpected heading "${line}"`);
        continue;
      }
      const [, version, year, month, day] = match;
      versions.push(version!);
      const date = longDate.format(Date.UTC(Number(year), Number(month) - 1, Number(day)));
      const url = links.get(version!);
      out.push(`## ${version}`, '', url ? `${date} · [Compare on GitHub](${url})` : date);
      continue;
    }
    if (released) out.push(line);
  }
  if (versions.length === 0) throw new Error('docs/CHANGELOG.md has no released version');
  return { markdown: out.join('\n'), versions };
}

/** Adds the changelog to the entries of another docs loader. */
export function withChangelog(docs: Loader): Loader {
  return {
    ...docs,
    name: `${docs.name}-with-changelog`,
    async load(context) {
      await docs.load(context);
      const file = new URL('../docs/CHANGELOG.md', context.config.root);
      const add = async () => {
        const { markdown, versions } = releasedMarkdown(await readFile(file, 'utf8'));
        const rendered = await context.renderMarkdown(markdown);
        // "#v0.14.0" instead of the generated "#0140".
        for (const heading of rendered.metadata?.headings ?? []) {
          if (heading.depth !== 2 || !versions.includes(heading.text)) continue;
          const slug = `v${heading.text}`;
          rendered.html = rendered.html.replace(`id="${heading.slug}"`, `id="${slug}"`);
          heading.slug = slug;
        }
        const data = await context.parseData({
          id: CHANGELOG_ID,
          data: {
            title: 'Changelog',
            description: 'What is new, changed and fixed in each Schaltpult release.',
            tableOfContents: { minHeadingLevel: 2, maxHeadingLevel: 2 },
          },
        });
        context.store.set({ id: CHANGELOG_ID, data, body: markdown, rendered, digest: context.generateDigest(markdown) });
      };
      await add();
      const path = fileURLToPath(file);
      context.watcher?.add(path);
      context.watcher?.on('change', (changed) => {
        if (changed === path) void add().catch((error: unknown) => context.logger.error(String(error)));
      });
    },
  };
}
