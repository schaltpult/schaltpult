# ACP reference docs — upstream diff vs. local snapshot

Compared: 2026-12-15. Local snapshot last refreshed 2026-12-10.
Fresh copies fetched from agentclientprotocol.com (all `.md` URLs listed in `llms.txt`).
Diffs are computed after normalizing the known ingest transformations (upstream
boilerplate header/footer lines, trailing blank lines). A `+` line is added upstream,
`-` means removed upstream relative to our snapshot.

Snapshotted pages: 159. New: 3. Changed: 27. Unchanged: 129. Removed: 1.

## Summary

1. **Session options is stable in v1 and v2 (2026-12-15).** New normative
   "Options before a session exists" sections in
   `protocol-v1/session-config-options.md` (+137) and
   `protocol-v2/session-config-options.md` (+150) define `session/options`,
   the Agent's `sessionCapabilities.options` (v1) / `session.options` (v2)
   capability, and initial `configOptions` on session setup. The response
   carries `modes` in v1 and optional advisory `availableCommands` in v2.
   `configOptions` on `session/fork` stays unstable with `session/fork`.
   `rfds/session-options.md` moved to Completed and `rfds/updates.md` records
   the move.
2. **Session Rewind RFD is a new Draft (2026-12-11).** `rfds/session-rewind.md`
   proposes `session/rewind` at a session cursor, the `session_rewound` update,
   a `rewind` cursor capability, and a `session.rewind` Client capability in
   v1. `rfds/session-cursors.md` links it. No published schema page includes
   it.
3. **Token Usage RFD replaces End-Turn Token Usage.** `rfds/end-turn-token-usage.md`
   was renamed and rewritten as `rfds/token-usage.md`: `token_usage` session
   updates and `cumulativeUsage` on `usage_update`. The unstable `usage` field
   is removed from the v2 idle state (and from `rfds/subagents.md`); v2
   migration notes the Draft `token_usage` update and the removed
   `session.tokenUsage` capability. No published schema page includes
   `token_usage`.
4. **Quotas and Limits adds a pool `url`.** `rfds/quotas-and-limits.md` adds an
   optional absolute `url` to `QuotaPool`, which Clients may render as a link.
5. **Smaller edits:** v1 cancellation names `-32800` "Request cancelled";
   `rfds/session-options.md` updates option ordering and implementation
   references; `rfds/v2/idempotency-keys.md` moves `session/options` to the
   stable idempotent row; directory/list pages add and remove entries
   (`get-started/clients.md`, `get-started/agents.md`,
   `get-started/registry.md`, `libraries/community.md`).

## Stable in both versions: the normative text

