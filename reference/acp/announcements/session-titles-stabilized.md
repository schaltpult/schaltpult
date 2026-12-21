> ## Documentation Index
> Fetch the complete documentation index at: https://agentclientprotocol.com/llms.txt
> Use this file to discover all available pages before exploring further.

# Client-set session titles are stabilized

> Clients can set the title of a session in ACP v1 and v2.

**Published:** December 9, 2026

The [Client-Set Session Titles RFD](https://agentclientprotocol.com/rfds/session-set-title.md) has moved to Completed. Clients can rename a session with `session/set_title` without opening it first. The Agent returns the title it stored and stops replacing it with generated titles.

The capability is `sessionCapabilities.title` in v1 and `session.title` in v2. The request and response are the same in both protocol versions. See the [v1 guide](https://agentclientprotocol.com/protocol/v1/session-titles.md) and the [v2 guide](https://agentclientprotocol.com/protocol/v2/session-titles.md).
