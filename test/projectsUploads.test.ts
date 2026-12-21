// 55-06 (UP-06, T-55-20): the runtime-level release points of the host byte
// store. Tab-context eviction is the existing visible context release and may
// free only the evicted tab's draft and retained owners; chat-owned submission
// and failed bytes are untouchable there. Runtime end releases everything.
import assert from "node:assert/strict";
import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProjectRuntimes } from "../src/server/projects.js";
import type { ProjectRuntime } from "../src/server/projectTypes.js";
import { createProjectCatalog } from "../src/server/projectCatalog.js";
import type { TabOwner } from "../src/server/tabContext.js";
import type { ByteOwnership, DraftOwner, FailedOwner, SubmissionOwner } from "../src/application/byteOwnership.js";
import { noopLog } from "../src/util/log.js";


const bytesOf = (value: string): Uint8Array => new TextEncoder().encode(value);

const tabOwner = (tabId: string): TabOwner => ({
  tabId,
  notifySuperseded: () => {},
  deliverReceipt: () => {},
});

async function runtimeWith(limits: { maxDisconnected?: number }): Promise<ProjectRuntime> {
  const stateDir = await mkdtemp(join(tmpdir(), "acp-uploads-state-"));
  const projects = createProjectRuntimes(createProjectCatalog({ stateDir, log: noopLog }), {
    ...(limits.maxDisconnected === undefined ? {} : { tabContextLimits: { maxDisconnected: limits.maxDisconnected } }),
  });
  const selected = await projects.select(await realpath(await mkdtemp(join(tmpdir(), "acp-uploads-project-"))));
  assert.equal(selected.ok, true);
  if (!selected.ok) throw new Error("selection failed");
  return projects.get(selected.projectId)!;
}

function accept(store: ByteOwnership, owner: DraftOwner, name: string): string {
  const result = store.acceptClientFile(owner, { bytes: bytesOf(`body of ${name}`), fileName: name });
  assert.equal(result.ok, true);
  return result.ok ? result.id : "";
}

describe("55-06 runtime byte release points", () => {
  it("tab-context eviction releases only the evicted tab's draft and retained owners", async () => {
    const runtime = await runtimeWith({ maxDisconnected: 1 });
    const store = runtime.bytes();
    const contexts = runtime.tabContexts();
    const chatId = "chat-1";

    // Tab A: a live draft chip, a retained chip and, on the same chat, a
    // submission and a failed row — only the first two belong to tab A.
    const ownerA = tabOwner("conn-a");
    const tabA = contexts.mint(ownerA);
    const draftA = accept(store, { kind: "draft", tabId: tabA.token, chatId }, "a.txt");
    const retainedA = accept(store, { kind: "draft", tabId: tabA.token, chatId: "chat-2" }, "retained.txt");
    store.retainDrafts(tabA.token, "chat-2", "record-a");
    const submitted = accept(store, { kind: "draft", tabId: tabA.token, chatId: "chat-3" }, "submitted.txt");
    const submissionOwner: SubmissionOwner = { kind: "submission", chatId: "chat-3", actionId: "action-1" };
    store.transferOwner({ kind: "draft", tabId: tabA.token, chatId: "chat-3" }, submissionOwner);
    const failedBytes = accept(store, { kind: "draft", tabId: tabA.token, chatId: "chat-4" }, "failed.txt");
    const failedOwner: FailedOwner = { kind: "failed", chatId: "chat-4", actionId: "action-2" };
    store.transferOwner({ kind: "draft", tabId: tabA.token, chatId: "chat-4" }, failedOwner);
    assert.equal(store.size(), 4);

    assert.equal(contexts.detach(tabA.token, ownerA), true);
    const ownerB = tabOwner("conn-b");
    const tabB = contexts.mint(ownerB);
    const draftB = accept(store, { kind: "draft", tabId: tabB.token, chatId }, "b.txt");
    assert.equal(contexts.detach(tabB.token, ownerB), true, "the second detach overflows the cap and evicts tab A");

    assert.equal(contexts.get(tabA.token), undefined, "the least recently detached context is gone");
    assert.notEqual(contexts.get(tabB.token), undefined);
    assert.equal(store.ownerOf(draftA), undefined, "the evicted tab's draft chip is released");
    assert.equal(store.ownerOf(retainedA), undefined, "the evicted tab's retained chip is released");
    assert.deepEqual(store.ownerOf(submitted), submissionOwner, "a chat-owned submission survives tab eviction");
    assert.deepEqual(store.ownerOf(failedBytes), failedOwner, "a chat-owned failed row survives tab eviction");
    assert.deepEqual(store.ownerOf(draftB), { kind: "draft", tabId: tabB.token, chatId });

    await runtime.shutdown();
    assert.equal(store.size(), 0, "runtime end releases every remaining byte");
  });

  it("dispose releases every remaining byte", async () => {
    const runtime = await runtimeWith({});
    const store = runtime.bytes();
    accept(store, { kind: "draft", tabId: "conn-a", chatId: "chat-1" }, "a.txt");
    accept(store, { kind: "draft", tabId: "conn-b", chatId: "chat-2" }, "b.txt");
    assert.equal(store.size(), 2);

    runtime.dispose();
    assert.equal(store.size(), 0);
  });
});
