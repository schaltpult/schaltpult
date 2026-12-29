// §7.4 survivor selection is owned by the overview coordinator: the pure rule
// and the coordinator facade agree on the nearest non-closing neighbour.

import assert from "node:assert/strict";
import { createOverviewCoordinator } from "../src/agentOverview/coordinator.js";
import { selectSurvivor } from "../src/agentOverview/overviewNavigation.js";

describe("§7.4 survivor selection", () => {
  it("picks the next non-closing entry, else the previous non-closing entry", () => {
    assert.equal(selectSurvivor(["y1", "x1", "x2"], ["x1", "x2"], "x1"), "y1", "next and previous gap back to y1");
    assert.equal(selectSurvivor(["x1", "x2", "y1"], ["x1", "x2"], "x1"), "y1", "skips the closing next chat");
    assert.equal(selectSurvivor(["a", "b"], ["b"], "b"), "a", "no next survivor → previous");
    assert.equal(selectSurvivor(["a", "b"], ["a", "b"], "a"), undefined, "all closing → none");
    assert.equal(selectSurvivor([], [], "x"), undefined);
  });

  it("the coordinator facade exposes the same rule through survivorFor", () => {
    const ids = ["y1", "x1", "x2"];
    const entries = ids.map((chatId) => ({ chatId, agentName: "mock", cwd: "/ws", chat: {} }));
    const coordinator = createOverviewCoordinator({
      registry: {
        get: (id: string) => entries.find((entry) => entry.chatId === id),
        focus: () => {},
        focused: () => undefined,
        all: () => entries,
        onChatsChange: () => () => {},
      } as never,
      facts: {
        subscribe: () => () => {},
        chat: () => undefined,
        all: () => ids.map((chatId) => ({ chatId })),
        refresh: () => {},
      } as never,
      opRouter: { revOf: () => 0 } as never,
      agentDisplayName: (name) => name,
    });
    assert.equal(coordinator.survivorFor(["x1", "x2"], "x1"), "y1");
    assert.equal(coordinator.survivorFor(["x1", "x2"], "missing"), undefined);
  });
});
