// 55-01 (T-55-01/T-55-02): the browser attach authority matrix. Every
// smuggling shape — a path, a client handle, raw bytes, a foreign project or
// chat, a malformed body, an oversize name/id — is refused before dispatch
// leaves the store-spy call count at zero; the native dialog command stays
// unauthorized.
import assert from "node:assert/strict";
import { validateCommandAuthority } from "../src/server/commandAuthority.js";
import type { AuthorityFacts } from "../src/server/authority/types.js";
import type { PanelHostState } from "../src/wire/intentValidator.js";

const tabId = "0123456789abcdef";

type Facts = AuthorityFacts;

function makeFacts(overrides: Partial<AuthorityFacts> = {}): Facts {
  return {
    lease: () => "active",
    tabId: () => tabId,
    boundProjectId: () => undefined,
    projectExists: projectId => projectId === "p1",
    chatExists: (projectId, chatId) => projectId === "p1" && chatId === "c1",
    generationOf: (projectId, chatId) => (projectId === "p1" && chatId === "c1" ? 3 : undefined),
    turnTokenOf: () => undefined,
    requestOwnerOf: () => "unknown",
    authRetryable: () => false,
    authFlowState: () => undefined,
    ...overrides,
  };
}

function chatState(): PanelHostState {
  return {
    view: "show-chat",
    chatId: "c1",
    live: true,
    crashed: false,
    openChatIds: ["c1"],
    pendingCloseChatId: undefined,
    pendingForm: undefined,
    pendingRemoveAgent: undefined,
    authFlow: undefined,
    pendingInteractions: [],
  };
}

/** Stand-in for the handler's byte-store call: only an authorized attach
 * envelope would ever reach it. */
const store = { accepts: 0 };

function authorize(envelope: Record<string, unknown>, facts: Facts = makeFacts()) {
  const verdict = validateCommandAuthority(envelope, facts, chatState());
  if (verdict.ok && verdict.command.command === "chat/attach-client-file") store.accepts++;
  return verdict;
}

const BASE64 = Buffer.from("hi").toString("base64");

const attachEnvelope = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  command: "chat/attach-client-file",
  projectId: "p1",
  tabId,
  chatId: "c1",
  bytesBase64: BASE64,
  name: "notes.txt",
  mimeType: "text/plain",
  ...extra,
});

const removeEnvelope = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  command: "chat/attach-remove",
  projectId: "p1",
  tabId,
  chatId: "c1",
  attachmentId: "up-aaaaaaaa-1",
  ...extra,
});

describe("upload authority: browser attach commands are authorized", () => {
  it("accepts a bounded attach-client-file envelope for a known chat", () => {
    const verdict = authorize(attachEnvelope());
    assert.equal(verdict.ok, true);
    if (!verdict.ok) return;
    assert.deepEqual(verdict.command.target, { kind: "chat", projectId: "p1", chatId: "c1" });
    assert.equal(verdict.command.command, "chat/attach-client-file");
  });

  it("accepts a bounded attach-remove envelope for a known chat", () => {
    const verdict = authorize(removeEnvelope());
    assert.equal(verdict.ok, true);
    if (!verdict.ok) return;
    assert.deepEqual(verdict.command.target, { kind: "chat", projectId: "p1", chatId: "c1" });
    assert.equal(verdict.command.command, "chat/attach-remove");
  });
});

/** A refusal must leave the handler's byte store untouched. */
function refusedNoStoreEffect(envelope: Record<string, unknown>, facts: Facts = makeFacts(), label?: string) {
  const before = store.accepts;
  const verdict = authorize(envelope, facts);
  assert.equal(verdict.ok, false, label);
  assert.equal(store.accepts, before, `${label ?? envelope.command as string} reached the byte store`);
  return verdict;
}

describe("upload authority: refusals reach no store effect", () => {
  it("refuses every path, handle, byte or id smuggle on the attach envelope", () => {
    for (const key of ["fsPath", "path", "handle", "uri", "bytes", "attachmentIds"]) {
      refusedNoStoreEffect(attachEnvelope({ [key]: "/tmp/secret.txt" }), makeFacts(), key);
    }
  });

  it("refuses an unknown chat", () => {
    const verdict = refusedNoStoreEffect(attachEnvelope({ chatId: "chat-unknown" }));
    assert.match(!verdict.ok ? verdict.reason : "", /unknown chat/);
  });

  it("refuses a connection bound to another project", () => {
    const verdict = refusedNoStoreEffect(attachEnvelope(), makeFacts({ boundProjectId: () => "p2" }));
    assert.match(!verdict.ok ? verdict.reason : "", /bound to another project/);
  });

  it("refuses a malformed base64 body", () => {
    refusedNoStoreEffect(attachEnvelope({ bytesBase64: "!!!!" }));
  });

  it("refuses a name over 256 characters", () => {
    refusedNoStoreEffect(attachEnvelope({ name: `${"n".repeat(257)}.txt` }));
  });

  it("refuses a declared mime over 64 characters", () => {
    refusedNoStoreEffect(attachEnvelope({ mimeType: "text/plain; charset=" + "x".repeat(64) }));
  });

  it("refuses a body over the transport bound before any decode", () => {
    refusedNoStoreEffect(attachEnvelope({ bytesBase64: "A".repeat(11_200_001) }));
  });

  it("refuses an attachment id over 128 characters", () => {
    refusedNoStoreEffect(removeEnvelope({ attachmentId: "a".repeat(129) }));
  });

  it("still refuses the native dialog command", () => {
    const verdict = refusedNoStoreEffect({ command: "chat/attach", projectId: "p1", tabId, chatId: "c1" });
    assert.match(!verdict.ok ? verdict.reason : "", /unsupported command/);
  });

  it("refuses chat/send with 21 ids or a non-string id", () => {
    const send = (attachmentIds: unknown): Record<string, unknown> => ({
      command: "chat/send",
      projectId: "p1",
      tabId,
      chatId: "c1",
      text: "hi",
      attachmentIds,
    });
    refusedNoStoreEffect(send(Array.from({ length: 21 }, (_, i) => `up-aaaaaaaa-${i}`)), makeFacts(), "21 ids");
    refusedNoStoreEffect(send(["up-aaaaaaaa-1", 7]), makeFacts(), "non-string id");
  });
});

