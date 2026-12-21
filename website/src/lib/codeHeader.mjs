// Expressive Code plugin: gives every code block the app's code-block header,
// a language label on the left (the Copy button sits on the right, see custom.css).
// Frames always render a <figcaption class="header">; a titled block keeps its
// title, an untitled one gets the language.

/** @type {import('astro-expressive-code').ExpressiveCodePlugin} */
export const codeHeaderPlugin = {
  name: 'schaltpult-code-header',
  hooks: {
    postprocessRenderedBlock: ({ codeBlock, renderData }) => {
      const figure = renderData.blockAst;
      if (figure.type !== 'element' || figure.tagName !== 'figure') return;
      const caption = figure.children.find((child) => child.type === 'element' && child.tagName === 'figcaption');
      if (!caption || caption.type !== 'element') return;
      const hasTitle = caption.children.some((child) => child.type === 'element' && child.properties?.className?.includes?.('title') && child.children.length > 0);
      if (hasTitle) return;
      caption.children.unshift({
        type: 'element',
        tagName: 'span',
        properties: { className: ['lang'] },
        children: [{ type: 'text', value: codeBlock.language || 'text' }],
      });
    },
  },
};
