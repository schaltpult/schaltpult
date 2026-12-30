// The menu pages of the messages that wait, and the question for a time.

import { COMMAND_COPY, SHARED_TERMS } from "../presentation/commandCopy.js";
import { QUEUED_STRIP_LABEL } from "../presentation/queueAnnouncements.js";
import { canSendQueued } from "../presentation/queueText.js";
import { missingAttachmentsText, parseWhen, scheduledText, SEND_LATER_COPY } from "../presentation/sendLater.js";
import type { EmitChatCommand } from "../wire/clientCommands.js";
import type { QueuedPromptView } from "../wire/protocol.js";
import type { Dialog, MenuHost, MenuPage } from "./chatMenu.js";
import type { TuiClient } from "./client.js";
import { createQuestions, runPageRequest, words } from "./questions.js";
import { cleanLine, cleanText } from "./sanitize.js";
import type { Theme } from "./theme.js";

export function createQueuePages(client: TuiClient, theme: Theme, host: Pick<MenuHost, "close" | "tell" | "editText">) {
  const { feed } = client;
  const { answer, askFor } = createQuestions(theme, host.close);
  const command: EmitChatCommand<() => boolean> = (name, ...fields) => () => client.command(name, ...fields);

  function queuePage(): MenuPage {
    return {
      title: QUEUED_STRIP_LABEL,
      empty: SHARED_TERMS.emptyStates.panelEmpty.nothingQueued,
      entries: () => {
        const queue = feed.model.compose.queuedPrompts;
        const waiting = queue.items.filter(item => item.state === undefined || item.state === "next" || item.cancelable === true);
        const scheduled = queue.items.filter(item => item.state === "scheduled").map(item => ({
          id: `item:${item.id}`, label: cleanLine(item.preview) || `${item.attachments} files`,
          detail: [scheduledText(item, Date.now()), ...(item.missingAttachments === undefined ? [] : [missingAttachmentsText(item.missingAttachments)])].join(". "),
          open: () => scheduledPage(item.id),
        }));
        if (waiting.length === 0) return scheduled;
        return [
          ...(queue.paused === true ? [{ id: "resume", label: COMMAND_COPY["queue.send"].label, run: command("chat/queue-resume") }] : []),
          {
            id: "clear", label: queue.paused === true ? COMMAND_COPY["queue.discard"].label : COMMAND_COPY["queue.clearAll"].label,
            run: command("chat/queue-clear", queue.paused === true ? { includeNext: true } : {}),
          },
          ...waiting.map(item => ({
            id: `item:${item.id}`, stays: true,
            label: `Remove: ${cleanLine(item.preview) || `${item.attachments} files`}`,
            ...(item.missingAttachments === undefined ? {} : { detail: missingAttachmentsText(item.missingAttachments) }),
            run: command("chat/queue-remove", { id: item.id }),
          })),
          ...waiting.filter(item => canSendQueued(item, feed.model.session)).map(item => ({
            id: `send:${item.id}`, stays: true,
            label: `${SEND_LATER_COPY.sendNow}: ${cleanLine(item.preview) || `${item.attachments} files`}`,
            run: command("chat/queue-send", { id: item.id }),
          })),
          ...scheduled,
        ];
      },
    };
  }

  function scheduledPage(id: string): MenuPage {
    const row = (): QueuedPromptView | undefined => feed.model.compose.queuedPrompts.items.find(item => item.id === id && item.state === "scheduled");
    return {
      title: "Scheduled message",
      empty: SHARED_TERMS.emptyStates.panelEmpty.messageNotScheduled,
      note: () => { const item = row(); return item === undefined ? "" : scheduledText(item, Date.now()); },
      entries: () => row() === undefined ? [] : [
        { id: "now", label: SEND_LATER_COPY.sendNow, run: command("chat/queue-send", { id }) },
        { id: "time", label: "Change the time…", ask: () => askWhen("Change the time", SEND_LATER_COPY.save, at => command("chat/queue-update", { id, sendAt: at })()) },
        { id: "text", label: "Change the text…", ask: () => changeText(id) },
        { id: "remove", label: COMMAND_COPY["queue.remove"].label, run: command("chat/queue-remove", { id }) },
      ],
    };
  }

  function askWhen(title: string, action: string, submit: (at: number) => void): Dialog {
    return askFor(`when:${title}`, title, SEND_LATER_COPY.when, "", action, value => {
      const moment = parseWhen(Date.now(), value);
      if ("problem" in moment) host.tell(`${title}: ${moment.problem}`);
      else submit(moment.at);
    }, [SEND_LATER_COPY.example, SEND_LATER_COPY.note]);
  }

  /** The list holds only the beginning of a text, so ask for all of it first. */
  function changeText(id: string): Dialog {
    let form: Dialog | undefined;
    const save = (text: string): void => {
      if (text.trim() === "") host.tell(SEND_LATER_COPY.empty);
      else command("chat/queue-update", { id, text })();
    };
    runPageRequest(() => client.queuedText(id), text => {
      const problem = text === undefined ? SHARED_TERMS.emptyStates.panelEmpty.messageNotScheduled
        : text.includes("\n") && host.editText === undefined ? "This message has several lines, and no editor can be started here. Cancel it and write it again." : undefined;
      form = problem !== undefined || text === undefined
        ? () => ({ key: `text-problem:${id}`, title: "Change the text", rows: [words(problem ?? ""), answer("Close")] })
        : text.includes("\n")
          ? () => ({ key: `text-lines:${id}`, title: "Change the text", rows: [words(cleanText(text)), answer("Change it in your editor", () => host.editText?.(text, save)), answer("Cancel")] })
          : askFor(`text:${id}`, "Change the text", SEND_LATER_COPY.text, text, SEND_LATER_COPY.save, save);
      client.refresh();
    });
    return () => form?.() ?? { key: `text-wait:${id}`, title: "Change the text", rows: [words("Loading…"), answer("Cancel")] };
  }

  return { queuePage, scheduledPage, askWhen };
}
