// The compiled browser shell (src/webapp/shell) loaded into the fake DOM. The
// shell suites each declare the slice of the shell they drive as `S`.
import { resolve } from "node:path";
import { loadWebviewModule, minimalContext, type Element } from "./fakeDom.js";

export function createShellFixture<S>(): { ctx: ReturnType<typeof minimalContext>; shell: S } {
  const ctx = minimalContext();
  const { createShell } = loadWebviewModule(ctx.context, resolve(__dirname, "../../src/webapp/shell.js")) as {
    createShell(args: { root: Element; on: Record<string, never> }): S;
  };
  return { ctx, shell: createShell({ root: ctx.root, on: {} }) };
}
