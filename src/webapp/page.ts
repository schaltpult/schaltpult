// The document of a tab and the one app that runs in it. A change of project
// ends that app and starts another one: nothing of the old project can stay,
// because nothing of the old app does.

import type { ProjectGroup } from "../agentOverview/projectFeed.js";
import type { AgentsMemory } from "../client/agentProjects.js";
import type { RecentRecord } from "./features/projectsFeature.js";

/** What the ending app knows of all projects. The next one shows it at once, so
 * only the chat pane changes; the server's own answers replace it. */
export type Handover = {
  readonly projectId: string;
  readonly name: string;
  readonly canonicalDir: string;
  /** The chat that is being opened, when it is known by name. */
  readonly chatTitle?: string;
  readonly groups: readonly ProjectGroup[] | undefined;
  /** The projects of the Agents pane, what is unfolded there and listed. */
  readonly agents: AgentsMemory;
  readonly recents: readonly RecentRecord[];
  /** Whether the server offers a password for signing in again. */
  readonly passwordLogin: boolean;
  /** Where the lists of the side column were scrolled to. */
  readonly scroll: { readonly agents: number; readonly running: number };
};

export type PageApp = {
  start(): Promise<void>;
  show(state: "disconnected"): void;
  /** Resolves when the app first shows a chat, its start page or a sign-in. */
  presented(): Promise<void>;
  openChat(projectId: string, chatId: string): void;
  dispose(): void;
};

export type Page = {
  /** End this app and start the next one, which reads where to go from the storage. */
  restart(handover: Handover): void;
  /** Open a chat in the app that runs now: a notification outlives its app. */
  openChat(projectId: string, chatId: string): void;
};

/** The longest time the old picture stays; then the chat pane says that the chat
 * is being opened. */
const HOLD_MS = 300;

/** Keep the last picture on screen while `change` rebuilds the page. */
export function holdPicture(change: () => Promise<void>): void {
  const doc = document as Document & {
    startViewTransition?(update: () => Promise<void>): { ready: Promise<unknown>; finished: Promise<unknown>; updateCallbackDone: Promise<unknown> };
  };
  if (typeof doc.startViewTransition !== "function") {
    void change();
    return;
  }
  const { ready, finished, updateCallbackDone } = doc.startViewTransition(change);
  // A hidden page skips the picture and still runs the change.
  for (const step of [ready, finished, updateCallbackDone]) step.catch(() => {});
}

export function startPage(create: (page: Page, handover?: Handover) => PageApp, deps: { hold(change: () => Promise<void>): void; reload(): void }): void {
  let app: PageApp;
  function boot(handover?: Handover): void {
    const next = create(page, handover);
    app = next;
    void next.start().catch(() => next.show("disconnected"));
  }
  const page: Page = {
    restart: handover => deps.hold(async () => {
      try {
        app.dispose();
        boot(handover);
      } catch (error) {
        // A new document ends whatever is left of the old app.
        console.error("the app could not be started again", error);
        return deps.reload();
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([app.presented(), new Promise<void>(resolve => { timer = setTimeout(resolve, HOLD_MS); })]);
      clearTimeout(timer);
    }),
    openChat: (projectId, chatId) => app.openChat(projectId, chatId),
  };
  boot();
}
