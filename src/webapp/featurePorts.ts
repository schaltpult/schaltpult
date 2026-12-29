// The host and view ports every web app feature reads through its context.
// Built once in the composition root, so features depend on shared shapes
// instead of repeating the same lambdas and pick lists.

import type { OverviewSnapshot } from "../agentOverview/contract.js";
import type { CatalogRecord, LauncherCatalogEntry } from "../client/agentChoices.js";
import type { SurfaceState } from "../client/ports.js";
import type { ViewSessionState } from "../client/viewSessionState.js";
import type { ClientCommand } from "../wire/clientCommands.js";
import type { EscapeStack } from "./escapeStack.js";
import type { DrawerKey, ShellController } from "./shell.js";

export type ShellPort = { readonly shell: ShellController };
export type SessionPort = { readonly session: ViewSessionState };
export type EscapePort = { readonly escapeStack: EscapeStack };

/** The shell frame, the session record and the one Escape stack. */
export type ViewPort = ShellPort & SessionPort & EscapePort;
export type ShellSessionPort = ShellPort & SessionPort;

/** The one client-to-host command channel. */
export type HostPort = {
  postToHost(message: ClientCommand): void;
};

/** Live connection facts; the composition root points them at the one connection feature. */
export type ConnectionPort = {
  connectionState(): SurfaceState;
  connectionIsLive(): boolean;
  connectionIsUsable(): boolean;
  socketOpen(): boolean;
  lastOverviewSnapshot(): OverviewSnapshot | undefined;
};

export type RecentRecord = {
  id: string;
  displayName: string;
  canonicalDir: string;
  createdAt: string;
  lastOpenedAt: string;
  directory: "available" | "missing" | "unreachable";
  selected: boolean;
  active: boolean;
  liveChats?: number;
};

/** The projects catalog every project-aware feature reads. */
export type CatalogPort = {
  recentRecords(): readonly RecentRecord[];
  catalogEntries(): { readonly projectId: string; readonly entries: readonly CatalogRecord[] } | undefined;
  launcherEntries(entries: readonly CatalogRecord[]): LauncherCatalogEntry[];
};

/** The shell drawer pair the composition root owns. */
export type DrawerPort = {
  openDrawer(key: DrawerKey): void;
  closeDrawer(restoreFocus?: boolean): void;
};
