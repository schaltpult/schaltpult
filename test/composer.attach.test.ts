// Attach: hidden local file input driving the OS picker and client-side file reads.

import assert from "node:assert/strict";
import { renderer, type Element as FakeElement } from "./support/fakeDom.js";
import { settle } from "./support/ticks.js";
import { composerButton as button, composerChat as chat, composerInput as input } from "./support/composerDom.js";

// 09-05 (D9-10): Attach drives a hidden <input type=file multiple> — the
// webview runs locally even for remote workspaces, so this opens the LOCAL OS
// picker in both local and remote. Bytes are read client-side and handed to
// the host once; the renderer never keeps them.
describe("09-05: Attach → hidden local file input (D9-10)", () => {
  const toBuf = (s: string): ArrayBuffer => {
    const b = Buffer.from(s, "utf8");
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  };
  const fakeFile = (name: string, text: string, type?: string): {
    name: string; size: number; type?: string; arrayBuffer(): Promise<ArrayBuffer>;
  } => ({
    name,
    size: Buffer.from(text, "utf8").length,
    ...(type !== undefined ? { type } : {}),
    arrayBuffer: async () => toBuf(text),
  });

  function fileInput(r: ReturnType<typeof renderer>): FakeElement {
    const el = r.root.find((e) => e.dataset.role === "composer-file-input");
    assert.ok(el, "hidden file input mounted");
    return el!;
  }
  function attach(r: ReturnType<typeof renderer>): FakeElement | undefined {
    return r.root.find((e) => e.dataset.role === "composer-attach");
  }

  it("mounts a hidden multiple file input; Attach clicks it", () => {
    const r = renderer(false);
    chat(r);
    r.receiveFrame({ t: "chat-attachments", chatId: "c", supported: true, attachments: [] });
    const fi = fileInput(r);
    assert.equal(fi.tag, "input");
    assert.equal(fi.getAttribute("type"), "file");
    assert.ok(fi.hasAttribute("multiple"));
    assert.equal(fi.style.display, "none", "hidden from layout");
    let clicks = 0;
    fi.addEventListener("click", () => { clicks += 1; });
    attach(r)!.click();
    assert.equal(clicks, 1, "Attach drives the file input's native picker");
  });

  it("change with two files emits one chat/attach-client-file per file and clears the value", async () => {
    const r = renderer(false);
    chat(r);
    const fi = fileInput(r);
    fi.files = [fakeFile("a.txt", "alpha", "text/plain"), fakeFile("b.md", "beta")];
    fi.dispatch("change");
    await settle();
    const intents = r.sent.filter((m) => m.command === "chat/attach-client-file");
    assert.equal(intents.length, 2, "one intent per accepted file");
    assert.equal(intents[0].name, "a.txt");
    assert.equal(intents[0].mimeType, "text/plain");
    assert.equal(intents[0].bytesBase64, Buffer.from("alpha", "utf8").toString("base64"));
    assert.equal(intents[1].name, "b.md");
    assert.ok(!("mimeType" in intents[1]), "no declared mime, no field");
    assert.equal(fi.value, "", "value cleared so re-picking the same file re-fires change");
    fi.files = [fakeFile("a.txt", "alpha")];
    fi.dispatch("change");
    await settle();
    assert.equal(r.sent.filter((m) => m.command === "chat/attach-client-file").length, 3);
  });

  it("a non-image file over 2 MiB is not sent and sets a VISIBLE per-kind note (never sr-only); a send retires it", async () => {
    const r = renderer(false);
    chat(r);
    const fi = fileInput(r);
    fi.files = [fakeFile("big.bin", "x", "application/octet-stream")];
    (fi.files[0] as { size: number }).size = 2 * 1024 * 1024 + 1;
    fi.dispatch("change");
    await settle();
    assert.equal(r.sent.filter((m) => m.command === "chat/attach-client-file").length, 0);
    const note = r.root.find((e) => e.dataset.role === "composer-file-note");
    assert.ok(note, "file note mounted");
    assert.match(note!.textContent, /big\.bin is larger than 2 MB and was not added\./);
    assert.equal(note!.classList.contains("sr-only"), false, "the note is VISIBLE, never sr-only (UI-SPEC rows 119/137/183)");
    assert.ok(note!.classList.contains("composer-file-note"));
    assert.equal(note!.getAttribute("aria-live"), "polite");
    // An accepted file retires the rejection note.
    fi.files = [fakeFile("ok.txt", "fine")];
    fi.dispatch("change");
    await settle();
    assert.equal(note!.textContent, "");
    // An accepted send retires it too (existing rule, composer.ts send path).
    fi.files = [fakeFile("big.bin", "x", "application/octet-stream")];
    (fi.files[0] as { size: number }).size = 2 * 1024 * 1024 + 1;
    fi.dispatch("change");
    await settle();
    assert.notEqual(note!.textContent, "");
    const inp = input(r);
    inp.value = "hello";
    inp.dispatch("keydown", { key: "Enter" });
    assert.equal(r.sent.filter((m) => m.command === "chat/send").length, 1);
    assert.equal(note!.textContent, "", "accepted send clears the file rejection note");
  });

  it("an image file over 8 MiB rejects with the per-kind 8 MB copy; exactly 8 MiB passes the renderer gate", async () => {
    const r = renderer(false);
    chat(r);
    const fi = fileInput(r);
    const eightMiB = Buffer.alloc(8 * 1024 * 1024, 0x61);
    fi.files = [{
      name: "huge.png",
      size: 8 * 1024 * 1024 + 1,
      type: "image/png",
      arrayBuffer: async () => eightMiB.buffer.slice(0) as ArrayBuffer,
    }];
    fi.dispatch("change");
    await settle();
    assert.equal(r.sent.filter((m) => m.command === "chat/attach-client-file").length, 0, "oversized pick never reaches the host");
    const note = r.root.find((e) => e.dataset.role === "composer-file-note")!;
    assert.ok(note);
    assert.equal(note.textContent, "huge.png is larger than 8 MB and was not added.");
    assert.equal(note.classList.contains("sr-only"), false, "visible, not clipped");
    assert.equal(note.getAttribute("aria-live"), "polite");

    // Exactly 8 MiB image: boundary parity with the host gate — fires once.
    fi.files = [{
      name: "at.png",
      size: 8 * 1024 * 1024,
      type: "image/png",
      arrayBuffer: async () => eightMiB.buffer.slice(0) as ArrayBuffer,
    }];
    fi.dispatch("change");
    await settle();
    assert.equal(r.sent.filter((m) => m.command === "chat/attach-client-file").length, 1, "8 MiB image passes the renderer gate");
    assert.equal(note.textContent, "");
  });

  it("a non-image file of exactly 2 MiB passes the renderer gate (boundary parity)", async () => {
    const r = renderer(false);
    chat(r);
    const fi = fileInput(r);
    const twoMiB = Buffer.alloc(2 * 1024 * 1024, 0x61);
    fi.files = [{
      name: "at.bin",
      size: 2 * 1024 * 1024,
      type: "application/octet-stream",
      arrayBuffer: async () => twoMiB.buffer.slice(0) as ArrayBuffer,
    }];
    fi.dispatch("change");
    await settle();
    assert.equal(r.sent.filter((m) => m.command === "chat/attach-client-file").length, 1);
  });

  it("an unreadable file shows a named refusal note, still attaches the rest of the drop and leaves no unhandled rejection", async () => {
    const r = renderer(false);
    chat(r);
    const fi = fileInput(r);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason); };
    process.on("unhandledRejection", onUnhandled);
    try {
      fi.files = [
        {
          name: "locked.txt",
          size: 4,
          type: "text/plain",
          arrayBuffer: () => Promise.reject(new Error("EACCES: permission denied")),
        },
        fakeFile("ok.txt", "fine"),
      ];
      fi.dispatch("change");
      await settle();
      await settle();
      const intents = r.sent.filter((m) => m.command === "chat/attach-client-file");
      assert.equal(intents.length, 1, "the readable file of the drop still attaches");
      assert.equal(intents[0].name, "ok.txt");
      const note = r.root.find((e) => e.dataset.role === "composer-file-note")!;
      assert.ok(note);
      assert.equal(note.textContent, "locked.txt could not be read and was not added.");
      assert.equal(note.classList.contains("sr-only"), false, "the note is VISIBLE");
      assert.deepEqual(unhandled, [], "no unhandled rejection");
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("WR-001: an empty-type .png within the 8 MiB image cap keys on the extension and passes the pre-gate", async () => {
    const r = renderer(false);
    chat(r);
    const fi = fileInput(r);
    const threeMiB = Buffer.alloc(3 * 1024 * 1024, 0x61);
    // Browsers frequently return File.type === "" for valid image picks —
    // the host resolves the kind from the extension and would accept this.
    fi.files = [{
      name: "photo.png",
      size: 3 * 1024 * 1024,
      type: "",
      arrayBuffer: async () => threeMiB.buffer.slice(0) as ArrayBuffer,
    }];
    fi.dispatch("change");
    await settle();
    assert.equal(r.sent.filter((m) => m.command === "chat/attach-client-file").length, 1,
      "empty-type image under 8 MiB is not blocked by the 2 MiB non-image cap");
    // But a non-sniffable extension still rides the 2 MiB cap (host parity).
    fi.files = [{
      name: "big.svg",
      size: 3 * 1024 * 1024,
      type: "",
      arrayBuffer: async () => threeMiB.buffer.slice(0) as ArrayBuffer,
    }];
    fi.dispatch("change");
    await settle();
    assert.equal(r.sent.filter((m) => m.command === "chat/attach-client-file").length, 1,
      "svg (host treats as plain file) stays under the 2 MiB cap");
    assert.match(r.root.find((e) => e.dataset.role === "composer-file-note")!.textContent!, /big\.svg is larger than 2 MB/);
  });

  it("crashed gates hold mid-turn; a busy turn no longer blocks file picks (17-02 QUEUE-02)", async () => {
    const r = renderer(false);
    chat(r);
    r.receive({ t: "turn", chatId: "c", phase: "running", ready: true });
    const fi = fileInput(r);
    fi.files = [fakeFile("a.txt", "alpha")];
    fi.dispatch("change");
    await settle();
    assert.equal(r.sent.filter((m) => m.command === "chat/attach-client-file").length, 1,
      "a chosen file during a running turn is accepted — chips ride the next queued item");
    r.receive({ t: "turn", chatId: "c", phase: "running", ready: false });
    fi.files = [fakeFile("b.txt", "beta")];
    fi.dispatch("change");
    await settle();
    assert.equal(r.sent.filter((m) => m.command === "chat/attach-client-file").length, 1,
      "crashed/not-ready still gates the file channel");
  });

  it("WR-003: a load overlay rising while arrayBuffer is pending suppresses the pending attach intent", async () => {
    const r = renderer(false);
    chat(r);
    const fi = fileInput(r);
    let resolveRead: ((b: ArrayBuffer) => void) | undefined;
    fi.files = [{
      name: "slow.png",
      size: 1024,
      type: "image/png",
      arrayBuffer: () => new Promise<ArrayBuffer>((res) => { resolveRead = res; }),
    }];
    fi.dispatch("change");
    assert.ok(resolveRead, "read is pending");
    r.receiveFrame({ t: "load/overlay", chatId: "c", up: true, label: "loading history" });
    resolveRead!(new ArrayBuffer(8));
    await settle();
    assert.equal(r.sent.filter((m) => m.command === "chat/attach-client-file").length, 0,
      "no divergent input channel while the load overlay is up");
  });
});
