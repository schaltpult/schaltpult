// Browser-safe wire contract: shared view DTOs and the root/chat view frames.
// Type-only — no runtime imports.

import type { ProjectFeedFrame } from "../../agentOverview/projectFeed.js";
import type { AgentsBrowseFrame, AgentsSnapshot } from "../../agentsView/contract.js";
import type { OverviewSnapshot } from "../../agentOverview/contract.js";
import type { UserMessage } from "../../messages/model.js";
import type { AgentLiteralFormValues } from "../../discovery/agentConfig.js";
import type { SessionOptionsView, SlashCommandView } from "../../domain/acpProjection.js";
import type { AuthAccountView, QuotaView } from "./auth.js";

export type CatalogSnapshot = { name: string; displayName: string }[];

/** Footer payload (mirror of the reducer's UsageInfo). */
export type UsageView = { used?: number; size?: number; cost?: { amount: number; currency: string } };

/** 7F: one transcript row on the wire. Only the identity fields are shared;
 * `object` keeps host TimelineItems assignable, and the browser reads every
 * other field as opaque view data. A child-scope tool row additionally carries
 * the host-attached optional `receiptCwd` (bounded directory in effect when
 * the call arrived); root rows and older hosts omit it. */
export type ChatItemView = object & { type?: string; id?: string; receiptCwd?: string };

/** The Chat header's shared title/state projection — the
 * SAME card projection the overview renders (host-computed in panel.ts from
 * the coordinator's snapshot; the renderer never derives it). */
export type ChatHeaderView = {
  title: string;
  agent: string;
  directoryLabel: string;
  directory: string;
  stateWord: string;
  /** v2: host-built "N background tasks" text; absent = no indicator. */
  backgroundText?: string;
  /** The listed work behind `backgroundText`; travels with it. */
  backgroundItems?: readonly BackgroundItemView[];
  /** The whole chat can be forked now; absent = the agent does not support it. */
  forkOffered?: boolean;
  /** The agent's account; null = nothing to show now, absent = never reported. */
  account?: AuthAccountView | null;
  /** The usage limits of that account; null and absent as above. */
  quota?: QuotaView | null;
};

/** One entry of the agent's background-work list (v2), joined with what the
 * chat knows about it. Host-computed strings; ids only for navigation. */
export type BackgroundItemView = {
  /** Stable identity of the listed work. */
  key: string;
  kind: "terminal" | "tool" | "subagent" | "other";
  label: string;
  status: string;
  /** The terminal's working directory. */
  detail?: string;
  /** The terminal block inside that row. */
  terminalId?: string;
  /** The timeline row that shows it; also the target of Stop. */
  rowId?: string;
  /** The subagent's conversation. */
  childId?: string;
  /** The agent offers to cancel exactly this item. */
  canStop?: true;
};

/** Host→view frames plus the shell-local frames the browser delivers to a
 * mounted chat itself. The chat mount tolerates every variant it does not own. */
export type MessageSetFrame = { t: "message/set"; message: UserMessage };
export type MessageClearFrame = { t: "message/clear"; key: string };
export type MessagesSnapshotFrame = { t: "messages"; list: UserMessage[] };

/** Host-resolved starting modes for transcript scopes that hold no state of
 * their own: the user's last cycle, else the display setting, else `auto`. An absent or
 * malformed field resolves to `auto` in the renderer. */
export type DisplayDefaultsView = { reasoningMode?: string; toolMode?: string };

