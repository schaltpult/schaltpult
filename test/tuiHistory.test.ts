// The saved-sessions page of the terminal client.
import assert from "node:assert/strict";
import { historyPage } from "../src/tui/agentRows.js";
import { createTheme } from "../src/tui/theme.js";
import type { AgentsSnapshot } from "../src/agentsView/contract.js";
import { menuHostStub, tuiClientStub } from "./support/tuiStubs.js";

describe("terminal client: saved sessions", () => {
  it("the saved sessions stop loading when the list has arrived empty", () => {
    let history: AgentsSnapshot | undefined;
    const page = historyPage(tuiClientStub({ history: () => history }), createTheme({}), menuHostStub());
    const empty = page.empty as () => string;
    assert.equal(empty(), "Loading…");
    history = { rev: 1, rows: [], focusedRowId: null };
    assert.equal(empty(), "This project has no agents.");
  });
});
