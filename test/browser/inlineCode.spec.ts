// Round 3 item 23: inline code carries the shared code chip in VS Code too;
// fenced block code stays transparent inside its pre.
import { test, expect } from "@playwright/test";
import { openRenderer } from "./support/rendererHarness.js";
import { renderMarkdown } from "../../src/timeline/markdown.js";

test("inline code has the code-chip background; pre code is unchanged", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 720, height: 500 } });
  const r = await openRenderer(ctx);
  try {
    await r.page.addStyleTag({ content: ":root{--vscode-textCodeBlock-background:#123456}" });
    await r.showChat({ chatId: "c1", sessionOptions: { source: "none" } });
    const html = renderMarkdown("Use `inline-code` here.\n\n```ts\nconst block = 1;\n```");
    await r.receive({
      t: "snapshot", chatId: "c1", rev: 1,
      items: [{ type: "agent", id: "a1", html }],
    });
    await expect(r.page.locator(".row.md p code")).toHaveCount(1);
    await expect(r.page.locator(".row.md pre code")).toHaveCount(1);
    const styles = await r.page.evaluate(() => {
      const read = (selector: string) => {
        const style = getComputedStyle(document.querySelector(selector)!);
        return {
          background: style.backgroundColor,
          radius: style.borderRadius,
          paddingLeft: style.paddingLeft,
          fontFamily: style.fontFamily,
        };
      };
      return { inline: read(".row.md p code"), block: read(".row.md pre code") };
    });
    expect(styles.inline.background).not.toBe("rgba(0, 0, 0, 0)");
    expect(styles.inline.background).not.toBe("transparent");
    expect(styles.inline.background).toBe("rgb(18, 52, 86)");
    expect(parseFloat(styles.inline.radius)).toBeGreaterThan(0);
    expect(parseFloat(styles.inline.paddingLeft)).toBeGreaterThan(0);
    expect(styles.block.background).toBe("rgba(0, 0, 0, 0)");
    expect(styles.block.paddingLeft).toBe("0px");
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});
