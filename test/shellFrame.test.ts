// 47-01: the minimal shell frame's DOM contract — three distinct regions,
// a dedicated chat mount root, and a frame that is never cleared by surface
// state. Resizable splitter math lives in shellSplitGeometry.test.ts.

import assert from "node:assert/strict";
import { byId, minimalContext, type Element, type MinimalContext } from "./support/fakeDom.js";
import { createShellFixture, type ShellFrame } from "./support/shellFixture.js";

type ShellLike = ShellFrame;

const create = (): { ctx: MinimalContext; shell: ShellLike } => createShellFixture<ShellLike>();

describe("shell frame", () => {

  it("never clears the host root", () => {
    let sentinel: ReturnType<ReturnType<typeof minimalContext>["mountPoint"]>;
    const { ctx, shell } = createShellFixture<ShellLike>({
      beforeMount: (env) => { sentinel = env.mountPoint("sentinel"); },
    });
    shell.setState("authorized");
    shell.showSurface("chat");
    assert.ok(sentinel!.parent === ctx.root, "a pre-existing root child survives");
    assert.ok(byId(ctx.root, "shell-body"));
  });

  it("shows exactly one chat-body surface at a time", () => {
    const { shell } = create();
    const visible = (): string[] => ([
      ["chat", shell.regions.chatMount],
      ["empty", shell.regions.chatEmpty],
      ["launcher", shell.regions.launcher],
    ] as const).filter(([, node]) => !(node as Element & { hidden?: boolean }).hidden).map(([name]) => name);
    for (const surface of ["launcher", "empty", "chat"] as const) {
      shell.showSurface(surface);
      assert.deepEqual(visible(), [surface]);
    }
  });

  it("projects the current project identity", () => {
    const { ctx, shell } = create();
    const name = byId(ctx.root, "shell-project-name")!;
    const path = byId(ctx.root, "shell-project-path")!;
    assert.equal(name.textContent, "No project selected");
    shell.setProject({ name: "demo", path: "/workspace/demo" });
    assert.equal(name.textContent, "demo");
    assert.equal(path.textContent, "/workspace/demo");
    assert.equal((path as Element & { hidden?: boolean }).hidden, false);
    assert.equal(byId(ctx.root, "projects-toggle")!.getAttribute("aria-label"), "Projects: demo");
    const longPath = "/home/someone/very/long/work/tree/that/exceeds/the/limit/project";
    shell.setProject({ name: "demo", path: longPath });
    assert.equal(path.textContent, "/home/…/project");
    assert.equal(path.title, longPath);
    shell.setProject(undefined);
    assert.equal(name.textContent, "No project selected");
    assert.equal(byId(ctx.root, "projects-toggle")!.getAttribute("aria-label"), "Projects");
    assert.equal((path as Element & { hidden?: boolean }).hidden, true);
  });

  it("dispose removes only the frame it created", () => {
    const { ctx, shell } = create();
    shell.dispose();
    assert.equal(ctx.root.dataset.shell, undefined);
    assert.equal(byId(ctx.root, "shell-body"), undefined);
  });
});