From `protocol-v1/session-config-options.md` (v2 differs in the capability
name, the v1 `modes` response field, and v2's advisory `availableCommands`):

> Agents advertise support with `sessionCapabilities.options` in their
> `initialize` response [...] An Agent that advertises the capability **MUST**
> implement `session/options` and **MUST** accept `configOptions` on every
> session setup method it supports: `session/new`, `session/load`, and
> `session/resume`. If `sessionCapabilities.options` is omitted or `null`,
> Clients **MUST NOT** call `session/options` or send `configOptions` on
> session setup requests.

> `session/options` [...] params: `cwd` (required, absolute), optional
> `additionalDirectories`, optional `sessionId`. [...] The request has no
> `mcpServers` parameter.

> When it answers `session/options`, the Agent **MUST NOT** create or resume a
> session, send `session/update` notifications, add an entry to `session/list`,
> or change an existing session.

> The Agent applies the entries in list order, as if the Client had called
> `session/set_config_option` for each entry after the session was set up. [...]
> The Agent **MUST** ignore an entry whose `configId` is unknown, whose `type`
> does not match the option's type, or whose value is not allowed when it is
> applied. [...] The Agent **MUST** return the values the session actually has
> in `configOptions` in the setup response.

> The Agent **MUST** reject the request with `-32602` (Invalid params) if: an
> entry does not match the schema [...] two entries have the same `configId`.

From v2 `protocol-v2/session-config-options.md`:

> `availableCommands` lists the slash commands the Agent knows the session
> would have. [...] The list is advisory. [...] Clients **MUST** use the
> commands from the setup response and later `available_commands_update`
> notifications for the session itself.

From `protocol-v1/session-config-options.md` (boolean gating):

> Agents **MUST NOT** return `type: "boolean"` options unless the Client
> advertised `clientCapabilities.session.configOptions.boolean`.

The stable schema pages add `session/options`, `SessionOptionsRequest`,
`SessionOptionsResponse`, `InitialSessionConfigOption`, and initial
`configOptions` fields on `session/new` (v1 and v2), v1 `session/load`, and
`session/resume` (v1 and v2). v1/v2 `protocol/error.md` add that
`session/options` with an unknown `sessionId` responds with `-32002`.

## Still drafts

From `rfds/session-rewind.md` (Draft, 2026-12-11):

> This RFD adds `session/rewind` to ACP v1 and v2 [...] `session/rewind`
> removes a session's history after a session cursor. The session keeps its
> `sessionId` [...] A new `session_rewound` session update tells the Client
> which history to remove.

From `rfds/token-usage.md` (Draft; replaces the End-Turn Token Usage RFD):

> A new `token_usage` session update reports the tokens of a model call when
> the call completes. [...] A new `cumulativeUsage` field on `usage_update`
> reports a running total for a session and its subagents.

From `rfds/quotas-and-limits.md`:

> `url`: Absolute URL of a page where the user can see the pool's usage or
> manage its limits, for example the provider's usage settings.

## Per-file status

### New pages

| File | Status |
|---|---|
| `announcements/session-options-stabilized.md` | new |
| `rfds/session-rewind.md` | new |
| `rfds/token-usage.md` | new (replaces `rfds/end-turn-token-usage.md`) |

### Removed pages

| File | Status |
|---|---|
| `rfds/end-turn-token-usage.md` | removed upstream (HTTP 308 redirects to `rfds/token-usage.md`) |

### Changed pages

| File | +/− |
|---|---|
| `get-started/agents.md` | +1 −0 |
| `get-started/clients.md` | +10 −0 |
| `get-started/registry.md` | +0 −6 |
| `libraries/community.md` | +1 −0 |
| `protocol-v1/cancellation.md` | +3 −3 |
| `protocol-v1/error.md` | +2 −0 |
| `protocol-v1/initialization.md` | +8 −0 |
| `protocol-v1/overview.md` | +6 −0 |
| `protocol-v1/schema.md` | +240 −1 |
| `protocol-v1/session-config-options.md` | +137 −0 |
| `protocol-v1/session-setup.md` | +4 −0 |
| `protocol-v2/error.md` | +2 −0 |
| `protocol-v2/initialization.md` | +8 −0 |
| `protocol-v2/migration.md` | +4 −2 |
| `protocol-v2/overview.md` | +7 −0 |
| `protocol-v2/schema.md` | +246 −0 |
| `protocol-v2/session-config-options.md` | +150 −0 |
| `protocol-v2/session-setup.md` | +4 −0 |
| `protocol-v2/slash-commands.md` | +2 −0 |
| `rfds-v2/idempotency-keys.md` | +2 −1 |
| `rfds/quotas-and-limits.md` | +8 −0 |
| `rfds/session-cursors.md` | +7 −6 |
| `rfds/session-options.md` | +8 −6 |
| `rfds/session-usage.md` | +2 −2 |
| `rfds/subagents.md` | +6 −4 |
| `rfds/updates.md` | +13 −1 |
| `updates.md` | +8 −0 |

The directory/list edits are entry churn: `get-started/clients.md` adds
clients, `get-started/agents.md` adds AgentPark, `get-started/registry.md`
removes the Agoragentic card, and `libraries/community.md` adds buraq. The
substantive pages are the two Session Config Options pages, the two schema
pages, `rfds/session-options.md`, `rfds/session-rewind.md`,
`rfds/token-usage.md`, `rfds/subagents.md` and `protocol-v2/migration.md`.

# Verdict

**Update applied.** The snapshot now carries Session options as stable in v1
and v2, with `session/options`, initial `configOptions` on session setup, and
the `sessionCapabilities.options` / `session.options` capability in both
schema pages. Still draft-only and absent from the published schema pages:
Quotas and Limits (`-32003`), Token Usage (`token_usage`, `cumulativeUsage`),
Session Rewind (`session/rewind`, `session_rewound`), and `-32004`
(Overloaded) from `rfds/mcp-over-acp.md`.
