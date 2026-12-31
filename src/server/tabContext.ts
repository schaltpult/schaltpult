// The resumable tab-context record. One context per
// server-minted resume token, bound immutably to one project. The token names a
// context inside an already-authorized session; it is never a credential.
// Pure: no sockets, no logging, no wall clock.

import type { NoticeFrame } from "../messages/noticeFrames.js";
import type { ChatViewContext } from "../application/viewContext.js";
import type { ReceiptView } from "../application/submissionReceipts.js";
import type { ReadStates } from "./readState.js";
import type { ResumeInputs } from "./tabResume.js";
import { randomBytes } from "node:crypto";
import { TAB_TOKEN_BYTES } from "../domain/wireLimits.js";
import { createViewContext } from "../application/viewContext.js";
import { createReadStates } from "./readState.js";
import type { ConsentLaunchTuple } from "../storage/consentIdentity.js";

/** Why a consent card is shown: a fresh launch, or the same-chat reconnect of
 * a named live chat. */
export type ConsentPurpose =
  | { kind: "launch"; startId?: string }
  /** Continue in a new chat: the text waits here while the card is shown. */
  | { kind: "continue"; sourceChatId: string; text: string; cut: boolean }
  | { kind: "reconnect"; chatId: string };

/** Documented defaults. Never silent: every eviction is reported. */
const TAB_CONTEXT_LIMITS = {
  maxDisconnectedPerProject: 32,
  maxRetainedCharsPerProject: 1_000_000,
} as const;

type TabSurface =
  | { kind: "launcher" }
  /** `childId` names the displayed child of this chat, so a
   * refresh restores the child scope from host facts — never a client claim. */
  | { kind: "chat"; chatId: string; title?: string; childId?: string }
  /** `seen` records that this tab was present when the root ended (it
   * may have stopped it itself), so a resume must not claim it "ended while
   * this tab was away". */
  | { kind: "stopped"; chatId: string; title?: string; seen?: boolean }
  | {
      kind: "consent";
      chatId: string;
      agentName: string;
      agentDefinition: ConsentLaunchTuple;
      purpose: ConsentPurpose;
    };

/** The connection currently attached to a context. `deliverReceipt`
 * posts one settled receipt projection on that connection. */
export type TabOwner = { tabId: string; notifySuperseded(): void; deliverReceipt(receipt: ReceiptView): void };

export type TabLaunch = {
  agentName: string;
  /** The launcher's opaque correlation id, echoed only on this launch's own
   * presentation. */
  startId?: string;
  /** The provisional chat the attempt registered, once one exists. */
  chatId?: string;
  /** The chat this attempt replaces: where the tab goes back to. */
  sourceChatId?: string;
  outcome?: { kind: "started"; chatId: string } | { kind: "failed"; notice: NoticeFrame };
};

export type TabContext = {
  readonly token: string;
  readonly projectId: string;
  readonly createdSeq: number;
  lastAttachSeq: number;
  lastDetachSeq: number;
  /** Beacon mark; attach consumes it. */
  pagehideSeq?: number;
  owner?: TabOwner;
  readonly viewContext: ChatViewContext;
  readonly readStates: ReadStates;
  readonly seenChats: Set<string>;
  readonly retainedStop: Map<string, string>;
  surface: TabSurface;
  launch?: TabLaunch;
};

type EvictionKey = { lastDetachSeq: number; createdSeq: number; token: string };

type TabContextStoreOptions = {
  projectId: string;
  mintToken?: () => string;
  maxDisconnected?: number;
  maxRetainedChars?: number;
  externalChars?: (token: string) => number;
  onEvict?: (context: TabContext) => void;
  /** A tab changed its draft for a chat. */
  onDraft?: (token: string, chatId: string, text: string) => void;
  maxEvictedTokens?: number;
};

export type TabContextStore = {
  readonly projectId: string;
  /** A fresh context, already owned when `owner` is supplied, so the cap can
   * never evict the context it returns. */
  mint(owner?: TabOwner): TabContext;
  get(token: string): TabContext | undefined;
  /** Contexts no connection currently owns (reloading or offline tabs). */
  detached(): readonly TabContext[];
  attach(token: string, owner: TabOwner): TabContext | undefined;
  detach(token: string, owner: TabOwner): boolean;
  /** `tabId` names the connection that sent the beacon; a beacon from
   * an older document never marks a context a newer owner now holds. */
  markPagehide(token: string, tabId?: string): boolean;
  resumeInputs(token: string, claimProjectId: string): ResumeInputs;
  dispose(): void;
};

/** Deterministic eviction order: least-recently-detached, then oldest, then token. */
export function compareEvictionOrder(a: EvictionKey, b: EvictionKey): number {
  if (a.lastDetachSeq !== b.lastDetachSeq) return a.lastDetachSeq - b.lastDetachSeq;
  if (a.createdSeq !== b.createdSeq) return a.createdSeq - b.createdSeq;
  return a.token < b.token ? -1 : a.token > b.token ? 1 : 0;
}

