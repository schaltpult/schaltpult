> ## Documentation Index
> Fetch the complete documentation index at: https://agentclientprotocol.com/llms.txt
> Use this file to discover all available pages before exploring further.

# Session options are stabilized

> Clients can read config options before a session exists and set initial values on setup in ACP v1 and v2.

**Published:** December 15, 2026

The [Session options RFD](https://agentclientprotocol.com/rfds/session-options.md) has moved to Completed. Clients can call `session/options` to get the config options a session would start with, without creating or resuming it. They send the user's choices in `configOptions` on `session/new`, `session/resume`, and, in v1, `session/load`. The session starts with those values, and the response reports the values it actually has.

The capability is `sessionCapabilities.options` in v1 and `session.options` in v2. The v1 response also carries `modes`. The v2 response can carry an advisory `availableCommands` list. See the [v1 guide](https://agentclientprotocol.com/protocol/v1/session-config-options.md#options-before-a-session-exists) and the [v2 guide](https://agentclientprotocol.com/protocol/v2/session-config-options.md#options-before-a-session-exists).
