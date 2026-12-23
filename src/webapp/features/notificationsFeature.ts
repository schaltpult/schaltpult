// Opt-in desktop notifications of this browser: an agent finished, failed or
// needs an answer while the page is not in front. Without the opt-in nothing
// is asked of the browser and nothing is shown.

import type { AgentGroupsModel } from "../../agentOverview/agentGroups.js";
import { CHAT_EVENT_TEXT, createChatEventWatcher, watchedChats } from "../../presentation/chatEvents.js";
import type { AppearanceStorage } from "../appearance.js";

export const NOTIFICATIONS_STORAGE_KEY = "schaltpult.notifications";

const COPY = {
  hint: "Applies to this browser only. The notification shows the chat's title and appears only while this page is not in front.",
  unavailable: "This browser offers notifications only on localhost or over HTTPS.",
  denied: "The browser blocks notifications of this page. Allow them in its site settings, then turn this on again.",
} as const;

type Shown = { onclick: ((event: Event) => unknown) | null; close(): void };
export type NotificationApi = {
  readonly permission: string;
  requestPermission(): Promise<string>;
  show(title: string, options: { body: string; tag: string }): Shown;
};

export type NotificationsFeatureCtx = {
  readonly storage: AppearanceStorage | undefined;
  /** Undefined where the browser has none, for example over plain HTTP. */
  readonly api: NotificationApi | undefined;
  inFront(): boolean;
  openChat(projectId: string, chatId: string): void;
};

export type NotificationsFeature = {
  mountPanel(settingsShell: HTMLElement): void;
  observe(model: AgentGroupsModel): void;
};

export function browserNotifications(): NotificationApi | undefined {
  if (typeof Notification === "undefined" || typeof isSecureContext === "undefined" || !isSecureContext) return undefined;
  return {
    get permission() { return Notification.permission; },
    requestPermission: () => Notification.requestPermission(),
    show: (title, options) => new Notification(title, options),
  };
}

export function createNotificationsFeature(ctx: NotificationsFeatureCtx): NotificationsFeature {
  const watcher = createChatEventWatcher();

  function wanted(): boolean {
    try {
      return ctx.storage?.getItem(NOTIFICATIONS_STORAGE_KEY) === "on";
    } catch {
      return false;
    }
  }
  function setWanted(on: boolean): void {
    try {
      if (on) ctx.storage?.setItem(NOTIFICATIONS_STORAGE_KEY, "on");
      else ctx.storage?.removeItem(NOTIFICATIONS_STORAGE_KEY);
    } catch { /* without storage it stays off, and the box says so */ }
  }

  return {
    observe(model) {
      const events = watcher.observe(watchedChats(model)); // always, so that turning it on reports nothing old
      const { api } = ctx;
      if (api === undefined || api.permission !== "granted" || ctx.inFront() || !wanted()) return;
      for (const event of events) {
        try {
          // The tag makes one notification of what several tabs report.
          const shown = api.show(event.title, {
            body: model.showHeaders ? `${CHAT_EVENT_TEXT[event.kind]} (project ${event.projectName})` : CHAT_EVENT_TEXT[event.kind],
            tag: `schaltpult:${event.projectId}:${event.chatId}`,
          });
          shown.onclick = () => {
            shown.close();
            if (typeof window !== "undefined") window.focus();
            ctx.openChat(event.projectId, event.chatId);
          };
        } catch { /* some mobile browsers have the API but refuse the constructor */ }
      }
    },
    mountPanel(settingsShell) {
      const panel = document.createElement("section");
      panel.id = "notifications-panel";
      panel.setAttribute("aria-labelledby", "notifications-heading");
      const heading = document.createElement("h3");
      heading.id = "notifications-heading";
      heading.textContent = "Notifications";
      const label = document.createElement("label");
      label.className = "notifications-choice";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.id = "notifications-enabled";
      const text = document.createElement("span");
      text.textContent = "Notify when an agent finishes, fails or needs an answer";
      label.append(box, text);
      const hint = document.createElement("p");
      hint.className = "settings-hint";
      hint.setAttribute("role", "status");
      const sync = (): void => {
        const { api } = ctx;
        box.disabled = api === undefined;
        box.checked = api?.permission === "granted" && wanted();
        hint.textContent = api === undefined ? COPY.unavailable : api.permission === "denied" ? COPY.denied : COPY.hint;
      };
      box.addEventListener("change", () => {
        const { api } = ctx;
        if (api === undefined) return;
        if (!box.checked) {
          setWanted(false);
          return sync();
        }
        void Promise.resolve(api.permission === "granted" ? "granted" : api.requestPermission()).catch(() => "denied").then(answer => {
          setWanted(answer === "granted");
          sync();
        });
      });
      sync();
      panel.append(heading, label, hint);
      settingsShell.append(panel);
    },
  };
}
