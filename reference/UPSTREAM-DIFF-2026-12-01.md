# ACP reference docs — upstream diff vs. local snapshot

Compared: 2026-12-01. Local snapshot last refreshed 2026-11-08.
Fresh copies fetched from agentclientprotocol.com (all `.md` URLs listed in `llms.txt`).
Diffs are computed after normalizing the known ingest transformations (upstream
boilerplate header/footer lines, trailing blank lines). A `+` line is added upstream,
`-` means removed upstream relative to our snapshot.

Snapshotted pages: 152. New: 17. Changed: 80. Unchanged: 55.

## Summary

The main event since the previous snapshot is the **ACP v2 Preview** (2026-11-20)
and the **stabilization of Subagent Sessions** (2026-11-20). v2 is no longer
described as a Draft; it is a Preview that is ready to build on but not frozen.
Version negotiation remains per connection, and v1 remains supported.

1. **Subagents are stable in v1 and part of the v2 baseline.** New normative
   pages `protocol-v1/subagents.md` and `protocol-v2/subagents.md` replace the
   draft-only framing. In v1, Clients opt in with
   `clientCapabilities.subagents: {}`. In v2, every Client must handle
   `subagent_update`, `session_message`, `session_message_chunk`, and child
   sessions; there is no capability. The RFD (`rfds/subagents.md`) remains as
   design rationale and now records the finalized rules.
2. **Prompt steering is still not defined.** The v2 Preview announcement says
   explicitly that steering and queueing of prompts are not part of Preview.
   `prompt-lifecycle.md` allows a Client to send `session/prompt` during active
   work and leaves it to the Agent whether insertion steers the current work or
   starts the next round. No steering capability or method exists yet.
3. **Subagent steering is prohibited, not merely undefined.** The normative
   Subagents page lists `session/prompt`, `session/resume`, `session/close`,
   `session/delete`, `session/set_config_option`, and every other request as
   not permitted on a child session. `cancel` is the only defined child
   capability. A Client observes a child and answers the Agent's requests for
   it; it cannot give the child new work.
4. **New stable features in both protocol versions:** elicitation, terminal
   authentication, tool call names, session notices, session compaction,
   client-provided system prompts, plan operations (`plan_update` /
   `plan_removed`), and subagent sessions. A `speed` config category moved to
   Completed on 2026-11-26.
5. **v2 protocol additions since the Draft:** required `messageId` on the
   `session/prompt` response; optional `idempotencyKey`; `replay_complete`;
   foreground `unknown` state; `background` list; `tool_call/cancel` and
   `terminal/cancel`; `paused` tool status; session-directed messages;
   `session` tool-call content; four retry classes; stricter JSON-RPC rules
   (no batches, non-null request IDs, required error codes). `session_message`
   and `session_message_chunk` moved from the RFD drafts into the v2 baseline.
6. **v1 additions:** `subagents` Client capability; `subagent_update`,
   `session_message`, and `session_message_chunk`; `session` tool-call content;
   `plan` Client capability and identified plan operations; speed config
   category. `prompt-turn.md`, `tool-calls.md`, `initialization.md`, and
   `agent-plan.md` carry the new normative text.
7. **New RFD pages:** `rfds/agent-skills.md`, `rfds/prompt-suggestions.md`,
   `rfds/session-cursors.md`, `rfds/session-options.md`,
   `rfds/speed-config-category.md`, `rfds-v2/idempotency-keys.md`, and
   `rfds-v2/session-replay-complete.md`.

## Subagents and steering: the normalized rules

From `protocol-v2/subagents.md` (normative, Preview):

> A Client observes a child session and answers the requests the Agent sends
> for it. It cannot give the child new work. A Client-initiated request or
> notification that changes a child session or its runtime is not permitted
> unless that child's `capabilities` enable it. This is an allowlist [...]

> | `session/prompt`, `session/resume`, `session/close`, `session/delete`,
> `session/set_config_option`, and every other request | Not permitted |

> `cancel` is the only capability defined for a child session. It enables
> `session/cancel` and nothing else.

From `protocol-v2/prompt-lifecycle.md` (ordinary sessions, not children):

> Clients **MAY** send `session/prompt` in any state, including while
> foreground work is `running` or `requires_action`. The Agent either inserts
> the prompt right away or holds it and inserts it later. [...] What inserting
> during active work means, such as steering the current turn or starting the
> next one, is up to the Agent. Agents **MUST NOT** reject a prompt only
> because foreground work is active.

> Future capabilities may let Agents advertise steering or queueing behavior.

From `announcements/acp-v2-preview.md`:

> Not everything you may be waiting for is in this Preview. [...] neither is
> steering and queueing of prompts. We designed v2 with both in mind, but we
> didn't tie them to this release.

## Per-file status

### New pages

| File | Status |
|---|---|
| `announcements/acp-v2-preview.md` | new |
| `announcements/auth-methods-stabilized.md` | new |
| `announcements/plan-operations-stabilized.md` | new |
| `announcements/session-compaction-stabilized.md` | new |
| `announcements/session-notices-stabilized.md` | new |
| `announcements/speed-config-category-stabilized.md` | new |
| `announcements/subagents-stabilized.md` | new |
| `get-started/related-protocols.md` | new |
| `protocol-v1/subagents.md` | new |
| `protocol-v2/subagents.md` | new |
| `rfds-v2/idempotency-keys.md` | new |
| `rfds-v2/session-replay-complete.md` | new |
| `rfds/agent-skills.md` | new |
| `rfds/prompt-suggestions.md` | new |
| `rfds/session-cursors.md` | new |
| `rfds/session-options.md` | new |
| `rfds/speed-config-category.md` | new |

