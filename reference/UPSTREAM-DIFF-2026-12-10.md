# ACP reference docs — upstream diff vs. local snapshot

Compared: 2026-12-10. Local snapshot last refreshed 2026-12-01.
Fresh copies fetched from agentclientprotocol.com (all `.md` URLs listed in `llms.txt`).
Diffs are computed after normalizing the known ingest transformations (upstream
boilerplate header/footer lines, trailing blank lines). A `+` line is added upstream,
`-` means removed upstream relative to our snapshot.

Snapshotted pages: 157. New: 5. Changed: 33. Unchanged: 119. Removed: 0.

## Summary

Two features became stable in both protocol versions since the previous snapshot:
**Authentication status** (2026-12-07) and **Client-set session titles**
(2026-12-09). Both are additions to v1 and v2; neither changes an existing
method. v2 is still a Preview, and the subagent and prompt-lifecycle rules from
the last record are untouched.

1. **`session/set_title` is stable in v1 and v2.** New normative pages
   `protocol-v1/session-titles.md` and `protocol-v2/session-titles.md`. The
   Agent capability is `sessionCapabilities.title` in v1 and `session.title` in
   v2. The session does not have to be active on the connection, the response
   returns the title the Agent stored, and a Client-set title wins over a
   generated one. `rfds/session-set-title.md` moved to Completed.
2. **`auth/status` is stable in v1 and v2.** New "Authentication status"
   sections in `protocol-v1/authentication.md` (+203) and
   `protocol-v2/authentication.md` (+213): a request with no parameters, a
   `state` plus a display-only `accounts` list, and the
   `auth/status_update` snapshot notification. The Agent capability is
   `agentCapabilities.auth.status` in v1 and `capabilities.auth.status` in v2.
   `rfds/get-auth-state.md` moved to Completed.
3. **v2 `usage_update` is now a full patch.** `used` and `size` join `cost` as
   optional, nullable patch fields (`protocol-v2/prompt-lifecycle.md`,
   `protocol-v2/schema.md`). v1 is unchanged: `used` and `size` stay required.
   In the v2 schema both go from `uint64` *required* to `integer | null`.
4. **Quotas and Limits is a new Draft RFD** (`rfds/quotas-and-limits.md`): the
   `quota/status` request, the `quota/status_update` notification, the `quota`
   Agent capability, and the new error code `-32003` (Quota exceeded). It is
   in the schemas only, behind `unstable_quota`; the published schema pages
   carry none of it.
5. **Other RFD moves** (`rfds/updates.md`): Session options → Preview
   (2026-12-07); Client-Set Session Titles → Preview (2026-12-03) before
   Completed; an `auth/status` → Preview entry dated 2026-11-20.
6. **`rfds/mcp-over-acp.md` dropped its own error codes.** `-33000`..`-33002`
   are replaced by ACP codes, and `-32004` (Overloaded) is introduced. The
   Streamable HTTP adapter now has to translate an outer ACP error code
   before reporting it to the HTTP client.
7. **`rfds/session-fork.md` was rewritten around the fork point** (revisions
   2026-12-08 to 2026-12-10). It now defines a fork without `cursorId`, which
   was previously described as "fork the whole session". It changes no schema
   type; its protocol pages are still the draft Session Fork pages.
8. **Smaller normative edits:** v1 `protocol-v1/schema.md` upgrades the
   cancelled stop reason from **SHOULD** to **MUST** catch exceptions; both
   schema pages type `rawInput` and `rawOutput` as `any` instead of `object`,
   and the v1 page does the same for error `data`;
   `protocol-v1/session-setup.md` marks `env` as *required*;
   `rfds/proxy-chains.md` defines the chain's protocol version;
   `protocol-v2/migration.md` lists `session.prompt.skill` and
   `session.commands.skill` as Draft only; `rfds/session-options.md` requires
   absolute paths in `additionalDirectories` and names the boolean gate
   `clientCapabilities.session.configOptions.boolean`.
9. **Library and directory pages:** `libraries/rust.md` says no crate features
   are enabled by default and drops the `Agent`/`Client` trait wording;
   `libraries/typescript.md` lost its "Deprecated classes" section;
   `get-started/agents.md` and `get-started/clients.md` are now tables.

## Stable in both versions: the normative text

From `protocol-v1/session-titles.md` (v2 differs only in the capability name
and the notification rule; v2 also says the title is plain text):

> If `sessionCapabilities.title` is omitted or `null`, the Agent does not
> support the method, and Clients **MUST NOT** call it.

> The title the Agent stored. It differs from the requested title if the Agent
> normalized it. Clients **SHOULD** display this value rather than the one they
> sent.

> * After `session/set_title` succeeds, the Agent **SHOULD NOT** replace the
> title with one it generates.

> * If the session is active on a connection, the Agent **MAY** send a
> `session_info_update` with the stored title on that connection [...]

From `protocol-v2/session-titles.md` (the one rule that differs):

> * Agents **SHOULD** send a `session_info_update` with the stored title on
> each connection where the session is active [...]

From `protocol-v1/authentication.md` (v2 text is the same except for
`authenticate`/`auth/login`, `logout`/`auth/logout` in one sentence, and a
plain-text remark on account fields):

> Agents that advertise `agentCapabilities.auth.status` **MUST** accept
> `auth/status` at any time after `initialize`.

> The Agent **MUST NOT** reject the request with `-32000` (Authentication
> required), because Clients call it to learn whether authentication is
> required.

> Clients **MUST** treat a `state` they do not recognize as `unknown`.

