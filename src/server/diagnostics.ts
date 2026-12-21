// The runtime-owned diagnostic ring. It observes events the
// launch/log/lifecycle/stderr/crash paths already produce; it never owns,
// releases or replays a process. Entries carry executable/argCount/canonical
// cwd and an outcome taxonomy — never argv/env values, credentials or raw
// settings. Only the owning project may read them (the channel revalidates
// the connection's bound project before calling `read`).

import { oneLine as sanitizeLogText } from "../util/log.js";

export type DiagnosticKind =
  | "launch"
  | "handshake"
  | "lifecycle"
  | "stderr"
  | "crash"
  | "error"
  // Phase-specific discovery operations.
  | "discovery-setup"
  | "discovery-handshake"
  | "discovery-listing";

type EntryBase = {
  seq: number;
  at: string;
  projectId: string;
  chatId?: string;
  /** Discovery scope: never set together with chatId. */
  operationId?: string;
  agentName?: string;
};

export type DiagnosticEntry =
  | (EntryBase & { kind: "launch"; executable: string; argCount: number; cwd: string })
  | (EntryBase & { kind: "lifecycle"; outcome: string })
  | (EntryBase & { kind: "handshake"; outcome: string; detail: string })
  | (EntryBase & { kind: "error"; outcome: string; detail: string })
  | (EntryBase & { kind: "stderr"; text: string })
  | (EntryBase & { kind: "crash"; outcome: string; text: string })
  | (EntryBase & { kind: "discovery-setup"; operationId: string; agentName: string; outcome: string; detail: string })
  | (EntryBase & { kind: "discovery-handshake"; operationId: string; agentName: string; outcome: string; detail: string })
  | (EntryBase & { kind: "discovery-listing"; operationId: string; agentName: string; outcome: string; detail: string });

type ChatScope = { chatId?: string; operationId?: never; agentName?: never };

type ChatBody =
  | { kind: "launch"; executable: string; argCount: number; cwd: string }
  | { kind: "lifecycle"; outcome: string }
  | { kind: "handshake"; outcome: string; detail?: string }
  | { kind: "error"; outcome: string; detail?: string }
  | { kind: "stderr"; text: string }
  | { kind: "crash"; outcome: string; text: string };

/** Discovery attribution. `chatId` is unreachable here, so a
 * discovery entry can never be written into a chat bucket. */
type DiscoveryScope = { operationId: string; agentName: string; chatId?: never };

type DiscoveryBody =
  | ChatBody
  | { kind: "discovery-setup"; outcome: string; detail?: string }
  | { kind: "discovery-handshake"; outcome: string; detail?: string }
  | { kind: "discovery-listing"; outcome: string; detail?: string };

export type ChatDiagnosticInput = ChatScope & ChatBody;
export type DiscoveryDiagnosticInput = DiscoveryScope & DiscoveryBody;
export type DiscoveryDiagnosticBody = DiscoveryBody;
export type DiagnosticInput = ChatDiagnosticInput | DiscoveryDiagnosticInput;

export type DiagnosticsLimits = { project: number; chat: number };

export type DiagnosticsSnapshot = {
  projectId: string;
  entries: DiagnosticEntry[];
  /** This project's cap and how many entries it dropped (drop-oldest). */
  truncated: { project: number; chat: number };
  limits: DiagnosticsLimits;
};

export type Diagnostics = {
  /** Appends one entry and returns its sequence number (the `diagnosticRef` of a message). */
  record(projectId: string, input: DiagnosticInput): number;
  /** Undefined = this project never produced diagnostics (no data to leak). */
  read(projectId: string, chatId?: string): DiagnosticsSnapshot | undefined;
  projects(): number;
};

export const DEFAULT_PROJECT_LIMIT = 500;
export const DEFAULT_CHAT_LIMIT = 100;
const DEFAULT_TEXT_LIMIT = 2000;

/**
 * One line of inert, bounded diagnostic text. Newlines are escaped (a hostile
 * line cannot forge extra records), remaining C0 controls become U+FFFD and
 * over-long text is explicitly truncated — usefulness is kept, framing is not
 * surrendered.
 */
export function sanitizeDiagnosticText(text: string, limit = DEFAULT_TEXT_LIMIT): string {
  const oneLine = sanitizeLogText(text);
  if (oneLine.length <= limit) return oneLine;
  return `${oneLine.slice(0, limit)}…[${oneLine.length - limit} chars omitted]`;
}

