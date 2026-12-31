import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COMMAND_COPY, SHARED_TERMS, type CommandId } from "../src/presentation/commandCopy.js";

/** Sample params for every parameterised catalog string. */
const SAMPLE = {
  title: "Chat A",
  key: "Ctrl+F",
  count: 2,
  agent: "Agent",
  subject: "reasoning",
  files: 2,
  added: 3,
  removed: 4,
  queued: 2,
  next: 1,
  target: "Project A",
  label: "Background task",
  query: "retry",
  name: "Agent",
  chatsKey: "F9",
  newChatKey: "F4",
};

type Collected = { readonly path: string; readonly text: string };

function invoke(value: unknown): unknown {
  return typeof value === "function" ? (value as (params: typeof SAMPLE) => unknown)(SAMPLE) : value;
}

function collect(value: unknown, path: string, out: Collected[]): void {
  const resolved = invoke(value);
  if (typeof resolved === "string") {
    out.push({ path, text: resolved });
    return;
  }
  if (Array.isArray(resolved)) {
    resolved.forEach((item, index) => collect(item, `${path}[${index}]`, out));
    return;
  }
  if (resolved !== null && typeof resolved === "object") {
    for (const [key, child] of Object.entries(resolved)) collect(child, path === "" ? key : `${path}.${key}`, out);
  }
}

function catalogStrings(): readonly Collected[] {
  const out: Collected[] = [];
  collect(SHARED_TERMS, "SHARED_TERMS", out);
  collect(COMMAND_COPY, "COMMAND_COPY", out);
  return out;
}

const PACKAGE_COMMAND_COPY: Readonly<Record<string, CommandId>> = {
  "schaltpult.showLog": "native.showLog",
  "schaltpult.showTraffic": "native.showTraffic",
  "schaltpult.resetAll": "panel.resetSettings",
  "schaltpult.about": "native.about",
  "schaltpult.permissionRules": "panel.alwaysAllowed",
  "schaltpult.openSettings": "native.settings",
  "schaltpult.connectToAgent": "native.connectToAgent",
  // Agent-definition commands are native-only; the webview shares their labels.
  "schaltpult.addAgent": "agents.addDefinition",
  "schaltpult.removeAgent": "agents.removeDefinition",
  "schaltpult.editAgent": "agents.editDefinition",
  "schaltpult.debugAgentsConfig": "agents.debugDefinitions",
  "schaltpult.overview.newConversation": "chat.newFromOverview",
  "schaltpult.overview.findConversation": "command.findChat",
  "schaltpult.overview.nextInput": "chat.nextNeedingInput",
  "schaltpult.newConversation": "chat.new",
  "schaltpult.addSelectionToChat": "native.addSelectionToChat",
  "schaltpult.addFilesToChat": "native.addFileToChat",
  "schaltpult.switchChat": "command.switchChat",
  "schaltpult.cancelCurrentTurn": "turn.stop",
  "schaltpult.stopChat": "chat.stopAndClose",
  "schaltpult.openChatPanel": "native.openChatPanel",
  "schaltpult.openChatInEditor": "native.openChatInEditor",
  "schaltpult.moveChatToSidebar": "native.moveChatToSidebar",
  "schaltpult.setAgentMode": "native.setAgentMode",
  "schaltpult.setAgentModel": "native.setAgentModel",
  // Native-only session-tree commands.
  "schaltpult.chooseHistoryFolder": "history.chooseFolder",
  "schaltpult.copySessionId": "history.copySessionId",
  "schaltpult.forgetSession": "history.forgetSession",
  "schaltpult.loadMoreSessions": "history.loadMore",
  "schaltpult.refreshSessions": "history.refreshSessions",
};

const SMALL_WORDS = new Set(["a", "an", "and", "as", "at", "but", "by", "for", "from", "in", "into", "nor", "of", "on", "onto", "or", "over", "per", "the", "to", "up", "via", "with", "within"]);

function titleCase(label: string): string {
  const words = label.split(" ");
  return words.map((word, index) => {
    const lower = word.toLowerCase();
    if (word === word.toUpperCase() && word !== lower) return word;
    if (index > 0 && index < words.length - 1 && SMALL_WORDS.has(lower)) return lower;
    return word.charAt(0).toUpperCase() + word.slice(1);
  }).join(" ");
}

