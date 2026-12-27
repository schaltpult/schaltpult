// The one sink for host-sanitized html that can change (`src/timeline/markdown.ts`).

type Decorate = (body: HTMLElement) => void;

/** Shows html in front of whatever else `host` holds. An update replaces only
 * the top-level blocks from the first changed one on: a streamed answer grows
 * at its end, so the text above keeps its nodes and with them a selection. */
export function createHtmlBody(host: HTMLElement, decorate: Decorate = () => {}): (html: string) => void {
  let shown: string | undefined;
  let sources: string[] = [];
  let blocks: ChildNode[] = [];
  return (html) => {
    if (html === shown) return;
    shown = html;
    const template = document.createElement("template");
    template.innerHTML = html;
    const content = template.content as DocumentFragment | undefined;
    if (content === undefined) {
      // A test DOM does not parse html.
      host.innerHTML = html;
      decorate(host);
      return;
    }
    const parsed = Array.from(content.childNodes);
    const nextSources = parsed.map((node) => node.nodeType === 1 ? (node as Element).outerHTML : `#${node.textContent ?? ""}`);
    let same = 0;
    while (same < sources.length && same < nextSources.length && sources[same] === nextSources[same]) same++;
    const end = blocks.length === 0 ? host.firstChild : blocks[blocks.length - 1]!.nextSibling;
    for (const block of blocks.splice(same)) block.remove();
    const added = document.createElement("div");
    added.append(...parsed.slice(same));
    // Decorating wraps a block in place, so the blocks stay one to one.
    decorate(added);
    for (const block of Array.from(added.childNodes)) {
      host.insertBefore(block, end);
      blocks.push(block);
    }
    sources = nextSources;
  };
}
