> ## Documentation Index
> Fetch the complete documentation index at: https://agentclientprotocol.com/llms.txt
> Use this file to discover all available pages before exploring further.

# Session List

> Discovering existing sessions

The `session/list` method returns the sessions an Agent knows about. Clients use it to show session history and let users switch between sessions. It does not return [child sessions](https://agentclientprotocol.com/protocol/v2/subagents.md), which the Agent announces on their parent session.

Agents can also send a `session_info_update` notification when a session's title or metadata changes, so Clients don't have to poll.

Before listing sessions, Clients **MUST** first complete the [initialization](https://agentclientprotocol.com/protocol/v2/initialization.md) phase. Agents that advertise `capabilities.session` **MUST** support `session/list`.

```mermaid theme={null}
sequenceDiagram
    participant Client
    participant Agent

    Note over Agent,Client: Initialized

    Client->>Agent: session/list
    Agent-->>Client: session/list response (sessions)

    alt User selects a session
        Client->>Agent: session/resume (sessionId, replayFrom)
        Note over Agent,Client: Replay conversation history...
        Agent-->>Client: session/resume response
    end

    Note over Client,Agent: Ready for prompts
```

Agents that also advertise `session.additionalDirectories` **MAY**
include `additionalDirectories` in returned `SessionInfo` objects to report
additional workspace roots for listed sessions.

> [!NOTE]
>
> If the Agent advertises the `session.delete` capability, Clients can remove
> sessions from future `session/list` results with
> [`session/delete`](https://agentclientprotocol.com/protocol/v2/session-delete). If it advertises
> `session.title`, Clients can rename sessions with
> [`session/set_title`](https://agentclientprotocol.com/protocol/v2/session-titles).

## Listing sessions

Clients discover existing sessions by calling the `session/list` method with optional filtering and pagination parameters:

```json theme={null}
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "session/list",
  "params": {
    "cwd": "/home/user/project",
    "cursor": "eyJwYWdlIjogMn0="
  }
}
```

All parameters are optional. A request with an empty `params` object returns the first page of sessions.

**cwd** `string`

The absolute path of the working directory to match. Omit `cwd` or send `null`
to disable this filter. The Agent **MUST** reject a relative path with
`-32602` (Invalid params). Only sessions with the same `cwd` match. The filter
excludes subdirectories and paths listed only in `additionalDirectories`. The
Agent **MAY** normalize paths before comparing them, for example by ignoring a
trailing separator.

**cursor** `string`

Opaque cursor token from a previous response's `nextCursor` field for
cursor-based pagination. See [Pagination](#pagination).

The Agent **MUST** respond with a list of sessions and optional pagination metadata:

```json theme={null}
{
  "jsonrpc": "2.0",
  "id": 2,
  "result": {
    "sessions": [
      {
        "sessionId": "sess_abc123def456",
        "cwd": "/home/user/project",
        "title": "Implement session list API",
        "updatedAt": "2025-10-29T14:22:15Z",
        "_meta": {
          "com.example/messageCount": 12,
          "com.example/hasErrors": false
        }
      },
      {
        "sessionId": "sess_xyz789ghi012",
        "cwd": "/home/user/project",
        "title": "Debug authentication flow",
        "updatedAt": "2025-10-28T16:45:30Z"
      },
      {
        "sessionId": "sess_uvw345rst678",
        "cwd": "/home/user/project",
        "updatedAt": "2025-10-27T15:30:00Z"
      }
    ],
    "nextCursor": "eyJwYWdlIjogM30="
  }
}
```

**sessions** `SessionInfo[]` *required*

Array of session information objects. Agents **SHOULD** return the sessions with the most recent activity first.

**SessionInfo**

**sessionId** `string` *required*

Unique identifier for the session.

**cwd** `string` *required*

Working directory for the session. Always an absolute path.

**additionalDirectories** `string[]`

If the Agent advertises `session.additionalDirectories`, it
**MAY** include this field to report the complete ordered additional-root list
associated with the listed session. Omitted and empty values are equivalent: this `SessionInfo` response reports no additional roots.
Clients **MUST NOT** merge this field with prior values or infer additional
roots from agent-specific state.

**title** `string`

Human-readable title for the session, in plain text. The Agent can generate it from the first prompt.

**updatedAt** `string`

RFC 3339 timestamp of the last activity in the session.

**\_meta** `object`

Agent-specific metadata. See [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md).

**nextCursor** `string`

Opaque cursor token. If present, pass this in the next request's `cursor`
parameter to fetch the next page. Omitted and `null` are equivalent and mean
there are no more results.

When no sessions match the criteria, the Agent **MUST** return an empty `sessions` array.

## Pagination

`session/list` uses cursor-based pagination. The request includes an optional `cursor`, and the response includes `nextCursor` when more results are available. Clients keep the same `cwd` when following `nextCursor`.

* Clients **MUST** treat a missing `nextCursor` as the end of results. Only an omitted or `null` `nextCursor` ends the results. An empty string is a valid cursor
* Clients **MUST NOT** assume a fixed page size
* Clients **MUST** treat cursors as opaque tokens, which means not parsing, modifying, or persisting them
* Agents **MUST** return `-32602` if the cursor is invalid
* Agents **SHOULD** enforce reasonable page sizes internally

## Updating session metadata

Agents **SHOULD** send a `session_info_update` notification via `session/update` on each connection where the session is [active](https://agentclientprotocol.com/protocol/v2/session-setup.md#session-lifecycle) whenever session metadata changes, including changes
requested by a Client. The same response and notification ordering guidance as
[`config_option_update`](https://agentclientprotocol.com/protocol/v2/session-config-options#from-the-agent)
applies here.

```json theme={null}
{
  "jsonrpc": "2.0",
  "method": "session/update",
  "params": {
    "sessionId": "sess_abc123def456",
    "update": {
      "sessionUpdate": "session_info_update",
      "title": "Implement user authentication",
      "_meta": {
        "com.example/tags": ["feature", "auth"],
        "com.example/priority": "high"
      }
    }
  }
}
```

All fields are optional. Only include fields that have changed. Omitted fields are left unchanged. Set a nullable field to `null` to clear it.

**title** `string | null`

Human-readable title for the session, in plain text. Set to `null` to clear.

**updatedAt** `string | null`

RFC 3339 timestamp of last activity. Set to `null` to clear.

**\_meta** `object | null`

Agent-specific metadata patch. Omit to leave unchanged. Set to `null` to
clear. An object patches the stored metadata by top-level key. See [Metadata
Patches](https://agentclientprotocol.com/protocol/v2/extensibility.md#metadata-patches).

The `sessionId`, `cwd`, and `additionalDirectories` fields are **not** included
in the update. `sessionId` is already in the notification's `params`, `cwd` is
immutable after session setup, and ACP does not currently define mid-session
mutation for `additionalDirectories`. Agents typically send this notification
after the first meaningful exchange to auto-generate a title.

The Agent sends these updates on each connection where the session is [active](https://agentclientprotocol.com/protocol/v2/session-setup.md#session-lifecycle). Clients can refresh metadata for
other sessions through `session/list`.

## Interaction with other session methods

`session/list` is read-only. It does not resume or modify any session.

1. Client calls `session/list` to discover available sessions
2. User selects a session from the list
3. Client calls [`session/resume`](https://agentclientprotocol.com/protocol/v2/session-setup#resuming-sessions) with the chosen `sessionId` to resume the conversation, optionally setting `replayFrom` to request history replay
