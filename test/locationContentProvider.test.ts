import assert from "node:assert/strict";
import { ACP_LOCATION_SCHEME, createLocationService, type LocationUri } from "../src/vscode/locationContentProvider.js";
import { MAX_CONTENT_ENTRIES } from "../src/vscode/boundedContentStore.js";

function fixture(capture = async (_path: string) => ({ text: "unsaved buffer\nsecond", languageId: "typescript", label: "source.ts" })) {
  let provider!: { provideTextDocumentContent(uri: LocationUri): string | undefined };
  let disposed = 0;
  let tokens = 0;
  const shown: { uri: LocationUri; languageId: string; line?: number }[] = [];
  const service = createLocationService({
    capture,
    registerContentProvider(scheme, p) { assert.equal(scheme, ACP_LOCATION_SCHEME); provider = p; return { dispose() { disposed++; } }; },
    showText: async (uri, languageId, line) => { shown.push({ uri, languageId, line }); },
    randomToken: () => `opaque-${++tokens}`,
  });
  return { service, shown, read: (uri: LocationUri) => provider.provideTextDocumentContent(uri), disposed: () => disposed };
}

describe("captured location content provider", () => {
  it("shows a custom read-only scheme with host-captured buffer, language and requested line", async () => {
    const f = fixture();
    await f.service.openLocation("/host/source.ts", 9);
    assert.deepEqual(f.shown, [{ uri: { scheme: ACP_LOCATION_SCHEME, path: "/source.ts", query: "opaque-1" }, languageId: "typescript", line: 9 }]);
    assert.equal(f.read(f.shown[0].uri), "unsaved buffer\nsecond");
    f.service.registration.dispose();
  });
  it("never loads unknown tokens or alternate scheme/path, and keeps separate snapshots", async () => {
    let text = "first";
    const f = fixture(async () => ({ text, languageId: "text", label: "source.ts" }));
    await f.service.openLocation("/host/source.ts");
    text = "second";
    await f.service.openLocation("/host/source.ts");
    const first = f.shown[0].uri;
    assert.equal(f.read(first), "first");
    assert.equal(f.read(f.shown[1].uri), "second");
    assert.equal(f.read({ ...first, query: "forged" }), undefined);
    assert.equal(f.read({ ...first, path: "/elsewhere" }), undefined);
    assert.equal(f.read({ ...first, scheme: "file" }), undefined);
    f.service.registration.dispose();
  });
  it("clears captures, unregisters exactly once and rejects use after disposal", async () => {
    const f = fixture();
    await f.service.openLocation("/host/source.ts");
    f.service.registration.dispose();
    f.service.registration.dispose();
    assert.equal(f.disposed(), 1);
    assert.equal(f.read(f.shown[0].uri), undefined);
    await assert.rejects(f.service.openLocation("/host/source.ts"), /disposed/);
  });
  it("does not register or show a capture that finishes after disposal", async () => {
    let finish!: (value: { text: string; languageId: string; label: string }) => void;
    const f = fixture(() => new Promise(resolve => { finish = resolve; }));
    const opening = f.service.openLocation("/host/source.ts");
    f.service.registration.dispose();
    finish({ text: "late", languageId: "text", label: "source.ts" });
    await assert.rejects(opening, /disposed/);
    assert.deepEqual(f.shown, []);
  });
  it("propagates capture failure without showing any editor", async () => {
    const f = fixture(async () => { throw new Error("cannot read"); });
    await assert.rejects(f.service.openLocation("/host/source.ts"), /cannot read/);
    assert.deepEqual(f.shown, []);
    f.service.registration.dispose();
  });
  it("F43: caps stored captures like the diff provider; re-requesting an evicted open document returns undefined", async () => {
    const f = fixture();
    for (let i = 0; i < MAX_CONTENT_ENTRIES; i += 1) await f.service.openLocation("/host/source.ts");
    const oldest = f.shown[0]!.uri;
    const newestBefore = f.shown.at(-1)!.uri;
    assert.equal(f.read(oldest), "unsaved buffer\nsecond");
    await f.service.openLocation("/host/source.ts");
    assert.equal(f.read(oldest), undefined, "the oldest capture was evicted past the cap");
    assert.equal(f.read(newestBefore), "unsaved buffer\nsecond");
    assert.equal(f.read(f.shown.at(-1)!.uri), "unsaved buffer\nsecond");
    f.service.registration.dispose();
  });
});