describe("command copy catalog", () => {
  it("keeps the decided wording", () => {
    const labels: Partial<Record<CommandId, string>> = {
      "chat.new": "New chat",
      "chat.newWithAgent": "New chat with this agent",
      "chat.rename": "Rename chat",
      "chat.markUnread": "Mark as unread",
      "chat.pin": "Pin chat to the top",
      "chat.unpin": "Unpin chat",
      "turn.stop": "Stop turn",
      "chat.restart": "Restart the agent",
      "chat.stopAndClose": "Stop and close chat",
      "chat.markAllRead": "Mark all read",
      "chat.nextNeedingInput": "Go to next chat needing input",
      "chat.fork": "Fork chat",
      "chat.forkAtMessage": "Fork or go back at a message",
      "message.editInNewFork": "Edit in new chat (fork)",
      "message.forkFromHere": "Fork from here",
      "message.rewind": "Edit here (rewind)",
      "transcript.find": "Find in this chat",
      "transcript.reviewChanges": "Review changes",
      "transcript.uncommittedChanges": "Uncommitted changes",
      "transcript.previousMessage": "Your previous message",
      "transcript.nextMessage": "Your next message",
      "transcript.ownMessages": "Your messages in this chat",
      "transcript.searchEarlier": "Search earlier messages",
      "prompts.saved": "Saved prompts",
      "transcript.saveMarkdown": "Save as Markdown",
      "transcript.writeInEditor": "Write in your editor",
      "transcript.quote": "Quote in message",
      "transcript.copy": "Copy from this chat",
      "transcript.attachFiles": "Attach files",
      "composer.sendLater": "Send later",
      "recovery.reconnect": "Reconnect the agent",
      "recovery.startNewSession": "Start a new session",
      "recovery.keepChat": "Keep this chat",
      "recovery.retryOpen": "Retry opening this session",
      "recovery.reconnectRestore": "Reconnect and restore",
      "child.stop": "Stop this subagent's work",
      "load.cancel": "Cancel loading",
      "auth.signIn": "Sign in to the agent",
      "auth.signOut": "Sign out of the agent",
      "auth.returnToChat": "Return to chat",
      "composer.sendNow": "Send now",
      "composer.queue": "Queue",
      "queue.send": "Send queued",
      "queue.discard": "Discard",
      "queue.clearAll": "Clear all",
      "queue.remove": "Remove",
      "turn.autoContinue": "Continue by itself after a usage limit",
      "turn.continueLater": "Continue later",
      "turn.continueNow": "Continue now",
      "turn.continueThen": "Continue then",
      "turn.dismiss": "Dismiss",
      "turn.autoApprove": "Auto-approve permission requests in this chat",
      "failedWork.recover": "Recover",
      "failedWork.retry": "Retry",
      "failedWork.discard": "Discard",
      "command.findChat": "Find chat",
      "chat.filter": "Filter chats",
      "agents.filter": "Filter agents and sessions",
      "command.switchChat": "Switch chat",
      "command.duplicate": "Duplicate tab",
      "panel.agentDefinitions": "Agent definitions",
      "panel.alwaysAllowed": "Always allowed",
      "panel.keyboardShortcuts": "Keyboard shortcuts",
      "panel.resetSettings": "Reset settings and state",
      "panel.sessionOptions": "Session options",
      "panel.backgroundTasks": "Background tasks",
      "panel.unsentTexts": "Unsent texts",
      "panel.messages": "Messages",
      "panel.files": "Files",
      "panel.savedSessions": "Saved sessions",
      "panel.thisTerminalClient": "This terminal client",
      "panel.continueInBrowser": "Continue in the browser",
      "panel.keepServer": "Quit, but keep the server running",
      "panel.stopServer": "Stop the server and quit",
      "panel.serverSettings": "Server settings",
    };
    for (const [id, label] of Object.entries(labels) as [CommandId, string][]) {
      assert.equal(COMMAND_COPY[id].label, label, id);
    }
    assert.equal(COMMAND_COPY["chat.rename"].thisChat, "Rename this chat");
    assert.equal(COMMAND_COPY["chat.stopAndClose"].question({ title: "Chat A" }), "Stop and close Chat A?");
    assert.equal(COMMAND_COPY["chat.stopAndClose"].questionThis, "Stop and close this chat?");
    assert.equal(COMMAND_COPY["chat.stopAndClose"].questionWithAgent({ title: "Chat A", agent: "Agent" }), "Stop and close Chat A (Agent)?");
    assert.equal(COMMAND_COPY["chat.stopAndClose"].closeReason, "This chat has a running turn or an unsent draft.");
    assert.equal(COMMAND_COPY["chat.stopAndClose"].confirm, "Stop and close");
    assert.equal(COMMAND_COPY["chat.stopAndClose"].cancel, "Keep open");
    assert.equal(COMMAND_COPY["chat.stopAndClose"].accessibleName, "Close: stop and close this chat");
    assert.equal(COMMAND_COPY["chat.restart"].question, "Restart the agent?");
    assert.equal(COMMAND_COPY["chat.restart"].confirm, "Restart now");
    assert.equal(COMMAND_COPY["chat.restart"].cancel, "Keep waiting");
    assert.equal(COMMAND_COPY["turn.stop"].tooltip({ key: "Esc" }), "Stop turn (Esc)");
    assert.equal(COMMAND_COPY["auth.signOut"].warning, "It may end chats that are already running.");
    assert.equal(COMMAND_COPY["agents.deleteSession"].label, "Delete session at the agent");
    assert.equal(COMMAND_COPY["panel.displayOf"].label({ subject: "tool calls" }), "Display of tool calls");
    assert.equal(COMMAND_COPY["child.stop"].question, "Stop this subagent's work?");
    assert.equal(COMMAND_COPY["child.stop"].confirm, "Stop work");
    assert.equal(COMMAND_COPY["child.stop"].cancel, "Keep working");
    assert.equal(COMMAND_COPY["child.stop"].progress, "Stopping…");
    assert.equal(COMMAND_COPY["panel.resetSettings"].title, "Reset Schaltpult settings and state");
    assert.equal(COMMAND_COPY["transcript.writeInEditor"].surfaces.vscode, "Write in an editor tab");
    assert.equal(COMMAND_COPY["chat.new"].surfaces.terminal, "New chat in this project");
    assert.equal(SHARED_TERMS.sidebar.gone, "This is not shown in the chat. Its display may be set to hidden.");
  });

  it("counts needs input with one shared function", () => {
    assert.equal(SHARED_TERMS.counts.needsInput({ count: 1 }), "1 needs input");
    assert.equal(SHARED_TERMS.counts.needsInput({ count: 2 }), "2 need input");
  });

  it("uses one spelling for on and off marks in the terminal menu", () => {
    assert.equal(COMMAND_COPY["turn.autoContinue"].choices[0].label, SHARED_TERMS.marks.off);
    assert.equal(SHARED_TERMS.marks.on, "On");
  });

  it("contains no ellipsis, three dots or ampersand except progress text", () => {
    for (const { path, text } of catalogStrings()) {
      if (path.endsWith(".progress")) continue;
      assert.ok(!text.includes("…"), `${path}: ${text}`);
      assert.ok(!text.includes("..."), `${path}: ${text}`);
      assert.ok(!text.includes("&"), `${path}: ${text}`);
    }
  });

  it("does not say conversation", () => {
    /** Content meaning ("Shorten the conversation") may stay, keyed by path. */
    const allowed = new Set<string>();
    for (const { path, text } of catalogStrings()) {
      if (allowed.has(path)) continue;
      assert.ok(!/conversation/i.test(text), `${path}: ${text}`);
    }
  });

  it("gives each accessible name its visible label", () => {
    for (const [id, entry] of Object.entries(COMMAND_COPY) as [CommandId, Record<string, unknown>][]) {
      const accessible = invoke(entry.accessibleName);
      if (typeof accessible !== "string") continue;
      const visible = entry.short ?? entry.label;
      assert.equal(typeof visible, "string", id);
      assert.ok(accessible.toLowerCase().includes((visible as string).toLowerCase()), `${id}: "${accessible}" does not contain "${visible as string}"`);
    }
  });

  it("matches the package.json command titles and category", () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, "..", "..", "package.json"), "utf8")) as {
      contributes: { commands: { command: string; title: string; category?: string }[] };
    };
    assert.deepEqual(
      pkg.contributes.commands.map(command => command.command).sort(),
      Object.keys(PACKAGE_COMMAND_COPY).sort(),
      "every contributed command has a catalog mapping",
    );
    for (const command of pkg.contributes.commands) {
      const id = PACKAGE_COMMAND_COPY[command.command];
      assert.ok(id !== undefined, command.command);
      assert.equal(command.category, "Schaltpult", `${command.command} category`);
      assert.ok(!command.title.startsWith("Schaltpult: "), `${command.command} has no hard-coded prefix`);
      const label = COMMAND_COPY[id].label;
      if (typeof label !== "string") assert.fail(`${command.command} maps to a parameterised label`);
      const expected = titleCase(label);
      assert.ok(
        command.title === expected || command.title === `${expected}…`,
        `${command.command}: "${command.title}" is not Title Case of "${label}" ("${expected}")`,
      );
    }
  });

  it("rejects unknown command ids at compile time", () => {
    // @ts-expect-error unknown catalog id
    const unknown = COMMAND_COPY["chat.doesNotExist"];
    assert.equal(unknown, undefined);
  });
});
