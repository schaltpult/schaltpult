// The places of a text in a part of the page, across the elements that make up
// a line of it (`**bold** word`), and their marks. Marks are CSS highlights:
// they change no element, so rows that stream or fold are not disturbed.

const BLOCK = "p, li, pre, div, td, th, h1, h2, h3, h4, h5, h6, button, blockquote, dt, dd";
/** Texts for screen readers and the words of controls beside a text. */
const NOT_CONTENT = ".sr-only, .copy-btn, .code-copy";

const ALL = "chat-find";
const CURRENT = "chat-find-current";

/** Folded text too. */
export function textMatches(root: HTMLElement, pattern: RegExp): Range[] {
  const nodes: { node: Text; start: number }[] = [];
  let text = "";
  let block: Element | null | undefined;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode() !== null) {
    const node = walker.currentNode as Text;
    const parent = node.parentElement;
    if (parent === null || parent.closest(NOT_CONTENT) !== null) continue;
    const within = parent.closest(BLOCK);
    if (within !== block) text += "\n";
    block = within;
    nodes.push({ node, start: text.length });
    text += node.data;
  }
  let at = 0;
  /** The node with the character before or after `offset`. */
  const place = (offset: number, end: boolean): [Text, number] => {
    while (at + 1 < nodes.length && (end ? nodes[at + 1]!.start < offset : nodes[at + 1]!.start <= offset)) at++;
    const { node, start } = nodes[at]!;
    return [node, Math.max(0, Math.min(offset - start, node.data.length))];
  };
  return [...text.matchAll(new RegExp(pattern.source, "giu"))].map(({ index, 0: found }) => {
    const range = document.createRange();
    range.setStart(...place(index, false));
    range.setEnd(...place(index + found.length, true));
    return range;
  });
}

export const isShown = (range: Range): boolean => range.getClientRects().length > 0;

const canMark = (): boolean => typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight === "function";

/** Marks replace the ones before. False where the browser has no highlights. */
export function markMatches(all: readonly Range[], current: Range | undefined): boolean {
  if (!canMark()) return false;
  CSS.highlights.set(ALL, new Highlight(...all));
  const strong = new Highlight(...(current === undefined ? [] : [current]));
  strong.priority = 1;
  CSS.highlights.set(CURRENT, strong);
  return true;
}

export function clearMarks(): void {
  if (!canMark()) return;
  CSS.highlights.delete(ALL);
  CSS.highlights.delete(CURRENT);
}

/** Bring a place into view inside every box that scrolls, up to `outer`; what
 * is in view already stays where it is. */
export function scrollToPlace(place: Range | HTMLElement, outer: HTMLElement): void {
  const start = place instanceof Range ? place.startContainer.parentElement : place.parentElement;
  for (let box = start; box !== null; box = box.parentElement) {
    const at = place.getBoundingClientRect();
    const view = box.getBoundingClientRect();
    if (box === outer || box.scrollHeight > box.clientHeight) {
      const tall = at.height > box.clientHeight;
      if (at.top < view.top || at.bottom > view.top + box.clientHeight) {
        box.scrollTop += at.top - view.top - (tall ? 0 : (box.clientHeight - at.height) / 2);
      }
    }
    if (box === outer) return;
    if (box.scrollWidth > box.clientWidth && (at.left < view.left || at.right > view.left + box.clientWidth)) {
      box.scrollLeft += at.left - view.left - box.clientWidth / 2;
    }
  }
}
