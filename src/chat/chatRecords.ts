// Record and bar-message cluster of the chat aggregate: the transcript
// record rows (with their raised bar entries and per-turn keys), live agent
// notices and the prompt-failure record classification. No aggregate state
// beyond the raised record keys (cleared when the turn or chat ends).

import { RequestError } from "@agentclientprotocol/sdk/unstable";
import type { NormalizedNotice } from "../protocol/normalized.js";
import type { ProtocolVersion } from "../domain/agentProtocol.js";
import type { TimelineItem } from "../timeline/types.js";
import type { ChildNode } from "../subagents/childNode.js";
import { CATALOG } from "../messages/catalog.js";
import {
  chatScope,
  noticeKey,
  noticeSeverity,
  recordKey,
  recordText,
  severityOf,
  toneOf,
  promptFailureRecord,
  type RecordSpec,
} from "./agentMessages.js";
import type { ChatAggregateDeps } from "./chatTypes.js";

export type ChatRecordsCtx = {
  readonly chatId: string;
  readonly deps: Pick<ChatAggregateDeps, "messages" | "redact" | "agentName">;
  /** The agent's name in headlines ("Claude Code reported an error."). */
  agentLabel(): string;
  /** Agent-authored text only: stderr lines, crash output, error detail. */
  redactAgentText(text: string): string;
  nextRowId(prefix: string): string;
  emitHostRow(item: TimelineItem): void;
  turnToken(): number;
};

export type ChatRecords = {
  /**
   * A record (messages refactor 4A): a notice row in the transcript (the root's, or a
   * subagent's own) and, for an error or warning, the bar entry that points at it
   * ("Jump to"). The agent's text is the row's detail and the message's detail, redacted
   * once here. A code that is not a record (a sticky condition) is another family's.
   */
  emitRecord(record: RecordSpec, child?: ChildNode): void;
  /** The record for a failed prompt: an error the agent answered with is classified; any
   * other failure (ours, or a lost transport) keeps its own sentence. */
  promptFailureSpec(error: unknown, localDetail: string, protocol: ProtocolVersion | undefined): RecordSpec;
  /** The record messages of the current turn: a record is current until the next turn starts
   * or the chat closes, then the host withdraws it (the timeline row stays). */
  clearRecordMessages(): void;
  /** A live `notice` update from the agent: an event for the bar only (no timeline row). It
   * is attributed, redacted, merged by its title, and never asks the user to act. */
  raiseAgentNotice(notice: NormalizedNotice, childId?: string): void;
};

export function createChatRecords(ctx: ChatRecordsCtx): ChatRecords {
  const { chatId, deps } = ctx;
  const raisedRecordKeys = new Set<string>();

  function emitRecord(record: RecordSpec, child?: ChildNode): void {
    const text = recordText(record.code, record.params);
    const tone = toneOf(severityOf(record.code));
    const detail = record.detail === undefined || record.detail === "" ? undefined : ctx.redactAgentText(record.detail);
    const port = deps.messages;
    const raises = port !== undefined && tone !== undefined && CATALOG[record.code].lifetime === "record";
    const row = {
      type: "notice" as const,
      text,
      ...(tone !== undefined ? { tone } : {}),
      ...(detail !== undefined ? { subLine: detail } : {}),
      ...(raises ? { raised: true as const } : {}),
    };
    let rowId: string;
    if (child !== undefined) {
      rowId = child.appendHostRow(row);
    } else {
      rowId = ctx.nextRowId("notice");
      ctx.emitHostRow({ ...row, id: rowId });
    }
    if (!raises) return;
    const scope = chatScope(chatId, child?.childId);
    const diagnosticRef = detail === undefined ? undefined : port.diagnose?.(record.code, detail, chatId);
    const key = recordKey(record.code, scope, ctx.turnToken(), detail ?? text);
    raisedRecordKeys.add(key);
    port.raise(record.code, scope, record.params, {
      key,
      anchor: { kind: "timeline", rowId },
      ...(detail !== undefined ? { detail } : {}),
      ...(diagnosticRef !== undefined ? { diagnosticRef } : {}),
    });
  }

  function promptFailureSpec(error: unknown, localDetail: string, protocol: ProtocolVersion | undefined): RecordSpec {
    if (error instanceof RequestError) {
      return promptFailureRecord(error, "response", { agentName: ctx.agentLabel(), protocol });
    }
    return { code: "prompt.failed", params: { detail: localDetail } };
  }

  function clearRecordMessages(): void {
    for (const key of raisedRecordKeys) deps.messages?.clear(key);
    raisedRecordKeys.clear();
  }

  function raiseAgentNotice(notice: NormalizedNotice, childId?: string): void {
    const port = deps.messages;
    if (port === undefined) return;
    const title = ctx.redactAgentText(notice.title.trim());
    if (title === "") return;
    const description = notice.description !== undefined && notice.description.trim() !== ""
      ? ctx.redactAgentText(notice.description.trim())
      : undefined;
    const scope = chatScope(chatId, childId);
    port.raise("agent.notice", scope, { agent: ctx.agentLabel(), title }, {
      key: noticeKey(scope, title),
      severity: noticeSeverity(notice.severity),
      ...(description !== undefined ? { detail: description } : {}),
    });
  }

  return { emitRecord, promptFailureSpec, clearRecordMessages, raiseAgentNotice };
}
