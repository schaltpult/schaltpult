// One-time copy golden for the message catalog move (task 1B): every moved
// sentence must equal the literal it had before. The expected values below are
// the old literals, copied verbatim. Moves to the R tier after the refactor.
import { strict as assert } from "node:assert";
import { CAPTURED_REFUSAL_TEXT, messageText } from "../src/messages/catalog.js";
import {
  CHILD_CANCEL_SEND_FAILED_NOTICE,
  CHILD_PARTIAL_INVALIDATED_NOTICE,
  CHILD_STALE_ACTION_NOTICE,
  CHILD_TARGET_REFUSED_NOTICE,
} from "../src/server/childNotices.js";
import { recoveryConsequences, recoveryCopy, restartCopy } from "../src/webview/recoveryCopy.js";
import { authCardHeadline } from "../src/webview/authCard.js";
import { STOP_REASON_NOTICES } from "../src/timeline/reducer.js";
import { deliverySentence, RESTORE_ORIGIN_ENDED, RESTORE_ORIGIN_GONE, RESTORE_REFUSED_DRAFT, RESTORE_SUCCESS } from "../src/webapp/receiptViews.js";
import {
  BYTES_UNAVAILABLE_SENTENCE,
  STOP_BYTES_UNAVAILABLE_SENTENCE,
  URI_ONLY_REFUSAL_SENTENCE,
  WHOLE_SEND_REFUSAL_SENTENCE,
} from "../src/webapp/uploadCopy.js";
import { RESTART_UNAVAILABLE_SENTENCE, SNAPSHOT_UNAVAILABLE_SENTENCE } from "../src/webview/attachmentChips.js";

