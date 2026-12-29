// Rules shared by the browser and the terminal client that have no screen.

import { codeBlocks } from "../src/tui/copyPage.js";
import { copyableText } from "../src/tui/sanitize.js";
import assert from "node:assert/strict";
import { launcherEntries } from "../src/client/agentChoices.js";
import { acceptsInput, alternateMode, createSubmission, enterMode } from "../src/client/composerSubmission.js";
import { authChoices } from "../src/presentation/authChoices.js";
import { permissionReceipt } from "../src/presentation/interactionReceipts.js";
import { literalText } from "../src/tui/sanitize.js";
import type { AuthCardMessage } from "../src/wire/protocol.js";

describe("shared client rules", () => {
  it("a sent text leaves the box only when the host accepts it", () => {
    const submission = createSubmission();
    assert.equal(submission.answer("accepted"), undefined, "nothing was sent");
    submission.begin({ keepsAttachments: true });
    assert.deepEqual(submission.answer("unconfirmed"), { clear: false, keepsAttachments: true });
    assert.equal(submission.state(), "unconfirmed");
    assert.equal(submission.answer("unconfirmed"), undefined);
    assert.deepEqual(submission.answer("accepted"), { clear: true, keepsAttachments: true });
    assert.equal(submission.state(), "idle");
  });

  it("Enter and the other key always do different things while sending now is offered", () => {
    for (const sendNowDefault of [true, false]) {
      const facts = { sendNowOffered: true, sendNowDefault };
      assert.notEqual(enterMode(facts), alternateMode(facts));
    }
    assert.equal(enterMode({ sendNowOffered: false, sendNowDefault: true }), "queue");
    assert.equal(acceptsInput({ crashed: false, sessionReady: true, recoveryBlocked: true }), false);
  });

  it("text to decide on shows what would be invisible", () => {
    assert.equal(literalText("rm a\u202eb\x1b[8m\u200b"), "rm a\\u202eb\\u001b[8m\\u200b");
    assert.equal(literalText("a\r\n\tb"), "a\n    b");
  });

  it("names agents by their display name and says what they run", () => {
    assert.deepEqual(launcherEntries([{ name: "x", version: "2", agentDefinition: { command: "/opt/bin/agent" } }]), [
      { agentKey: "x", displayName: "x", title: "x: /opt/bin/agent", description: "agent 2" },
    ]);
  });

  it("a failed sign-in with one method offers one retry", () => {
    const card: AuthCardMessage = { t: "auth", chatId: "c", state: "auth-failed", methods: [{ id: "m", name: "Key", type: "agent" }] };
    const { actions } = authChoices(card);
    assert.equal(actions[0]!.label, "Retry sign-in");
    assert.deepEqual(actions[0]!.extra, { methodId: "m" });
  });

  it("a receipt names the choice only when it says more than the verb", () => {
    const options = [{ optionId: "1", name: "Allow", kind: "allow_once" }, { optionId: "2", name: "Never", kind: "reject_always" }];
    const receipt = (chosenOptionId: string) => permissionReceipt({ title: "Read", options, chosenOptionId, outcome: "answered" });
    assert.deepEqual(receipt("1"), { outcome: "allowed", text: "Allowed · Read" });
    assert.deepEqual(receipt("2"), { outcome: "rejected", text: "Rejected · Read (Never)" });
  });

  it("finds code blocks in lists, with longer fences and while they are written", () => {
    assert.deepEqual(codeBlocks("a\n```js\n\tone\n```\n- x\n  ~~~~ sh\n  two\n  ~~~\n  ~~~~\n```\nthree"), [
      { language: "js", text: "\tone" }, { language: "sh", text: "two\n~~~" }, { language: "", text: "three" },
    ]);
    assert.deepEqual(codeBlocks("```inline``` text"), []);
  });

  it("copied text keeps tabs and loses what a terminal would act on", () => {
    assert.equal(copyableText("\ta\x1b[201~b\r\nc\u202e"), "\tab\nc");
  });
});
