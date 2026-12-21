// 47-01: the minimal shell frame's DOM contract — three distinct regions,
// a dedicated chat mount root, and a frame that is never cleared by surface
// state. Resizable splitter math is a later Phase 47 expansion plan; this
// suite pins the split the tracer actually ships.

import assert from "node:assert/strict";
import { resolve } from "node:path";
import { loadWebviewModule, minimalContext, type Element } from "./support/fakeDom.js";

type ShellLike = {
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

const create = (): { ctx: ReturnType<typeof minimalContext>; shell: ShellLike } => createShellFixture<ShellLike>();

const byId = (root: Element, id: string): Element | undefined => root.find((node) => node.id === id);

describe("shell frame", () => {
  it("marks #app ready and builds the three regions once", () => {
    const { ctx, shell } = create();
    assert.equal(ctx.root.dataset.shell, "ready");
    assert.ok(byId(ctx.root, "shell-header"));
    assert.ok(byId(ctx.root, "shell-body"));
    assert.ok(byId(ctx.root, "agents-region"));
    assert.ok(byId(ctx.root, "running-region"));
    assert.ok(byId(ctx.root, "chat-region"));
    assert.equal(shell.regions.agentsMount.dataset.role, "agents-mount");
    assert.equal(shell.regions.runningMount.dataset.role, "running-mount");
    assert.ok(shell.regions.agentsMount.closest("#agents-region"), "agents mount lives inside its region");
  });

  it("nests the chat mount as a child of #chat-body, not the container itself", () => {
    const { shell } = create();
    assert.equal(shell.regions.chatBody.id, "chat-body");
    assert.equal(shell.regions.chatMount.id, "chat-mount");
    assert.equal(shell.regions.chatMount.parent, shell.regions.chatBody);
    for (const sibling of [shell.regions.chatEmpty, shell.regions.launcher]) {
      assert.equal(sibling.parent, shell.regions.chatBody, "surfaces are siblings of the renderer root");
    }
  });

  it("never clears the host root", () => {
    const ctx = minimalContext();
    const sentinel = ctx.mountPoint("sentinel");
    const { createShell } = loadWebviewModule(ctx.context, resolve(__dirname, "../src/webapp/shell.js")) as {
      createShell(args: { root: Element; on: Record<string, never> }): ShellLike;
    };
    const shell = createShell({ root: ctx.root, on: {} });
    shell.setState("authorized");
    shell.showSurface("chat");
    assert.ok(sentinel.parent === ctx.root, "a pre-existing root child survives");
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

// ---------------------------------------------------------------------------
// 47-06: splitter geometry. Preferences from sessionStorage are clamped, never
// trusted; the keyboard steps mirror UI-SPEC §6.
// ---------------------------------------------------------------------------

import {
  RAIL_DEFAULT,
  RAIL_MAX,
  RAIL_MIN,
  REGION_MIN,
  clampAgentsHeight,
  clampRailWidth,
  decodeSizes,
  filesShellState,
  stepRail,
  stepShellFiles,
  stepSplit,
} from "../src/webapp/shellSplit.js";
import { CHAT_MIN, SEPARATOR_SIZE } from "../src/webapp/splitMetrics.js";
import { FILES_DEFAULT_WIDTH, FILES_MAX_WIDTH, FILES_MIN_WIDTH } from "../src/files/contract.js";
import { createShellFixture } from "./support/shellFixture.js";

describe("splitter geometry", () => {
  it("decodes defaults from invalid or absent preferences", () => {
    const base = { railWidth: RAIL_DEFAULT, agentsHeight: null, filesWidth: FILES_DEFAULT_WIDTH, filesOpen: false };
    assert.deepEqual(decodeSizes(null, null), base);
    assert.deepEqual(decodeSizes("garbage", "x"), base);
    assert.deepEqual(decodeSizes("", ""), base);
    assert.deepEqual(decodeSizes("NaN", "Infinity"), base);
  });

  it("clamps a stored rail width into the hard 240–1600 range", () => {
    assert.equal(decodeSizes("9999", null).railWidth, RAIL_MAX);
    assert.equal(decodeSizes("-5", null).railWidth, RAIL_MIN);
    assert.equal(decodeSizes("311", null).railWidth, 311);
    assert.deepEqual(decodeSizes(null, "420"), {
      railWidth: RAIL_DEFAULT, agentsHeight: 420,
      filesWidth: FILES_DEFAULT_WIDTH, filesOpen: false,
    });
    assert.equal(decodeSizes(null, "10").agentsHeight, REGION_MIN);
  });

  it("keeps the chat region at least 240px wide", () => {
    assert.equal(clampRailWidth(400, 1440), 400);
    assert.equal(clampRailWidth(470, 700), 700 - CHAT_MIN - SEPARATOR_SIZE);
    assert.equal(clampRailWidth(400, 320), RAIL_MIN);
    assert.equal(clampRailWidth(Number.NaN, 1440), RAIL_DEFAULT);
  });

  it("splits a short rail 50/50 so no region is clipped", () => {
    const short = REGION_MIN * 2 + SEPARATOR_SIZE - 1;
    assert.equal(clampAgentsHeight(400, short), Math.floor((short - SEPARATOR_SIZE) / 2));
    assert.equal(clampAgentsHeight(null, short), Math.floor((short - SEPARATOR_SIZE) / 2));
  });

  it("keeps 160px minimums when the rail has room", () => {
    assert.equal(clampAgentsHeight(null, 600), (600 - SEPARATOR_SIZE) / 2);
    assert.equal(clampAgentsHeight(10, 600), REGION_MIN);
    assert.equal(clampAgentsHeight(999, 600), 600 - REGION_MIN - SEPARATOR_SIZE);
    assert.equal(clampAgentsHeight(200, 600), 200);
  });

  it("steps the rail by 8px and 32px and resets to 300", () => {
    assert.equal(stepRail(300, "ArrowRight", false), 308);
    assert.equal(stepRail(300, "ArrowLeft", false), 292);
    assert.equal(stepRail(300, "ArrowRight", true), 332);
    assert.equal(stepRail(RAIL_MAX - 10, "ArrowRight", true), RAIL_MAX);
    assert.equal(stepRail(250, "ArrowLeft", true), RAIL_MIN);
    for (const key of ["Home", "End", "Enter", " "]) assert.equal(stepRail(420, key, false), RAIL_DEFAULT);
    assert.equal(stepRail(420, "Tab", false), 420);
  });

  it("steps the rail split and resets to 50/50", () => {
    assert.equal(stepSplit(300, "ArrowUp", false, 600), 308);
    assert.equal(stepSplit(300, "ArrowDown", false, 600), 292);
    assert.equal(stepSplit(300, "ArrowDown", true, 600), 268);
    assert.equal(stepSplit(150, "ArrowDown", false, 600), REGION_MIN);
    for (const key of ["Home", "End", "Enter", " "]) assert.equal(stepSplit(200, key, false, 600), (600 - SEPARATOR_SIZE) / 2);
    assert.equal(stepSplit(200, "Tab", false, 600), 200);
  });

  it("resets a short split to the 50/50 block size", () => {
    const short = 300;
    assert.equal(stepSplit(200, "Home", false, short), Math.floor((short - SEPARATOR_SIZE) / 2));
    assert.equal(stepSplit(200, "ArrowUp", false, short), Math.floor((short - SEPARATOR_SIZE) / 2));
  });
});

// ---------------------------------------------------------------------------
// 53-04: the Files column consumes filesState's pure geometry — one
// implementation of the clamp, the layout mode and the separator steps.
// ---------------------------------------------------------------------------

describe("files shell geometry", () => {
  it("derives the files column width and layout mode from the shared helpers", () => {
    assert.deepEqual(
      filesShellState({ filesWidth: FILES_DEFAULT_WIDTH, filesOpen: true }, 1440, 300),
      { mode: "column", width: 360 },
    );
    // 900 − 300 − 8 − 240 − 8 = 344: the column opens clamped, not at 360.
    assert.deepEqual(
      filesShellState({ filesWidth: FILES_DEFAULT_WIDTH, filesOpen: true }, 900, 300),
      { mode: "column", width: 344 },
    );
    // 700 − 300 − 8 − 240 − 8 = 144: four columns cannot fit.
    assert.deepEqual(
      filesShellState({ filesWidth: FILES_DEFAULT_WIDTH, filesOpen: true }, 700, 300),
      { mode: "takeover", width: FILES_MIN_WIDTH },
    );
    assert.deepEqual(
      filesShellState({ filesWidth: FILES_MAX_WIDTH, filesOpen: true }, 1440, 300),
      { mode: "column", width: 1440 - 300 - CHAT_MIN - 2 * SEPARATOR_SIZE },
    );
    assert.deepEqual(
      filesShellState({ filesWidth: FILES_MAX_WIDTH, filesOpen: false }, 1440, 300),
      { mode: "closed", width: 1440 - 300 - CHAT_MIN - 2 * SEPARATOR_SIZE },
    );
  });

  it("carries the Files preference through the decoded shell sizes", () => {
    const sizes = decodeSizes("311", null);
    assert.equal(sizes.filesWidth, FILES_DEFAULT_WIDTH);
    assert.equal(sizes.filesOpen, false);
  });

  it("steps the files width by 8/32px and resets to 360", () => {
    assert.equal(stepShellFiles(360, "ArrowLeft", false), 368);
    assert.equal(stepShellFiles(360, "ArrowRight", false), 352);
    assert.equal(stepShellFiles(360, "ArrowLeft", true), 392);
    assert.equal(stepShellFiles(FILES_MAX_WIDTH - 10, "ArrowLeft", true), FILES_MAX_WIDTH);
    assert.equal(stepShellFiles(250, "ArrowRight", true), FILES_MIN_WIDTH);
    for (const key of ["Home", "End", "Enter", " "]) assert.equal(stepShellFiles(420, key, false), FILES_DEFAULT_WIDTH);
    assert.equal(stepShellFiles(420, "Tab", false), 420);
  });
});