// 55-03 (UP-01/UP-03): real-byte paste is authorized only through the strict
// key policy; every refusal leaves the byte store spy at zero calls.
const pasteEnvelope = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  command: "chat/attach-paste-image",
  projectId: "p1",
  tabId,
  chatId: "c1",
  bytesBase64: BASE64,
  ...extra,
});

const PASTE_BASE64 = Buffer.from("hi").toString("base64");

function pasteAuthorize(envelope: Record<string, unknown>, facts: Facts = makeFacts()) {
  const verdict = validateCommandAuthority(envelope, facts, chatState());
  if (verdict.ok && verdict.command.command === "chat/attach-paste-image") store.accepts++;
  return verdict;
}

function pasteRefusedNoStoreEffect(envelope: Record<string, unknown>, facts: Facts = makeFacts(), label?: string) {
  const before = store.accepts;
  const verdict = pasteAuthorize(envelope, facts);
  assert.equal(verdict.ok, false, label);
  assert.equal(store.accepts, before, `${label ?? "paste"} reached the byte store`);
  return verdict;
}

describe("upload authority: paste envelopes are fail-closed", () => {
  it("accepts a bounded paste envelope and projects a chat target", () => {
    const verdict = pasteAuthorize(pasteEnvelope({ bytesBase64: PASTE_BASE64 }));
    assert.equal(verdict.ok, true);
    if (!verdict.ok) return;
    assert.equal(verdict.command.command, "chat/attach-paste-image");
    assert.deepEqual(verdict.command.target, { kind: "chat", projectId: "p1", chatId: "c1" });
  });

  it("refuses path, handle, uri and unknown keys before dispatch", () => {
    for (const key of ["fsPath", "path", "uri", "handle", "unknown"]) {
      pasteRefusedNoStoreEffect(pasteEnvelope({ [key]: "/tmp/secret.png" }), makeFacts(), key);
    }
  });

  it("refuses a body over the transport bound and malformed base64", () => {
    pasteRefusedNoStoreEffect(pasteEnvelope({ bytesBase64: "A".repeat(11_200_001) }));
    pasteRefusedNoStoreEffect(pasteEnvelope({ bytesBase64: "!!!!" }));
  });

  it("refuses over-length fileName and mime", () => {
    pasteRefusedNoStoreEffect(pasteEnvelope({ fileName: "x".repeat(257) }));
    pasteRefusedNoStoreEffect(pasteEnvelope({ mime: "image/png; x=" + "y".repeat(64) }));
  });

  it("refuses an unknown chat and a connection bound to another project", () => {
    pasteRefusedNoStoreEffect(pasteEnvelope({ chatId: "chat-unknown" }));
    pasteRefusedNoStoreEffect(pasteEnvelope(), makeFacts({ boundProjectId: () => "p2" }));
  });

});

describe("upload authority: URI-only paste (55-04)", () => {
  const uriEnvelope = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    command: "chat/attach-paste-uri",
    projectId: "p1",
    tabId,
    chatId: "c1",
    uri: "file:///tmp/x.png",
    ...extra,
  });

  it("authorizes a bounded uri for a known chat but never exposes it as an image intent", () => {
    const verdict = validateCommandAuthority(uriEnvelope(), makeFacts(), chatState());
    assert.equal(verdict.ok, true);
    if (!verdict.ok) return;
    assert.equal(verdict.command.command, "chat/attach-paste-uri");
    assert.deepEqual(verdict.command.target, { kind: "chat", projectId: "p1", chatId: "c1" });
  });

  it("refuses fsPath, path, handle and unknown keys before dispatch", () => {
    const before = store.accepts;
    for (const key of ["fsPath", "path", "handle", "unknown"]) {
      const verdict = validateCommandAuthority(uriEnvelope({ [key]: "/tmp/secret.png" }), makeFacts(), chatState());
      assert.equal(verdict.ok, false, key);
      assert.equal(store.accepts, before, "no byte store call");
    }
  });

  it("refuses an over-long, non-file and empty uri", () => {
    const before = store.accepts;
    for (const uri of [`file://${"x".repeat(4_100)}`, "https://example.com/x.png", ""]) {
      const verdict = validateCommandAuthority(uriEnvelope({ uri }), makeFacts(), chatState());
      assert.equal(verdict.ok, false, `uri=${uri.slice(0, 20)}`);
      assert.equal(store.accepts, before);
    }
  });

  it("refuses an unknown chat and a foreign project", () => {
    const before = store.accepts;
    assert.equal(validateCommandAuthority(uriEnvelope({ chatId: "chat-unknown" }), makeFacts(), chatState()).ok, false);
    assert.equal(validateCommandAuthority(uriEnvelope(), makeFacts({ boundProjectId: () => "p2" }), chatState()).ok, false);
    assert.equal(store.accepts, before);
  });
});
