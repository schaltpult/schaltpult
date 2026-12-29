// The tab/overview client helpers shared by the real-server tab suites: one
// factory bound to a connection and its project, with the suite-specific waits
// as explicit options.
import { tabNoticesIn } from "./tabNotices.js";
import type { Frame, WsClient } from "./wsClient.js";

export type CardRecord = Record<string, unknown>;

export type OverviewFrame = Frame & {
  snapshot: { cards: CardRecord[]; selection: unknown };
};

export type TabHarness = {
  readonly client: WsClient;
  /** Bind this connection to the launcher without presenting a chat. When
   *  `awaitResume` is set, also waits for `tab/resume` and returns its token. */
  launcherTab(options?: { awaitResume?: boolean }): Promise<string | undefined>;
  activate(chatId: string): void;
  /** Present a chat; `awaitQueue` also waits for its `queued-prompts` tail. */
  present(chatId: string, options?: { awaitQueue?: boolean; label?: string; timeoutMs?: number }): Promise<void>;
  rename(chatId: string, title: string): void;
  draft(chatId: string, text: string): void;
  notices(from?: number): Frame[];
  overviewCards(frame: Frame): CardRecord[];
  latestOverview(from?: number): OverviewFrame | undefined;
  cardOf(chatId: string, from?: number): CardRecord | undefined;
  cardTitles(from?: number): string[];
  cardTitleOf(chatId: string, from?: number): string | undefined;
};

export function tabHarness(options: { client: WsClient; projectId: string }): TabHarness {
  const { client, projectId } = options;
  const overviewCards = (frame: Frame): CardRecord[] =>
    (frame as OverviewFrame).snapshot?.cards ?? [];
  const latestOverview = (from = 0): OverviewFrame | undefined =>
    client.frames.slice(from).filter(frame => frame.t === "overview").at(-1) as OverviewFrame | undefined;
  const cardOf = (chatId: string, from = 0): CardRecord | undefined =>
    overviewCards(latestOverview(from) ?? {}).find(card => card.chatId === chatId);
  return {
    client,
    async launcherTab(launcherOptions = {}) {
      const from = client.frames.length;
      client.send({ command: "webview/ready", projectId });
      let token: string | undefined;
      if (launcherOptions.awaitResume === true) {
        const resume = await client.waitFor(frame => frame.t === "tab/resume", "tab/resume", from);
        token = String(resume.token);
      }
      await client.waitFor(frame => frame.t === "overview", "roots snapshot", from);
      return token;
    },
    activate(chatId) {
      client.send({ command: "overview/activate", projectId, chatId });
    },
    async present(chatId, presentOptions = {}) {
      const from = client.frames.length;
      client.send({ command: "overview/activate", projectId, chatId });
      await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId,
        presentOptions.label ?? "presentation",
        from,
        presentOptions.timeoutMs,
      );
      if (presentOptions.awaitQueue === true) {
        await client.waitFor(
          frame => frame.t === "queued-prompts" && frame.chatId === chatId,
          "tail queue",
          from,
          presentOptions.timeoutMs,
        );
      }
    },
    rename(chatId, title) {
      client.send({ command: "overview/rename", projectId, chatId, title });
    },
    draft(chatId, text) {
      client.send({ command: "chat/draft", projectId, chatId, text });
    },
    notices(from = 0) {
      return tabNoticesIn(client.frames, from);
    },
    overviewCards,
    latestOverview,
    cardOf,
    cardTitles(from = 0) {
      return (latestOverview(from)?.snapshot?.cards ?? []).map(card => String(card.title));
    },
    cardTitleOf(chatId, from = 0) {
      return cardOf(chatId, from)?.title as string | undefined;
    },
  };
}
