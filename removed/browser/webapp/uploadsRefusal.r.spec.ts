// Extracted from ./uploadsRefusal.spec.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 55-02 (UP-02/UP-03, UI-SPEC §7.5): real-Chromium evidence for the
// whole-send refusal. A real server, a real stdio agent and a real sentence in
// the message bar — text, chips and bytes survive, nothing is sent, and the
// refusal wraps at 240 px. No DOM stubs.
import { expect, type Page } from "@playwright/test";
import { receivedFrames as sharedReceivedFrames, type WireFrame } from "./support/frames";
import { mkdtemp, writeFile, readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServerWith, test } from "./support/serverHarness";
import { WHOLE_SEND_REFUSAL_SENTENCE } from "../../../src/webapp/uploadCopy";

const UPLOAD_AGENT = join(process.cwd(), "test/browser/webapp/support/uploadSmokeAgent.ts");

/** Pinned copy: a §7.5 edit must fail this literal, not silently follow it. */
const LOCKED = "This message could not be sent: an attachment can't be represented for this agent. Your text, attachments and files are still here. Remove or replace the attachment, then send again.";

/** One project, one upload agent definition; `caps` decides what the agent advertises. */
async function uploadServer(caps = "image") {
  const configDir = await mkdtemp(join(tmpdir(), "acp-upload-refusal-"));
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "upload-marker.log");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  await writeFile(configPath, JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [UPLOAD_AGENT],
      displayName: "Upload Agent",
      env: { UPLOAD_MARKER: markerPath, UPLOAD_CAPS: caps },
    },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  const markerLines = async (): Promise<string[]> => {
    try { return (await readFile(markerPath, "utf8")).split("\n").filter(line => line.length > 0); } catch { return []; }
  };
  return { server, project, markerLines, dispose: () => server.dispose() };
}

type Ctx = Awaited<ReturnType<typeof uploadServer>>;

const receivedFrames = (page: Page): WireFrame[] => sharedReceivedFrames<WireFrame>(page);

test("the exported sentence is the literal §7.5 copy", () => {
  expect(WHOLE_SEND_REFUSAL_SENTENCE).toBe(LOCKED);
});
