// Shared client-side file-kind classification and per-kind size cap for the
// composer's Attach picker and clipboard paste pre-gate.

import assert from "node:assert/strict";
import {
  fileSizeCap,
  isImageFile,
  MAX_FILE_BYTES,
  MAX_IMAGE_FILE_BYTES,
} from "../src/webview/composerPaste.js";

describe("composer file-kind classification", () => {
  it("classifies by sniffable extension, sniffable mime, or extension-less image/*", () => {
    const cases: Array<{ name: string; type?: string; image: boolean }> = [
      { name: "photo.png", image: true },
      { name: "PHOTO.JPG", image: true },
      { name: "anim.gif", type: "application/octet-stream", image: true },
      { name: "scan.jpeg", image: true },
      { name: "pic.webp", type: "", image: true },
      { name: ".png", image: true },
      { name: "a.b.png", image: true },
      { name: "shot", type: "image/png", image: true },
      { name: "shot", type: "image/webp", image: true },
      { name: "shot", type: "image/bmp", image: true },
      { name: "data.bin", type: "image/png", image: true },
      { name: "notes.txt", type: "text/plain", image: false },
      { name: "archive.tar.gz", image: false },
      { name: "a.", image: false },
      { name: "a.", type: "image/png", image: true },
      { name: "", type: "image/png", image: true },
      { name: "", image: false },
      { name: "file", type: undefined, image: false },
      { name: "file", type: "", image: false },
      { name: "file", type: "image/", image: true },
    ];
    for (const c of cases) {
      assert.equal(isImageFile(c), c.image, JSON.stringify(c));
    }
  });

  it("applies the 8 MiB image cap and the 2 MiB other cap", () => {
    assert.equal(fileSizeCap({ name: "photo.png", type: "image/png" }), MAX_IMAGE_FILE_BYTES);
    assert.equal(fileSizeCap({ name: "notes.txt", type: "text/plain" }), MAX_FILE_BYTES);
    assert.equal(fileSizeCap({ name: "shot", type: "image/jpeg" }), MAX_IMAGE_FILE_BYTES);
    assert.equal(fileSizeCap({ name: "shot", type: "" }), MAX_FILE_BYTES);
  });
});