describe("message catalog golden copy", () => {
  it("keeps the child notices byte-identical", () => {
    assert.equal(CHILD_STALE_ACTION_NOTICE, "That action is no longer available for this subagent. Open an ancestor to continue.");
    assert.equal(CHILD_TARGET_REFUSED_NOTICE, "This action is not available for a subagent.");
    assert.equal(CHILD_CANCEL_SEND_FAILED_NOTICE, "Could not request cancellation. No outcome was reported; you can try again while work is still active.");
    assert.equal(CHILD_PARTIAL_INVALIDATED_NOTICE, "This request was answered in another tab. The form here is no longer valid.");
  });

  it("keeps the recovery card sentences byte-identical", () => {
    const base = { agentName: "claude", agentDisplayName: "Claude Code", cwd: "/work/repo" };
    assert.equal(
      recoveryCopy({ ...base, kind: "open-failed", confirmNewSession: true }),
      "Start a new session with Claude Code in /work/repo? The previous agent context will not carry over. Your unsent message will be kept.",
    );
    assert.equal(
      recoveryCopy({ ...base, kind: "open-failed" }),
      "Could not open this session with Claude Code in /work/repo. Retry opening it or start a new session.",
    );
    assert.equal(
      recoveryCopy({ ...base, kind: "restore-failed" }),
      "Could not restore this session with Claude Code in /work/repo. Your displayed conversation has been kept, but the agent context is not restored.",
    );
    assert.equal(
      recoveryCopy({ ...base, kind: "unsupported" }),
      "This agent cannot restore the previous session. Start a new session to continue with new agent context.",
    );
    assert.equal(recoveryCopy({ ...base, kind: "gone" }), "This session is no longer available. Start a new session to continue.");
    assert.equal(recoveryCopy({ ...base, kind: "none" }), "");
    // The agent display name falls back to the agent name.
    assert.equal(
      recoveryCopy({ ...base, agentDisplayName: "", kind: "open-failed" }),
      "Could not open this session with claude in /work/repo. Retry opening it or start a new session.",
    );
    const retry = "Retry keeps the original session target.";
    const startNew = "Start new uses a fresh agent context; it does not restore this conversation.";
    assert.deepEqual(recoveryConsequences({ ...base, kind: "open-failed" }), [retry, startNew]);
    assert.deepEqual(recoveryConsequences({ ...base, kind: "restore-failed" }), [retry]);
    assert.deepEqual(recoveryConsequences({ ...base, kind: "unsupported" }), [startNew]);
    assert.deepEqual(recoveryConsequences({ ...base, kind: "gone" }), [startNew]);
    assert.deepEqual(recoveryConsequences({ ...base, kind: "none" }), []);
    assert.deepEqual(recoveryConsequences({ ...base, kind: "open-failed", confirmNewSession: true }), []);
  });

  it("keeps the sign-in card headlines and the Restart confirmation byte-identical (4D)", () => {
    assert.equal(authCardHeadline({ state: "none" }), "");
    assert.equal(authCardHeadline({ state: "terminal-waiting" }), "Waiting for sign-in in the terminal…");
    assert.equal(authCardHeadline({ state: "dismissed" }), "Sign-in required.");
    assert.equal(authCardHeadline({ state: "waiting-pick" }), "Sign-in required. Choose a method:");
    assert.equal(authCardHeadline({ state: "agent-running" }), "Authenticating…");
    assert.equal(authCardHeadline({ state: "manual-waiting" }), "Manual sign-in required.");
    assert.equal(authCardHeadline({ state: "setup-failed" }), "Could not start sign-in. Retry sign-in or cancel.");
    assert.equal(authCardHeadline({ state: "auth-failed", failure: "establishment-failed" }), "Establishment did not complete.");
    assert.equal(authCardHeadline({ state: "auth-failed", failure: "method-failed" }), "Sign-in did not complete.");
    assert.equal(authCardHeadline({ state: "auth-failed" }), "Sign-in did not complete.");
    assert.equal(
      restartCopy({ agentName: "claude", agentDisplayName: "Claude", cwd: "/work" }),
      "Restart Claude in /work? The running turn stops immediately.",
    );
    assert.equal(
      restartCopy({ agentName: "claude", agentDisplayName: "", cwd: "/work" }),
      "Restart claude in /work? The running turn stops immediately.",
    );
  });

  it("keeps the other-tab notice sentences byte-identical", () => {
    assert.equal(messageText("tab.created", { title: "Chat A" }), "Created in another tab: Chat A.");
    assert.equal(messageText("tab.renamed", { title: "Chat A" }), "Renamed in another tab: Chat A.");
    assert.equal(messageText("tab.answered", { title: "Chat A" }), "Answered in another tab: Chat A.");
    assert.equal(messageText("tab.stopped", { title: "Chat A" }), "Stopped in another tab: Chat A.");
  });

  it("keeps the stop-reason notices byte-identical", () => {
    assert.deepEqual(STOP_REASON_NOTICES, {
      refusal: { text: "Turn ended: the agent declined this request.", tone: "error" },
      max_tokens: { text: "Turn ended: token limit reached.", tone: "warning" },
      max_turn_requests: { text: "Turn ended: tool-call limit reached.", tone: "warning" },
    });
  });

  it("keeps the inactivity warning sentence byte-identical", () => {
    assert.equal(
      messageText("turn.stalled", { thresholdSeconds: 300, secondsSinceProgress: 450.4 }),
      "No agent activity for 450s (inactivity warning after 300s). The agent may still be working — this is not proof of a problem.",
    );
  });

  it("keeps the connection and handover statuses byte-identical", () => {
    assert.equal(messageText("connection.connecting"), "Connecting to the server…");
    assert.equal(messageText("connection.not-authorized"), "Not authorized");
    assert.equal(messageText("connection.disconnected"), "Disconnected");
    assert.equal(messageText("connection.reconnecting"), "Reconnecting…");
    assert.equal(messageText("connection.unreachable"), "Server unreachable — retrying…");
    assert.equal(messageText("chat.loading"), "Loading conversation…");
    assert.equal(messageText("clone.used"), "This duplicate request was already used. Nothing was copied.");
    assert.equal(messageText("clone.expired"), "The duplicate request expired. Duplicate the tab again from the original tab.");
    assert.equal(messageText("tab.superseded"), "Read-only: a newer connection took over this tab.");
    assert.equal(messageText("tab.evicted"), "This tab's saved context was released. The view starts fresh.");
    assert.equal(messageText("tab.stale"), "This conversation could not be refreshed. Reload the page to continue.");
    assert.equal(messageText("tab.ended-while-away"), "The selected conversation ended while this tab was away.");
    assert.equal(messageText("tab.ended-with-title", { title: "Chat A" }), "The conversation ended while this tab was away: Chat A.");
  });

  it("keeps the duplicate statuses byte-identical", () => {
    assert.equal(messageText("duplicate.opening"), "Opening a duplicate tab…");
    assert.equal(messageText("duplicate.blocked"), "Could not open a new tab. Allow pop-ups for this site, then try again.");
    assert.equal(messageText("duplicate.opened"), "Opened a duplicate tab.");
    assert.equal(messageText("duplicate.retry"), "Could not duplicate this tab. Try again.");
    assert.equal(messageText("duplicate.expired"), "The duplicate request expired. Try again.");
    assert.equal(messageText("duplicate.failed", { reason: "boom" }), "Could not duplicate this tab: boom.");
  });

  it("keeps the receipt and delivery sentences byte-identical", () => {
    assert.equal(messageText("delivery.sending"), "Sending…");
    assert.equal(messageText("delivery.accepted"), "The message was accepted.");
    assert.equal(messageText("delivery.not-accepted"), "The server did not accept this message. It is still in the composer.");
    assert.equal(messageText("delivery.unconfirmed-acceptance"), "Acceptance was not confirmed. The message is still in the composer.");
    assert.equal(deliverySentence(0), "");
    assert.equal(deliverySentence(1), "Delivery could not be confirmed. The message was not sent again.");
    assert.equal(deliverySentence(3), "Delivery could not be confirmed for 3 messages. They were not sent again.");
    assert.equal(
      messageText("delivery.failed", { reason: undefined, restored: true }),
      "This message was not sent. The text is back in the composer.",
    );
    assert.equal(
      messageText("delivery.failed", { reason: undefined, restored: false }),
      "This message was not sent. The text is kept in this tab.",
    );
    assert.equal(
      messageText("delivery.failed", { reason: "agent offline", restored: true }),
      "This message was not sent: agent offline. The text is back in the composer.",
    );
    assert.equal(
      messageText("delivery.failed", { reason: "agent offline", restored: false }),
      "This message was not sent: agent offline. The text is kept in this tab.",
    );
    assert.equal(RESTORE_SUCCESS, "Restored the unsent message.");
    assert.equal(RESTORE_REFUSED_DRAFT, "This tab's draft is newer. Clear it to restore the unsent message.");
    assert.equal(RESTORE_ORIGIN_GONE, "That conversation is no longer open.");
    assert.equal(RESTORE_ORIGIN_ENDED, "That conversation is no longer open. The unsent message is kept in this tab.");
  });

  it("keeps the attachment refusal sentences byte-identical", () => {
    assert.equal(
      WHOLE_SEND_REFUSAL_SENTENCE,
      "This message could not be sent: an attachment can't be represented for this agent. Your text, attachments and files are still here. Remove or replace the attachment, then send again.",
    );
    assert.equal(
      URI_ONLY_REFUSAL_SENTENCE,
      "Image not attached: file paths copied from a file manager can't be attached here. Choose the file again with Attach files.",
    );
    assert.equal(BYTES_UNAVAILABLE_SENTENCE, "This attachment's bytes are unavailable. The message is still in Failed to send; re-add the file before sending.");
    assert.equal(
      STOP_BYTES_UNAVAILABLE_SENTENCE,
      "This stopped draft has attachments that cannot be recovered here. Discard the stopped work to remove them, or re-add the files after recovering.",
    );
    assert.equal(SNAPSHOT_UNAVAILABLE_SENTENCE, "Bytes are unavailable on this connection. Remove the attachment or re-add the file.");
    assert.equal(RESTART_UNAVAILABLE_SENTENCE, "Attachment bytes are unavailable after the server restarted. Re-add the file to send it.");
    assert.equal(messageText("send.restart-unavailable"), "Attachment bytes are unavailable after the server restarted. Re-add the file to send it.");
  });

  it("keeps the files, captured and upload refusal sentences byte-identical (4F)", () => {
    assert.equal(
      messageText("files.refused", { reason: "missing", request: "read", path: "gone.txt" }),
      "File not found. gone.txt is no longer in this project.",
    );
    assert.equal(
      messageText("files.refused", { reason: "missing", request: "list", path: "src" }),
      "Folder not found. This folder is no longer in the project.",
    );
    assert.equal(
      messageText("files.refused", { reason: "outside-project", request: "read" }),
      "Outside project. This location is outside the selected project and cannot be opened.",
    );
    assert.equal(
      messageText("files.refused", { reason: "unavailable", request: "list", path: "" }),
      "Files unavailable. The server did not answer the file request. Try Refresh files.",
    );
    assert.deepEqual(CAPTURED_REFUSAL_TEXT, {
      missing: "Captured diff unavailable. The stored diff content is missing.",
      truncated: "Captured diff unavailable. The stored diff content was truncated when it was captured.",
      stale: "Captured diff unavailable. Try Review diff again.",
      unavailable: "Captured diff unavailable. Try Review diff again.",
      "child-scope-unavailable": "Captured diff unavailable for this item.",
    });
    assert.equal(messageText("captured.copy-failed"), "Copy failed.");
    assert.equal(messageText("attachment.not-added", { kind: "file", reason: "not audio" }), "File not attached: not audio");
    assert.equal(messageText("attachment.not-added", { kind: "image", reason: "not a bitmap" }), "Image not attached: not a bitmap");
    assert.equal(
      messageText("attachment.upload-cap", { kind: "file", via: "file", max: 20 }),
      "File not attached: Only 20 attachments per chat — the file was not added.",
    );
    assert.equal(
      messageText("attachment.upload-cap", { kind: "image", via: "pasted-image", max: 20 }),
      "Image not attached: Only 20 attachments per chat — the pasted image was not added.",
    );
    assert.equal(messageText("attachment.cap", { dropped: 1, max: 20 }), "Only 20 attachments per chat — 1 file was not added.");
    assert.equal(messageText("attachment.cap", { dropped: 2, max: 20 }), "Only 20 attachments per chat — 2 files were not added.");
    assert.equal(messageText("attachment.unknown", { count: 1 }), "One attachment could not be found and was not sent.");
    assert.equal(messageText("attachment.unknown", { count: 3 }), "3 attachments could not be found and were not sent.");
  });

  it("keeps the stop sentences byte-identical", () => {
    assert.equal(messageText("stop.conversation-stopped", { cleared: 0, hasFailed: false }), "Conversation stopped.");
    assert.equal(messageText("stop.conversation-stopped", { cleared: 1, hasFailed: false }), "Conversation stopped. Cleared 1 queued message.");
    assert.equal(messageText("stop.conversation-stopped", { cleared: 2, hasFailed: false }), "Conversation stopped. Cleared 2 queued messages.");
    assert.equal(
      messageText("stop.conversation-stopped", { cleared: 0, hasFailed: true }),
      "Conversation stopped. Failed messages are still available.",
    );
    assert.equal(
      messageText("stop.conversation-stopped", { cleared: 2, hasFailed: true }),
      "Conversation stopped. Cleared 2 queued messages. Failed messages are still available.",
    );
    assert.equal(messageText("stop.successor", { title: "Chat A", successor: "Chat B" }), "Stopped Chat A. Showing Chat B.");
    assert.equal(
      messageText("stop.successor-launcher", { title: "Chat A" }),
      "Stopped Chat A. No other conversation is open; showing the new-conversation launcher.",
    );
    assert.equal(
      messageText("stop.unconfirmed", { reason: "timeout" }),
      "Stop was not confirmed — the agent process may still be running (timeout).",
    );
  });

  it("keeps the aggregate and prompt delivery notices byte-identical", () => {
    assert.equal(messageText("turn.cancelled"), "turn cancelled");
    assert.equal(messageText("load.cancelled"), "Load cancelled");
    assert.equal(messageText("item.not-stoppable"), "This item can no longer be stopped.");
    assert.equal(messageText("item.stop-not-accepted"), "The agent did not accept the stop request.");
    assert.equal(messageText("queue.cleared-closed"), "Queued messages cleared: this chat was closed.");
    assert.equal(messageText("prompt.failed", { detail: "not sent: cancelled" }), "prompt failed: not sent: cancelled");
    assert.equal(messageText("agent.v1-fallback"), "Agent speaks ACP v1; reconnected with v1");
    assert.equal(messageText("session.earlier-unavailable"), "⚠ Earlier messages unavailable");
    assert.equal(
      messageText("session.earlier-unavailable-detail"),
      "This session resumed without a transcript. The agent still has the context.",
    );
    assert.equal(messageText("session.gone-open"), "This session no longer exists on the agent side. It was removed from local history.");
    assert.equal(
      messageText("session.open-failed", { reason: "boom" }),
      "Couldn't load this session: boom. Some observed updates may have been retained.",
    );
    assert.equal(
      messageText("session.gone-restore"),
      "The previous session no longer exists on the agent side. It was removed from local history.",
    );
    assert.equal(
      messageText("session.restore-failed", { reason: "boom" }),
      "Couldn't restore the previous session: boom. The previous transcript is intact.",
    );
    assert.equal(messageText("session.restore-cancelled"), "Session restoration cancelled — the previous transcript is intact");
    assert.equal(
      messageText("session.restore-unsupported"),
      "session/load and session/resume are not advertised — the previous session cannot be restored; start a new chat to continue in a fresh session",
    );
    assert.equal(
      messageText("session.reopen-unsupported-v1"),
      "session/load is not advertised by this connection — the session cannot be reopened",
    );
    assert.equal(
      messageText("session.reopen-unsupported-v2"),
      "session/resume is not advertised by this connection — the session cannot be reopened",
    );
    assert.equal(
      messageText("session.resume-unsupported"),
      "session/resume is not advertised by this connection — the session cannot be resumed",
    );
  });

  it("keeps the VS Code native message strings byte-identical", () => {
    assert.equal(messageText("agents.remove-hint"), "Right-click an agent row in the Agents view to remove it.");
    assert.equal(
      messageText("log.traffic-disabled"),
      "Traffic logging is disabled. Enabling it logs every JSON-RPC frame — frames can include sensitive content (prompts, file contents, credentials).",
    );
    assert.equal(messageText("session.list-only"), "This agent can list sessions but cannot reopen them.");
    assert.equal(
      messageText("chat.stop-close-failed", { title: "Chat A" }),
      "Stop and close failed for Chat A — the agent process may still be running.",
    );
    assert.equal(messageText("options.none-session"), "This agent has no session options.");
    assert.equal(messageText("options.none-model"), "This agent has no model options.");
    assert.equal(messageText("chats.none-open"), "No open chats.");
    assert.equal(messageText("chats.none-need-input"), "No conversations need input.");
  });

  it("keeps the tree/palette command and agent-management sentences byte-identical (4G)", () => {
    assert.equal(messageText("chat.already-closed"), "This conversation has closed");
    assert.equal(
      messageText("history.forget-live"),
      "Only sessions stored in local history can be forgotten; live-listed sessions are managed by the agent.",
    );
    assert.equal(
      messageText("history.forget-needs-row"),
      "Forget Session needs a local history row: select a session under an agent in the Agents view and use its context menu.",
    );
    assert.equal(
      messageText("history.forget-stale"),
      "That session is no longer in local history for the selected folder.",
    );
    assert.equal(messageText("history.copy-needs-row"), "Copy Session ID needs a session row in the Agents view.");
    assert.equal(messageText("history.copy-failed"), "Couldn't copy the session ID to the clipboard.");
    assert.equal(
      messageText("history.load-more-needs-row"),
      "Load More Sessions needs the 'Load more…' row of an agent in the Agents view.",
    );
    assert.equal(messageText("history.load-more-stale"), "That listing belongs to a previous history folder.");
    assert.equal(messageText("history.load-more-unavailable"), "No live session listing to continue for that agent.");
    assert.equal(messageText("agents.edit-not-found", { agent: "nobs" }), 'Agent "nobs" not found.');
    assert.equal(
      messageText("agents.edit-bad-args", { agent: "nobs" }),
      'Cannot pre-fill the args of "nobs" — the stored agent definition is malformed (args must be an array of strings). Edit the setting "schaltpult.agents" to fix it.',
    );
    assert.equal(
      messageText("agents.added", { name: "nobs", scope: "user settings" }),
      'Added "nobs" to user settings. Env and further fields live under schaltpult.agents in Settings.',
    );
    assert.equal(
      messageText("agents.saved", { name: "nobs", scope: "folder settings" }),
      'Saved "nobs" to folder settings. Env and further fields live under schaltpult.agents in Settings.',
    );
    assert.equal(
      messageText("agents.remove-default-only", { agent: "nobs" }),
      '"nobs" ships with the extension — nothing in your settings to remove.',
    );
    assert.equal(
      messageText("agents.remove-not-found", { agent: "nobs" }),
      'Agent "nobs" was not found in your settings.',
    );
    assert.equal(
      messageText("agents.remove-failed", { agent: "nobs", reason: "denied" }),
      'Removing "nobs" failed: denied',
    );
    assert.equal(
      messageText("agents.removed", { agent: "nobs", scope: "user settings" }),
      'Removed "nobs" from user settings.',
    );
    assert.equal(
      messageText("agents.removed", { agent: "nobs", scope: "user settings", revealed: "workspace settings" }),
      'Removed "nobs" from user settings. The workspace settings definition is now in effect.',
    );
  });
});
