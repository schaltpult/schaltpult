// The pure decision half of `webview/ready` (S08-F18): the branch order encodes
// the security and UX rules, so it lives here as a plan over a connection
// snapshot and a read-only registry view. `handlers/tab.ts` performs the
// effects. No module-scope mutable state and no effects in this file.

import type { PanelHostState } from "../wire/intentValidator.js";
import type { ConsentPending } from "./handlers/launchConsent.js";
import type { ProjectRuntimes } from "./projects.js";

export type ReadyNotice = "restore.origin-gone" | "chat.previous-not-live";

/** What the connection should do, in order. */
export type ReadyAction =
  | { readonly kind: "logWarn"; readonly message: string }
  | { readonly kind: "presentChat"; readonly projectId: string; readonly chatId: string }
  | { readonly kind: "restoreChild"; readonly projectId: string; readonly chatId: string; readonly childId: string }
  | { readonly kind: "presentChild"; readonly projectId: string; readonly chatId: string; readonly childId: string }
  | { readonly kind: "restoreSurface"; readonly projectId: string; readonly mountedChatId: string | undefined }
  | { readonly kind: "showLauncher" }
  | { readonly kind: "postWelcome" }
  | { readonly kind: "sendConsent"; readonly projectId: string; readonly pending: ConsentPending }
  | { readonly kind: "postReceipts" }
  | { readonly kind: "postNotice"; readonly notice: ReadyNotice };

/** The read-only project/registry membership the plan consults. */
export type ReadyRegistry = {
  hasRuntime(projectId: string): boolean;
  hasApplication(projectId: string): boolean;
  hasChat(projectId: string, chatId: string): boolean;
  lastChatId(projectId: string): string | undefined;
};

export function readyRegistryOf(projects: Pick<ProjectRuntimes, "get">): ReadyRegistry {
  return {
    hasRuntime: projectId => projects.get(projectId) !== undefined,
    hasApplication: projectId => projects.get(projectId)?.application() !== undefined,
    hasChat: (projectId, chatId) => projects.get(projectId)?.application()?.registry.get(chatId) !== undefined,
    lastChatId: projectId => (projects.get(projectId)?.application()?.registry.all() ?? []).at(-1)?.chatId,
  };
}

export type WebviewReadyAuthorized = {
  readonly target: { readonly projectId: string | null };
};

/** The connection facts at the moment the handshake arrives. */
export type WebviewReadySnapshot = {
  readonly boundProjectId: string | undefined;
  readonly resolution: { readonly resumed: boolean } | undefined;
  readonly view: PanelHostState["view"];
  readonly focusedChatId: string;
  readonly displayedChild: { readonly chatId: string; readonly childId: string } | undefined;
  readonly tabContextProjectId: string | undefined;
  readonly consent: ConsentPending | undefined;
};

/** The binding half: refuse a connection that holds another project, or bind
 * the selected one with its one-shot resume token. */
export type ReadyBindPlan =
  | { readonly kind: "none" }
  | { readonly kind: "refuse"; readonly warn: string }
  | {
    readonly kind: "bind";
    readonly projectId: string;
    readonly resumeToken: string | undefined;
    readonly unbind: boolean;
  };

export function planWebviewReadyBind(
  wantedProject: string | null,
  envelope: Record<string, unknown>,
  snapshot: { readonly boundProjectId: string | undefined; readonly holdsNoProjectState: boolean },
): ReadyBindPlan {
  if (wantedProject === null) return { kind: "none" };
  const rebind = snapshot.boundProjectId !== undefined && snapshot.boundProjectId !== wantedProject;
  if (rebind && !snapshot.holdsNoProjectState) {
    return { kind: "refuse", warn: "channel: webview/ready refused — this connection already holds another project's conversation" };
  }
  return {
    kind: "bind",
    projectId: wantedProject,
    resumeToken: typeof envelope.resumeToken === "string" ? envelope.resumeToken : undefined,
    unbind: rebind,
  };
}

/** The post-bind half: open-chat selection, then the recorded-surface fallbacks. */
export function planWebviewReady(
  authorized: WebviewReadyAuthorized,
  envelope: Record<string, unknown>,
  snapshot: WebviewReadySnapshot,
  registry: ReadyRegistry,
): ReadyAction[] {
  const wantedProject = authorized.target.projectId;
  const openChatId = typeof envelope.openChatId === "string" ? envelope.openChatId : undefined;
  if (openChatId !== undefined) {
    // The chat the user chose comes instead of the one this tab showed last:
    // showing that one first could mark it read.
    const projectId = snapshot.boundProjectId === wantedProject && wantedProject !== null ? wantedProject : undefined;
    if (projectId !== undefined && registry.hasChat(projectId, openChatId)) {
      const actions: ReadyAction[] = [{ kind: "presentChat", projectId, chatId: openChatId }];
      if (typeof envelope.openChildId === "string") {
        actions.push({ kind: "restoreChild", projectId, chatId: openChatId, childId: envelope.openChildId });
      }
      if (snapshot.resolution?.resumed === true) actions.push({ kind: "postReceipts" });
      return actions;
    }
    return [
      ...planAfterBind(authorized, envelope, snapshot, registry),
      { kind: "postNotice", notice: "restore.origin-gone" },
    ];
  }
  return planAfterBind(authorized, envelope, snapshot, registry);
}

