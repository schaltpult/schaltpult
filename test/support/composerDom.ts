// Shared mounted-composer DOM helpers for the composer renderer suites.
import assert from "node:assert/strict";
import { requireByRole, type Element as FakeElement } from "./fakeDom.js";

export const COMMANDS = [
  { name: "build", description: "Build it", inputHint: "target" },
  { name: "run", description: "Run the thing" },
];

export function composerChat(r: ReturnType<typeof import("./fakeDom.js").renderer>, extra: Record<string, unknown> = {}): void {
  r.receive({
    t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "demo-agent",
    availableCommands: COMMANDS, sessionOptions: { source: "none" },
    ...extra,
  });
}

export function composerInput(r: ReturnType<typeof import("./fakeDom.js").renderer>): FakeElement {
  return requireByRole(r.root, "composer-input", "composer input mounted");
}

export function composerButton(r: ReturnType<typeof import("./fakeDom.js").renderer>): FakeElement {
  return requireByRole(r.root, "composer-btn", "composer button mounted");
}

export function composerHelp(r: ReturnType<typeof import("./fakeDom.js").renderer>): FakeElement | undefined {
  return r.root.find((e) => e.id.startsWith("composer-help-"));
}

export function composerReason(r: ReturnType<typeof import("./fakeDom.js").renderer>): FakeElement | undefined {
  return r.root.find((e) => e.id.startsWith("composer-reason-"));
}
