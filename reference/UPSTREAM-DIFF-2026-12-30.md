# ACP reference docs — upstream diff vs. local snapshot

Compared: 2026-12-30. Local snapshot last refreshed 2026-12-15.
Fresh copies fetched from agentclientprotocol.com (all `.md` URLs listed in `llms.txt`).
Diffs are computed after normalizing the known ingest transformations (upstream
boilerplate header/footer lines, the YAML frontmatter block now served on every
page, trailing blank lines). A `+` line is added upstream, `-` means removed
upstream relative to our snapshot.

Snapshotted pages: 159. New: 0. Changed: 47. Unchanged: 112. Removed: 0.

## Summary

No feature moved to stable and no announcement was added (`updates.md` and
`rfds/updates.md` changed only in the new frontmatter/footer). ACP v2 remains a
Preview. The diff is a large round of clarifications across the v2 Preview
pages, plus a rewrite of the Session Rewind RFD that drops it from v1.

1. **Session Rewind is now v2 only (RFD rewritten 2026-12-16 to 2026-12-26).**
   `rfds/session-rewind.md` (+169 −133) removes the v1 method, update, and both
   capabilities (the v1 unstable schema 1.38.0 had shipped them). On v2 the
   Client advertises `capabilities.session.rewind`; the Agent advertises
   `capabilities.rewind` on each cursor and MUST NOT send `session_rewound` or
   advertise `rewind` without it. A rewind cancels foreground work, stops
   background work started by removed entities, removes child sessions whose
   first `subagent_update` arrived after the cursor, invalidates the named
   cursor and every cursor anchored to a removed entity, and is not replayed.
   The RFD adds a "Why only v2?" section (v1 agents can omit live user messages
   and the prompt response has no `messageId`, so several prompts can share an
   anchor), a migration section for SDK 1.38.0 bindings (Rust 5.9.0, TypeScript
   2.15.0, claude-agent-acp #1848, codex-acp #899), and settles all open
   questions. `rfds/session-cursors.md` and `rfds/session-fork.md` follow.
2. **v2 request IDs are limited to interoperable JSON numbers (2026-12-23).**
   `protocol-v2/overview.md` adds a "Request IDs" section: `id` is a string or
   an integer within `±9007199254740991` (RFC 8259 §6 range); receivers MUST
   preserve value and type (`1` vs `"1"` are different requests) in responses,
   `$/cancel_request`, and request-scoped elicitations. Invalid IDs, including
   `null`, get `-32600` with `id: null`. `rfds-v2/overview.md`,
   `rfds-v2/idempotency-keys.md`, `protocol-v2/migration.md`, `cancellation.md`,
   `elicitation.md`, `error.md`, and `rfds/proxy-chains.md` are aligned.
3. **v2 replay and resume failure rules are rewritten.** `session-setup.md`
   (+65 −48) replaces the replay-complete section: overwriting replay requests
   on one connection must be rejected `-32600` or queued; replay starts on
   receipt (or dequeue); the Agent holds live updates until `replay_complete`
   or an error; per-session markers include children announced during replay;
   historical `usage_update`, `session_info_update`, `config_option_update`,
   and `available_commands_update` SHOULD NOT be replayed. New "When resume
   fails" and "Closing during replay" sections define an active session that
   stays active (held updates follow the error, incomplete fields are restored
   before dependent chunks/patches) versus an inactive session that stays
   inactive (Agent cancels its outstanding requests with `$/cancel_request`
   and discards unsent updates). `rfds-v2/session-replay-complete.md` and
   `rfds-v2/session-resume-replay.md` match.
4. **Session-directed messages are redefined around two linked views.**
   `protocol-v1/prompt-turn.md` (+52 −44) and
   `protocol-v2/prompt-lifecycle.md` (+67 −53) say each transcript view has its
   own `messageId`; only `session_message` carries optional participant IDs and
   `senderMessageId`/`recipientMessageId` cross-references; conflicting
   references make views unlinked, and Clients MUST NOT link by matching
   `messageId`. Chunk `_meta` is local to the chunk; omit/`null`/empty-list
   patch rules repeat. Parent-to-child prompts SHOULD be reported as incoming
   `session_message` (not `user_message_chunk`/`user_message`), and an unknown
   sender MUST NOT be assumed to be the parent. `rfds/subagents.md`,
   `rfds-v2/background-work.md`, and both `subagents.md` pages align replay
   rules for messages and `session` references naming unavailable children.
5. **Initial config option values are re-specified.** Both
   `session-config-options.md` pages and `rfds/session-options.md` rewrite the
   validation table: malformed entries, duplicate `configId`s, and unsupported
   value `type`s reject the whole setup request with `-32602` (in v2 even when
   the `configId` is unknown); otherwise unknown `configId`, type mismatch, or
   a value not accepted at that point is ignored. The setup response reports
   actual values. `session/set_config_option` MUST NOT be rejected because
   foreground work is active; its response may report a different
   `currentValue`. In v2, a failed resume on an active session SHOULD send
   `config_option_update` for changes that took effect, and other connections
   SHOULD be notified whether or not the resume succeeds. `session/options`
   (v2) now accepts `additionalDirectories`; the v1/v2 schema pages and
   `protocol-v1/error.md` / `protocol-v2/error.md` follow the wording.
6. **Tool-call and terminal cancellation is tightened.** In both v2
   `tool-calls.md` and `rfds-v2/background-work.md`, an Agent implementing
   `tool_call/cancel` or `terminal/cancel` MUST return `-32602` for an
   unknown, final/finished, or non-cancellable item, including retries after
   the work completed. An empty cancellation result only means accepted.
7. **Background work list rules are tightened.** `protocol-v2/prompt-lifecycle.md`
   and `rfds-v2/background-work.md` replace the announcement/removal bullets
   with explicit "First appearance", "Ongoing work" (listed tool calls stay
   listed while pending/paused), "Moving to the foreground" (waited-on items
   leave the list, even a child with its own background), and "Completion"
   (report outcome before removal). Trace examples gain a terminal-exits case
   and a foreground-starts-waiting case.
8. **Auth status updates may repeat; v2 forbids them without the capability.**
   `protocol-v1/authentication.md`, `protocol-v2/authentication.md`,
   `rfds/get-auth-state.md`, and both schema pages drop "SHOULD only send when
   status differs"; an update may repeat the held status. v2 adds that an
   Agent that does not advertise `auth.status` MUST NOT send
   `auth/status_update`.
9. **Idempotency-keys RFD revised (2026-12-24).** `rfds-v2/idempotency-keys.md`
   now requires a new `messageId` per insertion (hash `sessionId` +
   `idempotencyKey` plus a random suffix or separate lookup, not UUIDv5 as the
   ID), updates key-retention wording, records that claude-agent-acp #1657 and
   codex-acp #775 implemented lookup, and updates the method audit. Matching
   changes appear in `protocol-v2/prompt-lifecycle.md` and `overview.md`.
10. **Smaller changes:** `protocol-v1/tool-calls.md` / `protocol-v2/tool-calls.md`
    session references (display-only, replay may keep an unavailable ID);
    v1 `session_message` sections and `subagents.md` replay filters; error pages
    copy `params.sessionId` into `data.sessionId`; `session-titles.md` (both)
    and `rfds/session-set-title.md`; `protocol-v2/session-list.md` read-only
    wording and `cwd` filter; `protocol-v2/session-setup.md` cwd/MCP validation
    (duplicate names, absolute `command`, connect after validation) and initial
    state replacement; `protocol-v2/agent-plan.md`/`rfds/plan-operations.md`
    drop the `plan_removed` empty-items workaround; `rfds/mcp-over-acp.md` adds
    per-session `serverId` guidance and child sessions; `rfds/quotas-and-limits.md`
    closes the model-per-pool question; `rfds/token-usage.md` corrects the
    Claude Agent SDK mapping (0.3.355); `protocol-v2/migration.md` checklist
    expansions; directory/library churn in `get-started/*` and
    `libraries/java.md`; `announcements/acp-v2-preview.md` wording.

## Rewind: v2 only, and why

From `rfds/session-rewind.md`:

> This RFD adds [`session/rewind`] to connections that negotiate
> `protocolVersion: 2`. Each accepted prompt has a message ID, so the Client can
> tell which prompts to keep.

> On a `protocolVersion: 1` connection, the Agent can omit live user messages
> from `session/update`. Its `session/prompt` response carries no `messageId`.
> ... The cursors before B and C can share an anchor even though they represent
> different positions.

> On v1 connections, stop calling `session/rewind` and advertising
> `clientCapabilities.session.rewind`. ... Keep `clientCapabilities.session.cursors`,
> `cursor_update`, and forking at a cursor.

> The Client also removes each child session whose first `subagent_update`
> arrived after the cursor, together with its descendants. A child announced
> before the cursor stays, and its own history does not change.

> Unless the Client advertised `capabilities.session.rewind`, the Agent
> **MUST NOT** advertise `capabilities.rewind` on a cursor and **MUST NOT**
> send `session_rewound`.

## Request IDs (v2)

From `protocol-v2/overview.md#request-ids`:

> For each request, the sender **MUST** set `id` to a string or an integer from
> `-9007199254740991` to `9007199254740991` inclusive.

> The receiver **MUST** preserve the value and type of a valid ID in its
> response. The number `1` and the string `"1"` identify different requests.
> This distinction also applies to `requestId` in cancellation notifications
> and request-scoped elicitations.

> If a message has a `method` and an invalid `id`, including `null`, the
> receiver **MUST** return `-32600` (Invalid request) with `id: null`.

## Replay and resume failures (v2)

From `protocol-v2/session-setup.md#replay-complete`:

> The marker has no request ID. Clients **SHOULD NOT** request a second replay
> of the same session on the same connection while the first is pending.

> If two otherwise valid replay requests overlap for the same session on one
> connection, the Agent **MUST** either reject the second with `-32600`
> (Invalid request) or queue it until it has answered the first and sent the
> updates it held.

> During replay, the Agent **MUST** hold live `session/update` notifications
> for that session until it sends `replay_complete` or returns an error.

> If replay stopped before `replay_complete`, the Agent **MUST** send held live
> updates in order after the error response.

> An inactive session becomes active only when `session/resume` succeeds.

> Agents **SHOULD NOT** replay historical `usage_update`,
> `session_info_update`, `config_option_update`, or
> `available_commands_update` notifications.

`protocol-v2/session-setup.md` also notes that a failed `session/resume` of an
already-active session can leave the request's MCP servers, workspace roots,
and configuration values applied while the session stays active.

## Initial config option values (v2)

From `protocol-v2/session-config-options.md#how-the-agent-handles-initial-values`:

> The Agent **MUST** reject the entire setup request with `-32602` (Invalid
> params) for a malformed entry, a duplicate `configId`, or a value `type` it
> does not support. These checks apply even when the `configId` is unknown.

> If the request passes these checks, the Agent considers each entry in order.
> It **MUST** ignore an entry if the `configId` is unknown, the option expects
> a different value type, or the option does not accept the value at that
> point.

> On success, the Agent **SHOULD NOT** send `config_option_update` for these
> entries on the requesting connection.
>
> If the resume fails and the session stays active, the Agent **SHOULD** send
> `config_option_update` on that connection for any changes that took effect.

## Cancellation

From `protocol-v2/tool-calls.md`:

> An Agent that implements `tool_call/cancel` **MUST** respond with `-32602`
> (Invalid params) if the tool call is unknown, has a final status, or cannot
> be cancelled. This includes retries after the tool call finishes, even if the
> Agent accepted the first request.

## Per-file status

### New pages

None.

### Removed pages

None.

### Changed pages

| File | +/− |
|---|---|
| `announcements/acp-v2-preview.md` | +2 −2 |
| `get-started/agents.md` | +4 −0 |
| `get-started/clients.md` | +21 −1 |
| `libraries/java.md` | +21 −3 |
| `protocol-v1/authentication.md` | +3 −3 |
| `protocol-v1/error.md` | +3 −3 |
| `protocol-v1/prompt-turn.md` | +52 −44 |
| `protocol-v1/schema.md` | +43 −25 |
| `protocol-v1/session-config-options.md` | +7 −3 |
| `protocol-v1/session-titles.md` | +6 −3 |
| `protocol-v1/subagents.md` | +3 −2 |
| `protocol-v1/tool-calls.md` | +21 −14 |
| `protocol-v2/agent-plan.md` | +0 −2 |
| `protocol-v2/authentication.md` | +5 −5 |
| `protocol-v2/cancellation.md` | +1 −1 |
| `protocol-v2/content.md` | +4 −1 |
| `protocol-v2/elicitation.md` | +5 −7 |
| `protocol-v2/error.md` | +9 −7 |
| `protocol-v2/migration.md` | +56 −18 |
| `protocol-v2/overview.md` | +39 −23 |
| `protocol-v2/prompt-lifecycle.md` | +67 −53 |
| `protocol-v2/schema.md` | +274 −207 |
| `protocol-v2/session-config-options.md` | +51 −42 |
| `protocol-v2/session-list.md` | +7 −6 |
| `protocol-v2/session-setup.md` | +65 −48 |
| `protocol-v2/session-titles.md` | +8 −6 |
| `protocol-v2/slash-commands.md` | +2 −2 |
| `protocol-v2/subagents.md` | +10 −7 |
| `protocol-v2/tool-calls.md` | +22 −18 |
| `rfds-v2/background-work.md` | +8 −7 |
| `rfds-v2/idempotency-keys.md` | +54 −40 |
| `rfds-v2/overview.md` | +3 −2 |
| `rfds-v2/session-replay-complete.md` | +24 −20 |
| `rfds-v2/session-resume-replay.md` | +6 −6 |
| `rfds/get-auth-state.md` | +1 −1 |
| `rfds/mcp-over-acp.md` | +31 −3 |
| `rfds/message-id.md` | +2 −2 |
| `rfds/plan-operations.md` | +2 −1 |
| `rfds/proxy-chains.md` | +1 −1 |
| `rfds/quotas-and-limits.md` | +5 −3 |
| `rfds/session-cursors.md` | +31 −21 |
| `rfds/session-fork.md` | +25 −30 |
| `rfds/session-options.md` | +21 −23 |
| `rfds/session-rewind.md` | +169 −133 |
| `rfds/session-set-title.md` | +15 −8 |
| `rfds/subagents.md` | +9 −9 |
| `rfds/token-usage.md` | +2 −1 |

The directory/library edits are entry churn: `get-started/agents.md` adds
Empryo, Nodecode, Piⁿ, Plurnk; `get-started/clients.md` adds clients and apps;
`libraries/java.md` documents the current Maven modules and tutorial. The
substantive pages are the v2 Preview clarifications (`overview.md`,
`session-setup.md`, `prompt-lifecycle.md`, `session-config-options.md`,
`tool-calls.md`, schema pages), `protocol-v1/prompt-turn.md` and
`protocol-v1/tool-calls.md`, the Session Rewind RFD rewrite, and the v2 RFDs
(`idempotency-keys.md`, `session-replay-complete.md`,
`background-work.md`).

### Upstream draft pages (not in `llms.txt`)

Upstream also serves draft protocol pages under
`https://agentclientprotocol.com/protocol/v{1,2}/draft/*` (linked from RFDs;
observed: `session-rewind`, `session-fork`, `prompt-lifecycle`, `prompt-turn`,
`session-setup`, `subagents`, `quotas`, `overview`, `content`, `security`,
`slash-commands`, `initialization`, `schema`). They are absent from
`llms.txt` and the sitemap and were never snapshotted; this snapshot keeps the
same scope (the 159 pages listed in `llms.txt`).

# Verdict

**Update applied.** No new stable protocol surface; all changes are
clarifications to the v2 Preview pages and the RFD corpus. The snapshot now
carries v2-only Session Rewind (RFD), the RFC 8259 request-ID range, the
rewritten v2 replay/resume-failure rules, the two-view session-directed message
model, the rewritten initial-config-option validation, and the tightened
background-work and cancellation rules.