export function createTabContextStore(options: TabContextStoreOptions): TabContextStore {
  const mintToken = options.mintToken ?? (() => randomBytes(TAB_TOKEN_BYTES).toString("base64url"));
  const maxDisconnected = options.maxDisconnected ?? TAB_CONTEXT_LIMITS.maxDisconnectedPerProject;
  const maxRetainedChars = options.maxRetainedChars ?? TAB_CONTEXT_LIMITS.maxRetainedCharsPerProject;
  const externalChars = options.externalChars ?? (() => 0);
  const maxEvictedTokens = options.maxEvictedTokens ?? 256;
  const contexts = new Map<string, TabContext>();
  // Insertion-ordered: the oldest evicted token is forgotten first.
  const evicted = new Set<string>();
  let seq = 0;

  const retainedCharsOf = (context: TabContext): number =>
    context.viewContext.retainedChars() + externalChars(context.token);

  const disconnected = (): TabContext[] =>
    [...contexts.values()].filter(context => context.owner === undefined).sort(compareEvictionOrder);

  const evict = (context: TabContext): void => {
    contexts.delete(context.token);
    evicted.add(context.token);
    while (evicted.size > maxEvictedTokens) {
      const oldest = evicted.values().next().value;
      if (oldest === undefined) break;
      evicted.delete(oldest);
    }
    options.onEvict?.(context);
  };

  // Called from mint() and detach(): stops when only owned contexts remain.
  // `excluded` is the context mint() is about to own — it is never a victim.
  const enforceCaps = (excluded?: string): void => {
    const totalChars = (): number =>
      [...contexts.values()].reduce((total, context) => total + retainedCharsOf(context), 0);
    // Only what eviction can free counts as the eviction target. Owned
    // contexts (and the one mint() is about to own) are never victims, so when
    // they alone reach the cap the char loop cannot make progress and must not
    // tear down detached contexts for nothing.
    const unEvictableChars = (): number =>
      [...contexts.values()]
        .filter(context => context.owner !== undefined || context.token === excluded)
        .reduce((total, context) => total + retainedCharsOf(context), 0);
    const victims = (): TabContext[] =>
      disconnected().filter(context => context.token !== excluded);
    let detached = victims();
    while (detached.length > maxDisconnected || totalChars() > maxRetainedChars) {
      if (detached.length <= maxDisconnected && unEvictableChars() >= maxRetainedChars) break;
      const victim = detached[0];
      if (victim === undefined) break;
      evict(victim);
      detached = victims();
    }
  };

  return {
    projectId: options.projectId,
    mint(owner?: TabOwner) {
      const createdSeq = ++seq;
      const token = mintToken();
      const context: TabContext = {
        token,
        projectId: options.projectId,
        createdSeq,
        lastAttachSeq: 0,
        lastDetachSeq: createdSeq,
        viewContext: createViewContext((chatId, text) => options.onDraft?.(token, chatId, text)),
        readStates: createReadStates(),
        seenChats: new Set<string>(),
        retainedStop: new Map<string, string>(),
        surface: { kind: "launcher" },
      };
      contexts.set(context.token, context);
      if (owner !== undefined) {
        context.owner = owner;
        context.lastAttachSeq = ++seq;
      }
      // An owned context is never a victim; an ownerless mint keeps the
      // legacy cap behaviour for callers that attach separately.
      enforceCaps(owner === undefined ? undefined : context.token);
      return context;
    },
    get(token) {
      return contexts.get(token);
    },
    detached: () => disconnected(),
    attach(token, owner) {
      const context = contexts.get(token);
      if (context === undefined) return undefined;
      context.owner = owner;
      context.lastAttachSeq = ++seq;
      // The beacon before this attach is consumed by it.
      context.pagehideSeq = undefined;
      return context;
    },
    detach(token, owner) {
      const context = contexts.get(token);
      if (context === undefined || context.owner !== owner) return false;
      context.owner = undefined;
      context.lastDetachSeq = ++seq;
      enforceCaps();
      return true;
    },
    markPagehide(token, tabId) {
      const context = contexts.get(token);
      if (context === undefined) return false;
      // A late beacon from a replaced page must not make the live owner's
      // context resumable by a later duplicated tab.
      if (context.owner !== undefined && tabId !== undefined && context.owner.tabId !== tabId) return false;
      context.pagehideSeq = ++seq;
      return true;
    },
    resumeInputs(token, claimProjectId) {
      const context = contexts.get(token);
      if (context !== undefined && context.projectId === claimProjectId) {
        return {
          known: true,
          evicted: false,
          ownerLive: context.owner !== undefined,
          beaconRecorded: context.pagehideSeq !== undefined && context.pagehideSeq > context.lastAttachSeq,
          projectMatches: true,
        };
      }
      // A claim for another project discloses nothing, not even eviction.
      if (context === undefined && claimProjectId === options.projectId && evicted.has(token)) {
        return { known: false, evicted: true, ownerLive: false, beaconRecorded: false, projectMatches: true };
      }
      return { known: false, evicted: false, ownerLive: false, beaconRecorded: false, projectMatches: false };
    },
    dispose() {
      contexts.clear();
      evicted.clear();
    },
  };
}
