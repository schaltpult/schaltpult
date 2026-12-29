// Shared attachment admission order and extension parsing.

import assert from "node:assert/strict";
import { admitAttachment, extensionOf, perFileByteCap } from "../src/attachments/admission.js";
import { MAX_CLIENT_FILE_BYTES, MAX_CLIENT_IMAGE_BYTES } from "../src/attachments/limits.js";
import type { AttachmentDraft } from "../src/attachments/attachmentDraft.js";

const copy = { count: "count", perFile: "perFile", total: "total" };
const draft = (size: number): AttachmentDraft => ({
  id: "a",
  name: "a.txt",
  size,
  kind: "file",
  bytes: new Uint8Array(size),
});

describe("attachment admission", () => {
  it("checks count, then per-file, then total budget with the caller's wording", () => {
    const caps = { maxCount: 2, perFileCap: 10, totalCap: 15 };
    assert.deepEqual(admitAttachment([draft(1), draft(1)], 20, caps, copy), { ok: false, rejection: "count" });
    assert.deepEqual(admitAttachment([], 11, caps, copy), { ok: false, rejection: "perFile" });
    assert.deepEqual(admitAttachment([draft(10)], 6, caps, copy), { ok: false, rejection: "total" });
    assert.deepEqual(admitAttachment([draft(10)], 5, caps, copy), { ok: true });
  });

  it("selects the per-file cap by kind", () => {
    assert.equal(perFileByteCap("image"), MAX_CLIENT_IMAGE_BYTES);
    assert.equal(perFileByteCap("file"), MAX_CLIENT_FILE_BYTES);
    assert.equal(perFileByteCap("audio"), MAX_CLIENT_FILE_BYTES);
  });

  it("extensionOf table: last dot, lowercase, no extension", () => {
    const cases: { name: string; expected: string }[] = [
      { name: "photo.PNG", expected: "png" },
      { name: "archive.tar.gz", expected: "gz" },
      { name: "noext", expected: "" },
      { name: "trailing.", expected: "" },
      { name: ".hidden", expected: "hidden" },
    ];
    for (const c of cases) assert.equal(extensionOf(c.name), c.expected, c.name);
  });
});
