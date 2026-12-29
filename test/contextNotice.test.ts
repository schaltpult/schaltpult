// The context notice rule.
import assert from "node:assert/strict";
import { createContextNotices } from "../src/presentation/contextNotice.js";
import type { UsageView } from "../src/wire/protocol.js";

describe("context notice", () => {
  const usage = (used: number): UsageView => ({ used, size: 100 });

  it("comes at 80 percent, stays away once dismissed, and returns after the agent made room", () => {
    const notices = createContextNotices();
    const of = (used: number) => notices.of("c", usage(used), [{ name: "compact", description: "" }]);
    assert.equal(of(79), undefined);
    assert.match(of(80)!.text, /80% full/);
    assert.equal(of(80)!.compact, "compact");
    notices.dismiss("c");
    assert.equal(of(95), undefined);
    assert.notEqual(notices.of("other", usage(95), null), undefined);
    assert.equal(of(30), undefined);
    assert.notEqual(of(85), undefined);
  });

  it("says nothing without numbers and offers no command the agent lacks", () => {
    const notices = createContextNotices();
    assert.equal(notices.of("c", null, null), undefined);
    assert.equal(notices.of("c", usage(90), [{ name: "clear", description: "" }])!.compact, undefined);
  });
});
