# Native Rust terminal client

## Goal

Build a standalone ACP client in Rust with a Ratatui terminal interface. The client launches `nobs --acp` directly and communicates over stdin/stdout.

The client has no Node runtime, TypeScript backend, browser, or VS Code dependency. `nobs` remains a separate executable with its own installation, authentication, and tool requirements.

```text
Ratatui interface
    ↕ Application commands and state updates
Rust application core
    ↕ ACP over stdin/stdout
nobs --acp
```

This is a port of the application, rather than a wrapper around the existing implementation.

## Relationship to the existing project

Keep the Rust application in the same repository initially, with its own Cargo workspace and build target. Leave the VS Code extension intact while the port develops.

The two applications share behavior specifications and protocol fixtures instead of executable application code. Existing TypeScript modules and tests provide a reference for session lifecycle, cancellation, permissions, recovery, and timeline updates.

Avoid a line-by-line translation. Preserve the useful state transitions and invariants while using idiomatic Rust types and ownership.

Useful reference areas include:

| Existing area | Porting reference |
| --- | --- |
| `connection.ts` and `requestTracker.ts` | ACP negotiation, request handling, and pending interactions |
| `chatAggregate.ts`, `chatRegistry.ts`, and session/lifecycle modules | Chat ownership, turn state, recovery, and cleanup |
| `timeline/reducer.ts` | Stream aggregation, tool updates, and snapshot reconstruction |
| Configuration, consent, history, and cache modules | Validation and persistence behavior |
| Process-spawning and process-tree modules | Literal arguments and platform-specific teardown |

VS Code hosting, DOM rendering, CSS, and HTML generation do not need Rust equivalents. Timeline data should retain text, tool information, locations, and diff bodies, with terminal formatting handled by the UI.

## Architecture

Separate four responsibilities, even if the first version uses one Rust package:

1. **ACP client:** transport, protocol types, initialization, request matching, notifications, and agent-initiated requests.
2. **Application core:** chats, sessions, turn state, timeline reduction, pending interactions, and application commands.
3. **Local host:** process ownership, working directories, configuration, persistence, authentication, and file access.
4. **Terminal UI:** layout, rendering, input editing, focus, scrolling, and dialogs.

The application core should work without Ratatui or an active terminal. Represent lifecycle states explicitly instead of using missing values to imply whether a chat is connecting, ready, running, or stopped.

Use an asynchronous runtime for process I/O and protocol operations. Tokio is a reasonable candidate; Ratatui and Crossterm are candidates for rendering and terminal events. Evaluate versions, maintenance, and compatibility before adding dependencies.

The backend owns mutable chat and connection state. The UI sends commands and receives state updates through channels. Agent requests and filesystem work must remain outside the rendering path.

## ACP implementation considerations

Evaluate a maintained Rust ACP library before implementing the protocol directly. Confirm feature coverage against the installed `nobs` version, particularly authentication, session discovery/load/resume, options, permissions, elicitation, and cancellation.

The documentation snapshots in `reference/acp/`, indexed by `reference/README.md`, are useful starting references. Verify the protocol/schema version and library behavior rather than assuming the snapshots and current TypeScript SDK are identical.

Key behavior to preserve:

- Explicit initialization and negotiated capability handling.
- Correct framing across partial reads and multiple messages in one read.
- Concurrent responses, streaming notifications, and agent-initiated requests.
- Matching request IDs to their connection and session context.
- Settling pending interactions when a connection is retired.
- Distinguishing turn cancellation, session-load cancellation, chat closure, and process shutdown.
- Offering session operations only when the agent supports them.

Advertise only client capabilities that have working implementations. File-system and terminal requests need deliberate host support if those capabilities are offered.

## Terminal interface considerations

### Layout and navigation

Start with an agent/session list, a conversation pane, a prompt editor, and a compact status/help area. Keep focus visible and keyboard navigation consistent.

Multiple chats can use a tab strip or switcher. Define shortcuts for switching chats, moving focus, cancelling a turn, inspecting a tool call, and quitting. Escape should dismiss the current popup or editor interaction before triggering a broader action.

### Input and streaming

Support multiline editing, bracketed paste, Unicode, and terminal resizing. Avoid interpreting pasted newlines as an immediate submission.

Streaming updates change wrapped line counts. Keep scroll position stable when the user reads older content, and follow new output only while pinned to the bottom. Cache layout where useful instead of reprocessing the entire transcript for every token.

Render agent content as text and styled spans instead of emitting its raw terminal control sequences. Markdown styling is a presentation feature; plain text is sufficient for the first vertical slice.

### Permissions and elicitation

Permission prompts need clear focus and explicit choices. A keystroke intended for the composer should not accidentally approve a request. Preserve the association between each answer and its pending interaction.

Implement form elicitation separately from the basic permission picker. Show cancelled or completed interactions accurately when the backend settles them.

### Files and diffs

Begin with read-only file and diff views, plus an option to open a location in an external editor. A full terminal code editor is outside the initial scope.

## Authentication and process ownership

Interactive terminal sign-in must coordinate access to the user's terminal. Restore normal terminal mode before handing control to an authentication command, then restore the TUI when it finishes. Keep authentication processes separate from the piped ACP process where the agent's flow requires it.

Capture ACP stdout and agent stderr separately. Agent output must not write directly over the Ratatui display.

Own child processes explicitly and clean up their process trees. POSIX and Windows have different teardown mechanisms; closing stdin or killing only the immediate child may leave descendants alive.

Restore terminal state on normal exit, handled errors, and supported interruption paths. Use cleanup guards and a panic hook as appropriate; abrupt termination cannot always run cleanup.

## Configuration and persistence

Use local configuration for agent commands, literal argument arrays, environment overrides, and a default working directory. Preserve launch consent when a configured command can execute local code.

Choose platform-appropriate configuration and state directories. Keep credentials in the agent's existing authentication mechanism unless the client has a specific reason to manage them.

The existing history store contains session metadata rather than full transcripts. Loading or resuming a session after restart depends on agent capabilities. Durable client-side transcripts would be a separate feature with its own storage design.

Importing VS Code settings or existing history is optional migration work, rather than a prerequisite for the first version.

## Build sequence

1. **Vertical slice:** launch `nobs`, initialize ACP, create a session, send a prompt, stream output, and exit cleanly.
2. **Essential control:** permissions, tool updates, cancellation, crash handling, and process cleanup.
3. **Usable TUI:** multiline input, scrolling, resizing, configuration, project selection, and keyboard help.
4. **Session management:** multiple chats, discovery, metadata persistence, load/resume, and recovery.
5. **Rich presentation:** Markdown styling, tool details, diffs, file navigation, and elicitation forms.

Full parity with the extension is a later milestone. Document unsupported features and avoid advertising their capabilities.

## Validation and distribution

Port behavioral test cases for lifecycle transitions, request routing, permissions, cancellation, and timeline reconstruction. Add deterministic protocol fixtures for partial frames, interleaved events, malformed messages, and disconnects.

Use process integration tests to verify startup failure and cleanup, and terminal tests for input, layout, resizing, and authentication handoff. Test supported operating systems explicitly, especially process-tree teardown.

Distribute native binaries for selected OS/architecture targets. The client can have a single executable without a Node dependency, but `nobs` and its prerequisites still need installation. Static linking and cross-compilation depend on target and dependency choices.

## Main tradeoff

The Rust version gives a native terminal application and removes the client-side Node dependency. In exchange, both the UI and application backend must be implemented in Rust. Keeping the extension means maintaining two implementations of shared behavior.

A clean Rust core with a separate Ratatui layer makes that work easier to test and leaves room for additional Rust hosts later.
