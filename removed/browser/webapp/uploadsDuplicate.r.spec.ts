// Extracted from ./uploadsDuplicate.spec.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 55-08 (UP-05): real-Chromium evidence for Duplicate with attachments. One
// real server (with a controlled ingestion yield), two real pages, real files:
// a ready copy is a usable chip and a still-reading upload becomes a pending
// copy with the locked sentence that resolves through a host push only.
import { expect, type Page } from "@playwright/test";
import { mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordErrors } from "./support/pageErrors";
import { openChat } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";

const UPLOAD_AGENT = join(process.cwd(), "test/browser/webapp/support/uploadSmokeAgent.ts");
const SEAM_SERVER = join(process.cwd(), "test/browser/webapp/support/uploadSeamServer.ts");
const attach = (page: Page) => page.locator("[data-role='composer-attach']");
const fileInput = (page: Page) => page.locator("[data-role='composer-file-input']");
const chips = (page: Page) => page.locator("[data-role='attachment-row'] .attachment-chip");

type Seam = {
  server: Awaited<ReturnType<typeof startServerWith>>;
  project: string;
  markerPath: string;
  gatePath?: string;
  markerLines(): Promise<string[]>;
  dispose(): Promise<void>;
};

async function seamServer(gated: boolean): Promise<Seam> {
  const root = await mkdtemp(join(tmpdir(), "acp-upload-seam-"));
  const configPath = join(root, "agents.json");
  const markerPath = join(root, "upload-marker.log");
  const gatePath = gated ? join(root, "upload-gate") : undefined;
  const project = await realpath(await mkdtemp(join(root, "project-")));
  await writeFile(configPath, JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [UPLOAD_AGENT],
      displayName: "Upload Agent",
      env: { UPLOAD_MARKER: markerPath, UPLOAD_CAPS: "image,audio,embedded" },
    },
  }));
  const server = await startServerWith({
    script: SEAM_SERVER,
    scriptArgs: [],
    env: {
      SCHALTPULT_CONFIG: configPath,
      ...(gatePath === undefined ? {} : { ACP_UPLOAD_GATE_FILE: gatePath }),
    },
  });
  return {
    server, project, markerPath, ...(gatePath === undefined ? {} : { gatePath }),
    markerLines: async () => {
      try { return (await readFile(markerPath, "utf8")).split("\n").filter(line => line.length > 0); } catch { return []; }
    },
    dispose: () => server.dispose(),
  };
}

async function releaseGate(seam: Seam): Promise<void> {
  if (seam.gatePath !== undefined) await writeFile(seam.gatePath, "release").catch(() => {});
}

test("Remove follows the shipped focus ladder for pending chips", async ({ page }) => {
  test.setTimeout(120_000);
  const seam = await seamServer(true);
  const errors = recordErrors(page);
  try {
    await openChat(page, seam.server.url, seam.project);
    await expect(attach(page)).toBeVisible({ timeout: 30_000 });
    await fileInput(page).setInputFiles([
      { name: "first.txt", mimeType: "text/plain", buffer: Buffer.from("first") },
      { name: "second.txt", mimeType: "text/plain", buffer: Buffer.from("second") },
    ]);
    await expect(chips(page).locator(".attach-pending")).toHaveCount(2, { timeout: 30_000 });

    const focusedNext = await chips(page).first().locator(".attachment-remove").evaluate(el => {
      (el as HTMLElement).click();
      return document.activeElement?.getAttribute("aria-label") ?? null;
    });
    expect(focusedNext).toBe("Remove second.txt");

    await expect(chips(page)).toHaveCount(1, { timeout: 30_000 });
    expect(errors).toEqual([]);
  } finally {
    await releaseGate(seam);
    await seam.dispose();
  }
});
