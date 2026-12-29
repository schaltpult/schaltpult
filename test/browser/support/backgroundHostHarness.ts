// 07-03 Task 1 (BROWSER BRIDGE): connect the ACTUAL host controller (compiled
// panelHostHarness: real panel + registry + aggregates + mock ACP agents) to
// the existing production Chromium renderers — rendererHarness (Chat bundle)
// and overviewHarness (overview bundle) — and route every renderer-recorded
// intent back into the real controller/coordinator. No synthetic UI pass:
// every DOM input is a real host post, every click is a real renderer intent.
//
// The host harness is loaded from dist-test (the compiled test tree produced
// by `npm run test:unit:all`'s tsc step): its internal `require.resolve` of the
// compiled panel only resolves from a real compiled module location.
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, type Browser, type BrowserContext } from "@playwright/test";
import { openRenderer, type Renderer } from "./rendererHarness.js";
import { openOverviewRenderer, type OverviewRenderer } from "./overviewHarness.js";
import type { HostHarness } from "../../../test/support/panelHostHarness.js";

type HostModule = typeof import("../../../test/support/panelHostHarness.js");

const hostModule: HostModule = createRequire(
  resolve(process.cwd(), "dist-test/test/support/panelHostHarness.js"),
)("./panelHostHarness.js") as HostModule;

export interface BackgroundHost {
  h: HostHarness;
  chat: Renderer;
  overview: OverviewRenderer;
  /** The Chat document's context. */
  chatContext: BrowserContext;
  /** The overview document's context. */
  overviewContext: BrowserContext;
  /** Forward all pending host posts + coordinator snapshots, then route every
   * new renderer intent back to the real host. Call after each host/view
   * action until output settles. */
  pump(): Promise<void>;
  /** Host action + pump until the renderer output settles (≥2 pumps). */
  settle(): Promise<void>;
  /** Close the Chat context; idempotent. */
  closeChat(): Promise<void>;
  /** Close the overview context; idempotent. */
  closeOverview(): Promise<void>;
  /** Close both contexts; idempotent. */
  close(): Promise<void>;
}

export async function openBackgroundHost(
  browser: Browser,
  agentOverrides?: Parameters<typeof hostModule.loadHostPanel>[0],
  opts?: Parameters<typeof hostModule.loadHostPanel>[2],
): Promise<BackgroundHost> {
  // One context per document: each harness installs its own acquireVsCodeApi
  // capture init-script, and two defineProperty("__messages") scripts in one
  // context collide (Cannot redefine property).
  const chatCtx = await browser.newContext();
  let ovCtx: BrowserContext | undefined;
  let chatClosed = false;
  let overviewClosed = false;
  const closeChat = async (): Promise<void> => {
    if (chatClosed) return;
    chatClosed = true;
    await chatCtx.close().catch(() => undefined);
  };
  const closeOverview = async (): Promise<void> => {
    if (overviewClosed || ovCtx === undefined) return;
    overviewClosed = true;
    await ovCtx.close().catch(() => undefined);
  };
  const close = async (): Promise<void> => {
    await Promise.all([closeChat(), closeOverview()]);
  };
  try {
    ovCtx = await browser.newContext();
    const chat = await openRenderer(chatCtx);
    const overview = await openOverviewRenderer(ovCtx);
    const h = hostModule.loadHostPanel(agentOverrides ?? (() => ({})), undefined, opts);

    // Coordinator snapshots → the real overview renderer document (the provider
    // adapter role; the renderer sees exactly what VS Code would post it).
    h.panel.overview.subscribe((snap) => {
      void overview.snapshot(snap);
    });
    void overview.snapshot(h.panel.overview.snapshot());

    let postIdx = 0;
    let chatIdx = 0;
    let overviewIdx = 0;

    const pump = async (): Promise<void> => {
      for (; postIdx < h.posts.length; postIdx++) {
        await chat.receive(h.posts[postIdx] as Record<string, unknown>);
      }
      // Chat renderer intents → the real panel controller.
      const chatSent = await chat.sent();
      for (; chatIdx < chatSent.length; chatIdx++) {
        const m = chatSent[chatIdx]!;
        if (typeof m.command !== "string") continue;
        await h.receive(m as Record<string, unknown>);
        for (; postIdx < h.posts.length; postIdx++) {
          await chat.receive(h.posts[postIdx] as Record<string, unknown>);
        }
      }
      // Overview renderer intents → the real coordinator/actions entry points.
      const overviewSent = await overview.sent();
      for (; overviewIdx < overviewSent.length; overviewIdx++) {
        const m = overviewSent[overviewIdx]!;
        const command = m.command as string | undefined;
        if (command === "overview/activate" && typeof m.chatId === "string") {
          h.panel.activateChat(m.chatId, "overview");
        } else if (command === "overview/next-input") {
          h.panel.overviewActions.nextInput();
        } else if (command === "overview/restart-request" && typeof m.chatId === "string") {
          // 08-04: the narrow bridge routes through the shared recovery
          // authority exactly like the provider does.
          h.panel.overviewActions.restartRequest(m.chatId);
        }
        // overview/ready + overview/local-ui are provider-local; the snapshot
        // stream above already answers them.
      }
      // Answers the activation posted surface as snapshots for the overview doc.
      await overview.snapshot(h.panel.overview.snapshot());
    };

    const settle = async (): Promise<void> => {
      await hostModule.flushTwice();
      await pump();
      await hostModule.flushTwice();
      await pump();
    };

    return { h, chat, overview, chatContext: chatCtx, overviewContext: ovCtx, pump, settle, closeChat, closeOverview, close };
  } catch (error) {
    // A setup failure must not leak either manually created context.
    await close();
    throw error;
  }
}

/** Start one chat through the real welcome flow and settle the renderers. */
export async function startBrowserChat(host: BackgroundHost): Promise<string> {
  const chatId = await hostModule.startChat(host.h);
  await host.settle();
  return chatId;
}

/** Neither document of the host raised a page error. */
export async function noErrors(host: BackgroundHost): Promise<void> {
  expect(host.chat.pageErrors(), host.chat.pageErrors().join("\n")).toEqual([]);
  expect(host.overview.pageErrors(), host.overview.pageErrors().join("\n")).toEqual([]);
}