export type ViewFrames =
  /** Browser-safe shared-component snapshots. Type-only variants —
   * the chat mount's update switch tolerates messages it does not own. */
  | { t: "overview"; snapshot: OverviewSnapshot }
  | { t: "agents"; snapshot: AgentsSnapshot }
  | AgentsBrowseFrame
  | ProjectFeedFrame
  | {
      t: "view";
      view: "welcome";
      catalog: CatalogSnapshot;
      /** Host-computed most-recently-used agent name for the
       * current workspace cwd — the launcher's default selection (display
       * convenience only). */
      recentAgent?: string | null;
      /** Unified launcher prefill — the current (or named)
       * conversation's agent + working directory, plus the conversation to
       * return to on cancel. Absent = the plain welcome flow. */
      prefill?: {
        agentName: string | null;
        cwdDir: string | null;
        returnChatId: string | null;
      };
    }
  | {
      /** Add-agent form view. Errors keep the entered values. */
      t: "view";
      view: "add-form";
      /** Scalar prefill (edit flow) — args ride prefillArgs. */
      prefill?: { name: string; displayName: string; command: string; protocol?: "v1" | "v2" | "auto" };
      /** The exact ordered argv riding the prefill — the literal-array
       * editor's data; no guessed serialization. */
      prefillArgs?: string[];
      /** Edit mode: the settings key this form updates. Absent = the plain
       * add flow. Copy-only — the host still validates every submit. */
      editing?: string;
      /** Entered literal-array values kept on error re-push. */
      literalValues?: AgentLiteralFormValues;
      errors?: Partial<Record<"name" | "displayName" | "command" | "args", string>>;
      /** Name collision — inline "overrides existing agent definition" confirm. */
      overrideConfirm?: { name: string };
    }
  | {
      t: "view";
      view: "consent";
      chatId: string;
      agentName: string;
      displayName: string;
      command: string;
      /** Exact literal agent definition argv shown by the consent card. The
       * consent identity also covers the definition's env keys and a digest of
       * its env values (never displayed). Copied host-side; the renderer only
       * displays it (textContent, verbatim, never re-parsed). */
      args: string[];
      /** Sorted env key names of the definition being consented to; values
       * never leave the host. Empty when the definition has no env. */
      envKeys: string[];
      /** Standalone: the canonical project directory the launch will
       * use. Optional — the native VSIX consent card keeps its current DTO. */
      cwd?: string | null;
      localCodeWarning: string;
      npxNote: string | null;
    }
  | {
      t: "view";
      view: "show-chat";
      chatId: string;
      cwd: string;
      /** Present only on the presentation of the chat which this tab's own
       * start created; opaque correlation, never authority. */
      startId?: string;
      /** Draft-restore slot (null = none). */
      draft?: string | null;
      /** Item-id scroll anchor reported by the renderer on switch-away. */
      anchorItemId?: string | null;
      /** The chat was pinned at the bottom when last left. */
      pinned?: boolean;
      /** The browser draws this connection's unread marker. */
      showUnseenMarker?: boolean;
      /** Usage-footer slot (later plan wires the value; null = none). */
      usage?: UsageView | null;
      /** Host-computed banner line 1 (customTitle ?? sessionTitle ?? agent display name). */
      bannerTitle?: string | null;
      /** The chat-scoped auto-approve toggle state (never persisted). */
      autoApprove?: boolean;
      /** Available slash commands (null = none advertised). */
      availableCommands?: SlashCommandView[] | null;
      /** Canonical session options view (null = nothing captured). */
      sessionOptions?: SessionOptionsView | null;
      /** Agent-scoped favorites, keyed configId → favorite model values. */
      modelFavorites?: Record<string, readonly string[]>;
      /** A session load is in progress for this chat — the
       * overlay rides the snapshot envelope so a reload reconstructs it. */
      loadInProgress?: boolean;
      /** Host-computed overlay sub-line label ({label} · {cwd basename}). */
      loadLabel?: string | null;
      /** Host-mirrored composer height — rides every replay
       * tail (focus/webview-ready/visibility); undefined = default 120. */
      composerHeight?: number;
      /** The two-line header's shared projection fields. */
      header?: ChatHeaderView | null;
      displayDefaults?: DisplayDefaultsView;
    }
  /** `childId` marks a child transcript's own snapshot
   * (the rev space is the child reducer's); root snapshots stay unchanged.
   * An in-place resume install carries the saved viewport so the
   * mounted renderer positions without a `view show-chat`; native snapshots
   * omit both fields. */
  | {
      t: "snapshot";
      chatId: string;
      childId?: string;
      rev: number;
      items: ChatItemView[];
      firstUnseenItemId?: string | null;
      anchorItemId?: string;
      pinned?: boolean;
    }
  /** Host→webview only, posted once after a genuine
   * hidden→visible replay — the renderer scrolls the scoped transcript end. */
  | { t: "reveal"; chatId: string; childId?: string }
  /** Live usage/title/options/commands/autoApprove
   * refresh for the focused chat (reload-safe: the same values ride the
   * show-chat tail, so no new session/update is needed). */
  | {
      t: "session-meta";
      chatId: string;
      bannerTitle: string;
      usage: UsageView | null;
      availableCommands?: SlashCommandView[] | null;
      sessionOptions?: SessionOptionsView | null;
      autoApprove?: boolean;
      /** Header refresh — patched in place, never a re-shell. */
      header?: ChatHeaderView | null;
      /** Global, like the defaults themselves: adopted for every open scope. */
      displayDefaults?: DisplayDefaultsView;
    }
  /** The starting display modes moved (a cycle, another tab, a setting edit).
   * Global and carries nothing else, so a replay can never overwrite per-chat
   * state; the mount re-seeds every scope nobody cycled. */
  | { t: "display-defaults"; displayDefaults: DisplayDefaultsView }
  /** Live favorites echo for the owning chat (reload-safe via `view`). */
  | { t: "model-favorites"; chatId: string; favorites: Record<string, readonly string[]> }
  /** `childId` scopes a child timeline op; absent = root. */
  | { t: "op"; chatId: string; childId?: string; rev: number; op: { kind: "append" | "patch" | "remove"; item?: ChatItemView; id?: string; patch?: ChatItemView; [k: string]: unknown } }
  /** This connection's first-unseen item changed. Per
   * connection only — an ack never reaches another tab. */
  | { t: "unseen"; chatId: string; firstUnseen: { itemId: string; revision: number } | null }
  /** Live load-overlay state for the named chat. Host-owned;
   * the renderer never clears it on its own. */
  | { t: "load/overlay"; chatId: string; up: boolean; label?: string | null }
  | {
      t: "turn";
      chatId: string;
      phase: string;
      ready: boolean;
      /** The header state line's refreshed shared word. */
      stateWord?: string | null;
      /** v2: host-built "N background tasks"; empty/absent = none. */
      backgroundText?: string | null;
      backgroundItems?: readonly BackgroundItemView[];
      /** The live turn's captured-cancel identity; null when
       * no live turn — the renderer echoes it verbatim on cancel, never a
       * fabricated target. */
      identity?: { generation: number; turnToken: number } | null;
      /** Host fact: the Send now control is offered (live v2 connection and busy for send). */
      sendNowOffered?: boolean;
      /** Host fact: Enter's busy-send mode is send-now while the control is offered. */
      sendNowDefault?: boolean;
      /** Host fact: the whole chat can be forked now; absent = never supported. */
      forkOffered?: boolean;
      /** The agent's account; null = nothing to show now, absent = never reported. */
      account?: AuthAccountView | null;
      /** The usage limits of that account; null and absent as above. */
      quota?: QuotaView | null;
    }
  /** v2: a background-work count change that does not move the turn. */
  | { t: "background"; chatId: string; text: string; items?: readonly BackgroundItemView[] }
  /** Inline chat-scoped Stop/Keep card for the named chat (never a modal). */
  | { t: "close/confirm"; chatId: string; /** Host-built reason; absent = the renderer's own sentence. */ text?: string }
  /** Pinned removal confirmation card on the welcome view. */
  | { t: "remove/confirm-card"; agentName: string; liveChats: number };