type Bucket = { entries: DiagnosticEntry[]; dropped: number };

export function createDiagnostics(opts: {
  projectLimit?: number;
  chatLimit?: number;
  textLimit?: number;
  now?: () => Date;
} = {}): Diagnostics {
  const limits: DiagnosticsLimits = {
    project: opts.projectLimit ?? DEFAULT_PROJECT_LIMIT,
    chat: opts.chatLimit ?? DEFAULT_CHAT_LIMIT,
  };
  const textLimit = opts.textLimit ?? DEFAULT_TEXT_LIMIT;
  const now = opts.now ?? (() => new Date());
  const projects = new Map<string, { all: Bucket; chats: Map<string, Bucket> }>();
  let seq = 0;

  const sanitize = (text: string): string => sanitizeDiagnosticText(text, textLimit);
  const push = (bucket: Bucket, entry: DiagnosticEntry, limit: number): void => {
    bucket.entries.push(entry);
    while (bucket.entries.length > limit) {
      bucket.entries.shift();
      bucket.dropped++;
    }
  };

  function entryOf(projectId: string, input: DiagnosticInput): DiagnosticEntry {
    const base: EntryBase = {
      seq: ++seq,
      at: now().toISOString(),
      projectId,
      ...(input.chatId === undefined ? {} : { chatId: input.chatId }),
      // Attribution fields are as hostile as any agent-supplied text —
      // a newline in an agent name must not forge a second record.
      ...(input.operationId === undefined
        ? {}
        : { operationId: sanitize(input.operationId), agentName: sanitize(input.agentName ?? "") }),
    };
    switch (input.kind) {
      case "launch":
        return { ...base, kind: "launch", executable: sanitize(input.executable), argCount: input.argCount, cwd: sanitize(input.cwd) };
      case "handshake":
        return { ...base, kind: "handshake", outcome: sanitize(input.outcome), detail: sanitize(input.detail ?? "") };
      case "error":
        return { ...base, kind: "error", outcome: sanitize(input.outcome), detail: sanitize(input.detail ?? "") };
      case "lifecycle":
        return { ...base, kind: "lifecycle", outcome: sanitize(input.outcome) };
      case "stderr":
        return { ...base, kind: "stderr", text: sanitize(input.text) };
      case "crash":
        return { ...base, kind: "crash", outcome: sanitize(input.outcome), text: sanitize(input.text) };
      case "discovery-setup":
        return { ...base, kind: "discovery-setup", operationId: sanitize(input.operationId), agentName: sanitize(input.agentName), outcome: sanitize(input.outcome), detail: sanitize(input.detail ?? "") };
      case "discovery-handshake":
        return { ...base, kind: "discovery-handshake", operationId: sanitize(input.operationId), agentName: sanitize(input.agentName), outcome: sanitize(input.outcome), detail: sanitize(input.detail ?? "") };
      case "discovery-listing":
        return { ...base, kind: "discovery-listing", operationId: sanitize(input.operationId), agentName: sanitize(input.agentName), outcome: sanitize(input.outcome), detail: sanitize(input.detail ?? "") };
    }
  }

  return {
    record(projectId, input) {
      let project = projects.get(projectId);
      if (project === undefined) {
        project = { all: { entries: [], dropped: 0 }, chats: new Map() };
        projects.set(projectId, project);
      }
      const entry = entryOf(projectId, input);
      push(project.all, entry, limits.project);
      // Discovery entries are project-scoped only; the type makes
      // operationId/chatId mutually exclusive, so this branch is chat-only.
      if (input.chatId !== undefined) {
        let chat = project.chats.get(input.chatId);
        if (chat === undefined) {
          chat = { entries: [], dropped: 0 };
          project.chats.set(input.chatId, chat);
        }
        push(chat, entry, limits.chat);
      }
      return entry.seq;
    },
    read(projectId, chatId) {
      const project = projects.get(projectId);
      if (project === undefined) return undefined;
      const source = chatId === undefined ? project.all : project.chats.get(chatId);
      return {
        projectId,
        // Copies: a repeated read never mutates stored records.
        entries: (source?.entries ?? []).map(entry => ({ ...entry })),
        // A project-only read never attributes project drops to a chat.
        truncated: { project: project.all.dropped, chat: chatId === undefined ? 0 : source?.dropped ?? 0 },
        limits: { ...limits },
      };
    },
    projects: () => projects.size,
  };
}