### Changed pages

| File | +/− |
|---|---|
| `protocol-v1/agent-plan.md` | +87 −3 |
| `protocol-v1/authentication.md` | +4 −4 |
| `protocol-v1/cancellation.md` | +1 −1 |
| `protocol-v1/elicitation.md` | +1 −1 |
| `protocol-v1/error.md` | +3 −1 |
| `protocol-v1/extensibility.md` | +2 −2 |
| `protocol-v1/initialization.md` | +35 −5 |
| `protocol-v1/overview.md` | +3 −0 |
| `protocol-v1/prompt-turn.md` | +94 −9 |
| `protocol-v1/schema.md` | +1116 −40 |
| `protocol-v1/session-config-options.md` | +17 −4 |
| `protocol-v1/session-delete.md` | +1 −1 |
| `protocol-v1/session-list.md` | +1 −1 |
| `protocol-v1/session-setup.md` | +3 −3 |
| `protocol-v1/slash-commands.md` | +1 −1 |
| `protocol-v1/tool-calls.md` | +31 −2 |
| `protocol-v2/agent-plan.md` | +61 −4 |
| `protocol-v2/authentication.md` | +22 −19 |
| `protocol-v2/cancellation.md` | +22 −10 |
| `protocol-v2/content.md` | +32 −14 |
| `protocol-v2/elicitation.md` | +85 −20 |
| `protocol-v2/error.md` | +8 −4 |
| `protocol-v2/extensibility.md` | +12 −12 |
| `protocol-v2/initialization.md` | +20 −18 |
| `protocol-v2/migration.md` | +188 −91 |
| `protocol-v2/overview.md` | +67 −9 |
| `protocol-v2/prompt-lifecycle.md` | +301 −76 |
| `protocol-v2/schema.md` | +1910 −1087 |
| `protocol-v2/security.md` | +6 −4 |
| `protocol-v2/session-config-options.md` | +35 −17 |
| `protocol-v2/session-delete.md` | +4 −3 |
| `protocol-v2/session-list.md` | +8 −11 |
| `protocol-v2/session-setup.md` | +126 −44 |
| `protocol-v2/slash-commands.md` | +12 −11 |
| `protocol-v2/tool-calls.md` | +118 −49 |
| `protocol-v2/transports.md` | +12 −12 |
| `rfds-v2/background-work.md` | +48 −13 |
| `rfds-v2/client-filesystem-terminal-capabilities.md` | +1 −0 |
| `rfds-v2/diff-file-states.md` | +3 −1 |
| `rfds-v2/enum-variant-extension.md` | +6 −2 |
| `rfds-v2/message-updates.md` | +2 −1 |
| `rfds-v2/meta-patches.md` | +4 −2 |
| `rfds-v2/overview.md` | +53 −15 |
| `rfds-v2/permission-requests.md` | +12 −0 |
| `rfds-v2/plan-variants.md` | +14 −11 |
| `rfds-v2/prompt.md` | +39 −27 |
| `rfds-v2/required-session-methods.md` | +1 −0 |
| `rfds-v2/session-resume-replay.md` | +7 −2 |
| `rfds-v2/terminal-output.md` | +1 −0 |
| `rfds-v2/tool-call-updates.md` | +1 −0 |
| `rfds/about.md` | +4 −11 |
| `rfds/additional-directories.md` | +1 −1 |
| `rfds/auth-methods.md` | +4 −1 |
| `rfds/boolean-config-option.md` | +1 −1 |
| `rfds/client-system-prompt.md` | +1 −1 |
| `rfds/elicitation.md` | +10 −4 |
| `rfds/end-turn-token-usage.md` | +1 −1 |
| `rfds/get-auth-state.md` | +22 −5 |
| `rfds/introduce-rfd-process.md` | +4 −9 |
| `rfds/mcp-over-acp.md` | +104 −5 |
| `rfds/plan-operations.md` | +84 −30 |
| `rfds/request-cancellation.md` | +2 −1 |
| `rfds/session-archive.md` | +1 −1 |
| `rfds/session-close.md` | +1 −1 |
| `rfds/session-compaction.md` | +4 −1 |
| `rfds/session-config-options.md` | +1 −1 |
| `rfds/session-fork.md` | +69 −1 |
| `rfds/session-notices.md` | +1 −1 |
| `rfds/session-resume.md` | +1 −1 |
| `rfds/session-set-title.md` | +1 −1 |
| `rfds/session-status.md` | +1 −1 |
| `rfds/session-usage.md` | +1 −1 |
| `rfds/subagents.md` | +362 −75 |
| `rfds/tool-call-name.md` | +1 −1 |
| `rfds/updates.md` | +74 −0 |
| `updates.md` | +56 −0 |
| `announcements/request-cancellation-stabilized.md` | +1 −1 |
| `get-started/agents.md` | +5 −1 |
| `get-started/clients.md` | +36 −2 |
| `get-started/registry.md` | +4 −0 |

Many small entries are list churn, capitalization/`MUST`/`MAY` normalization,
typo fixes, or link updates. The substantive pages are the v1/v2 protocol and
schema pages, the subagent pages, and `rfds/subagents.md`.

# Verdict

**Update applied.** The snapshot now reflects ACP v2 Preview and stable
Subagent Sessions. The answer to "can ACP v2 do subagent steering?" is **no**:
child sessions are restricted to observation, Agent-request responses, and
explicitly advertised cancel controls. Ordinary-session prompt insertion during
active work exists, but its steering semantics are Agent-defined and the
protocol has no steering method or capability yet.