> The notification carries the same fields as the `auth/status` response. Each
> notification is a complete snapshot, not a diff. It replaces the status the
> Client holds. It applies to the whole connection, not to one session.

The request "has no parameters"; `state` is one of `authenticated`,
`unauthenticated`, `not_required`, `unknown`. `accounts` is display-only:
Clients **MUST NOT** use it to decide whether the user needs to sign in, and
**SHOULD NOT** log `name`, `email`, or `organization`.

From `announcements/auth-status-stabilized.md`:

> The method, the notification, and the capability are the same in both
> protocol versions.

## Still drafts

From `protocol-v2/prompt-lifecycle.md` (v2 `usage_update`; revision dated
2026-12-09 in `rfds-v2/overview.md`):

> `used`, `size`, and `cost` are patch fields, so an update can carry only the
> values that changed. Omitting a field leaves its last reported value
> unchanged, `null` clears it, and a value replaces it, including a `cost` in a
> different currency. A Client holds no usage values until an update sets them.

From `rfds/quotas-and-limits.md` (Draft; `protocol-v2/migration.md` marks the
`quota` capability "Draft only"):

> `Quota exceeded` is a new ACP error code for a request or a prompt that fails
> because a quota limit was reached. Its number is `-32003`.

> An Agent that supports it advertises `quota: {}` in its capabilities. Without
> that capability, the Client MUST NOT call `quota/status`, and the Agent MUST
> NOT send `quota/status_update`.

From `rfds/mcp-over-acp.md`:

> The binding defines no error codes of its own. `-32002` (Resource not found)
> and `-32603` (Internal error) keep the meanings they have for every ACP
> method. [...] `-32004` (Overloaded) is a new ACP code.

From `rfds/session-fork.md`:

> * The agent **MUST NOT** reject the request only because it has no
> `cursorId`.

From `libraries/rust.md`:

> No features are enabled by default, so turn on the transport you need

(`cargo add agent-client-protocol --features stdio`, or `--features process`).

## Per-file status

### New pages

| File | Status |
|---|---|
| `announcements/auth-status-stabilized.md` | new |
| `announcements/session-titles-stabilized.md` | new |
| `protocol-v1/session-titles.md` | new |
| `protocol-v2/session-titles.md` | new |
| `rfds/quotas-and-limits.md` | new |

### Changed pages

| File | +/− |
|---|---|
| `get-started/agents.md` | +76 −56 |
| `get-started/clients.md` | +290 −236 |
| `get-started/registry.md` | +8 −2 |
| `libraries/kotlin.md` | +3 −2 |
| `libraries/rust.md` | +20 −12 |
| `libraries/typescript.md` | +0 −11 |
| `protocol-v1/authentication.md` | +203 −1 |
| `protocol-v1/error.md` | +4 −2 |
| `protocol-v1/initialization.md` | +41 −0 |
| `protocol-v1/overview.md` | +46 −1 |
| `protocol-v1/schema.md` | +401 −49 |
| `protocol-v1/session-list.md` | +3 −1 |
| `protocol-v1/session-setup.md` | +1 −1 |
| `protocol-v2/authentication.md` | +213 −3 |
| `protocol-v2/content.md` | +1 −1 |
| `protocol-v2/error.md` | +4 −2 |
| `protocol-v2/initialization.md` | +15 −0 |
| `protocol-v2/migration.md` | +8 −3 |
| `protocol-v2/overview.md` | +19 −0 |
| `protocol-v2/prompt-lifecycle.md` | +3 −1 |
| `protocol-v2/schema.md` | +401 −41 |
| `protocol-v2/session-list.md` | +7 −2 |
| `rfds-v2/idempotency-keys.md` | +5 −2 |
| `rfds-v2/overview.md` | +2 −1 |
| `rfds/get-auth-state.md` | +17 −2 |
| `rfds/mcp-over-acp.md` | +7 −6 |
| `rfds/proxy-chains.md` | +7 −3 |
| `rfds/rust-sdk-v1.md` | +1 −1 |
| `rfds/session-fork.md` | +111 −51 |
| `rfds/session-options.md` | +10 −10 |
| `rfds/session-set-title.md` | +31 −16 |
| `rfds/updates.md` | +36 −0 |
| `updates.md` | +16 −0 |

Many small entries are churn: in both schema pages most hunks only unescape
`\{\}` to `{}` and re-wrap `_meta` text, `libraries/kotlin.md` replaces a
`0.1.0-SNAPSHOT` version with a `<version>` placeholder, `rfds/rust-sdk-v1.md`
fixes one anchor, and
`get-started/agents.md`, `get-started/clients.md` and `get-started/registry.md`
mostly re-lay out their listings. The substantive pages are the two new
Session Titles pages, the two Authentication pages, the two schema pages,
`protocol-v2/prompt-lifecycle.md`, `rfds/quotas-and-limits.md`,
`rfds/mcp-over-acp.md` and `rfds/session-fork.md`.

# Verdict

**Update applied.** The snapshot now carries Authentication status and
Client-set session titles as stable in v1 and v2, with `auth/status`,
`auth/status_update` and `session/set_title` in both schema pages. Still not
stable: the v2 `usage_update` patch fields (v2 Preview), Quotas and Limits
(`-32003`), and `-32004` (Overloaded) from the MCP-over-ACP RFD, which exists
only in the RFD. The subagent rules from 2026-12-01 are unchanged: child
sessions remain observe-only and `cancel` is still their only defined
capability.
