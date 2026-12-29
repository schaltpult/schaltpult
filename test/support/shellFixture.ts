// The compiled browser shell (src/webapp/shell) loaded into the fake DOM. The
// shell suites each declare the slice of the shell they drive as `S`.
import { resolve } from "node:path";
import { loadWebviewModule, minimalContext, type Element } from "./fakeDom.js";

/** The minimal shell frame contract shared by the frame suites. */
export type ShellFrame = {
  regions: {
    headerActions: Element;
    agents: Element;
    agentsMount: Element;
    running: Element;
    runningMount: Element;
    chat: Element;
    chatBody: Element;
    chatMount: Element;
    chatEmpty: Element;
    launcher: Element;
  };
  setState(state: string): void;
  setProject(label: { name: string; path: string } | undefined): void;
  setStatus(text: string, kind?: string): void;
  showSurface(surface: "launcher" | "empty" | "chat"): void;
  dispose(): void;
};

export function createShellFixture<S>(
  options: { beforeMount?: (ctx: ReturnType<typeof minimalContext>) => void } = {},
): { ctx: ReturnType<typeof minimalContext>; shell: S } {
  const ctx = minimalContext();
  options.beforeMount?.(ctx);
  const { createShell } = loadWebviewModule(ctx.context, resolve(__dirname, "../../src/webapp/shell.js")) as {
    createShell(args: { root: Element; on: Record<string, never> }): S;
  };
  return { ctx, shell: createShell({ root: ctx.root, on: {} }) };
}