/** What a connection shows that names no chat to open. */
function planAfterBind(
  authorized: WebviewReadyAuthorized,
  envelope: Record<string, unknown>,
  snapshot: WebviewReadySnapshot,
  registry: ReadyRegistry,
): ReadyAction[] {
  const resumed = snapshot.resolution?.resumed === true;
  // A resumed context presents its own live selection first
  // (the refresh path). A selection that is no longer live presents no
  // other root — the ended surface belongs to a later plan.
  if (resumed && snapshot.tabContextProjectId !== undefined && registry.hasRuntime(snapshot.tabContextProjectId)) {
    return [
      {
        kind: "restoreSurface",
        projectId: snapshot.tabContextProjectId,
        mountedChatId: typeof envelope.mountedChatId === "string" ? envelope.mountedChatId : undefined,
      },
      // One receipts push for this context, AFTER the resume tail — every
      // unacknowledged receipt across chats plus the rejected rows.
      { kind: "postReceipts" },
    ];
  }
  const restoreChatId = typeof envelope.restoreChatId === "string" && envelope.restoreChatId.length > 0
    ? envelope.restoreChatId
    : undefined;
  const actions: ReadyAction[] = [];
  if (restoreChatId !== undefined) {
    const restore = planRestoreChat(authorized.target.projectId, restoreChatId, snapshot, registry);
    actions.push(...restore.actions);
    if (restore.done) return actions;
  }
  // A reload handshake restores the surface the tab left — a token-only reload
  // whose context resolved fresh must not auto-present the project's latest chat.
  if (envelope.reloadRestore === true && restoreChatId === undefined && !resumed) {
    return [...actions, { kind: "showLauncher" }, { kind: "postWelcome" }];
  }
  // A fresh view of an already-selected project re-presents the runtime's
  // current live chat — pending root requests stay reachable from any view.
  const targetProject = authorized.target.projectId;
  if (restoreChatId === undefined && !resumed && targetProject !== null && snapshot.view !== "consent") {
    const runtime = registry.hasRuntime(targetProject);
    const application = registry.hasApplication(targetProject);
    const displayed = snapshot.displayedChild;
    // A re-ready on a connection that already displays a child keeps that
    // child; presenting the focused root would replace the child scope.
    if (runtime && application && snapshot.view === "show-child" && displayed !== undefined) {
      return [{ kind: "presentChild", projectId: targetProject, chatId: displayed.chatId, childId: displayed.childId }];
    }
    // A re-ready on the same connection keeps its selected root; only a
    // connection that has presented nothing picks the runtime's latest chat.
    const focused = snapshot.focusedChatId !== "" && registry.hasChat(targetProject, snapshot.focusedChatId);
    const targetChatId = focused ? snapshot.focusedChatId : registry.lastChatId(targetProject);
    if (runtime && application && targetChatId !== undefined) {
      return [...actions, { kind: "presentChat", projectId: targetProject, chatId: targetChatId }];
    }
  }
  if (snapshot.consent !== undefined && snapshot.boundProjectId !== undefined && registry.hasRuntime(snapshot.boundProjectId)) {
    return [...actions, { kind: "sendConsent", projectId: snapshot.boundProjectId, pending: snapshot.consent }];
  }
  if (snapshot.view === "show-chat" && snapshot.focusedChatId !== "") {
    const projectId = snapshot.boundProjectId;
    if (projectId !== undefined && registry.hasRuntime(projectId) && registry.hasChat(projectId, snapshot.focusedChatId)) {
      return [...actions, { kind: "presentChat", projectId, chatId: snapshot.focusedChatId }];
    }
  }
  return actions;
}

/** The restore arm: `done` ends the handshake; an unknown chat logs and notices
 * and falls through to the remaining re-present rules. */
function planRestoreChat(
  targetProject: string | null,
  restoreChatId: string,
  snapshot: WebviewReadySnapshot,
  registry: ReadyRegistry,
): { readonly done: boolean; readonly actions: ReadyAction[] } {
  const hasRuntime = targetProject !== null && registry.hasRuntime(targetProject);
  // A restore may only present the bound project. A mismatch is a refusal,
  // never a rebind.
  if (hasRuntime && snapshot.boundProjectId !== undefined && snapshot.boundProjectId !== targetProject) {
    return {
      done: true,
      actions: [{ kind: "logWarn", message: "channel: webview/ready restore refused — the connection is bound to another project" }],
    };
  }
  if (hasRuntime && registry.hasApplication(targetProject) && registry.hasChat(targetProject, restoreChatId)) {
    return { done: true, actions: [{ kind: "presentChat", projectId: targetProject, chatId: restoreChatId }] };
  }
  return {
    done: false,
    actions: [
      { kind: "logWarn", message: "channel: webview/ready restore refused for unknown chat" },
      { kind: "postNotice", notice: "chat.previous-not-live" },
    ],
  };
}
