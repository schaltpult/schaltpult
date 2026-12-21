// Keeps generated paths cosmetic while the app re-renders during recording:
// rewrites the temp project root and demo-agent paths in text nodes as they
// appear, plus the visible directory form input (which is never submitted here).
import type { Frame, Page } from "@playwright/test";
import { scrubPairs } from "../screenshots/shared";

export async function installScrubber(target: Page | Frame, root: string): Promise<void> {
  await target.evaluate(pairs => {
    const flag = window as unknown as { __spScrubInstalled?: boolean };
    if (flag.__spScrubInstalled === true) return;
    flag.__spScrubInstalled = true;
    const swap = (value: string): string =>
      pairs.reduce((text, [from, to]) => (text.includes(from) ? text.split(from).join(to) : text), value);
    const scrubTextNode = (node: Node): void => {
      if (node.nodeType !== Node.TEXT_NODE) return;
      const value = node.nodeValue ?? "";
      const next = swap(value);
      if (next !== value) node.nodeValue = next;
    };
    const scrubTree = (node: Node): void => {
      if (node.nodeType === Node.TEXT_NODE) { scrubTextNode(node); return; }
      if (!(node instanceof Node)) return;
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) scrubTextNode(walker.currentNode);
    };
    const scrubDirectoryInput = (): void => {
      const directory = document.getElementById("directory");
      if (!(directory instanceof HTMLInputElement)) return;
      const next = swap(directory.value);
      if (next !== directory.value) directory.value = next;
    };
    new MutationObserver(records => {
      for (const record of records) {
        if (record.type === "characterData") scrubTextNode(record.target);
        else if (record.type === "childList") for (const node of record.addedNodes) scrubTree(node);
      }
      scrubDirectoryInput();
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
    scrubTree(document.body);
    scrubDirectoryInput();
    // The directory input's value is set as a property, which emits no mutation.
    window.setInterval(scrubDirectoryInput, 80);
  }, scrubPairs(root));
}
