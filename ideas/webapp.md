# Standalone web app

## Idea

Add a standalone web version of ACP Client while keeping the VS Code extension. Both versions live in the same repository and share the application logic and browser UI. Each has a small host adapter that supplies the services its environment provides.

The web server runs on the same machine as `nobs` and the repositories it works on. Users start the server and open the app in a browser. VS Code is optional.

The first version targets local, single-user use with one active browser connection. Remote access and simultaneous clients can be added later.

## How it works

```text
Browser UI
    ↕ WebSocket commands and events
Standalone Node server
    ↕ ACP over stdin/stdout
nobs --acp
```

The Node server owns the chats and agent processes. It serves the frontend, receives UI actions, and sends chat snapshots and updates back to the browser.

The existing ACP transport stays in place. WebSocket replaces the connection between the UI and its host, instead of changing how the host communicates with `nobs`.

A browser cannot launch local executables directly, even when it runs on the same machine. The Node server provides that capability and uses the existing process-management code.

## Shared codebase

Organize the application around three parts:

| Part | Responsibility |
| --- | --- |
| Shared application core | ACP connections, chat/session lifecycle, timeline updates, permissions, agent configuration validation, and history logic |
| VS Code host | Webview messaging, VS Code settings and storage, workspace selection, terminals, editor actions, and extension lifecycle |
| Standalone web host | HTTP serving, WebSocket messaging, local configuration and storage, working-directory selection, and agent-process ownership |

The frontend is shared too. A small UI bridge chooses VS Code messaging or WebSocket messaging depending on the launch target.

Much of the core already uses injected dependencies. The main extraction is separating the application controller in `src/webview/panel.ts` from its VS Code webview hosting. `src/extension.ts` remains the VS Code entry point; the web app gets a separate Node entry point.

## What to build

### 1. Shared controller and host interface

Extract chat and UI coordination into a host-independent controller. Define the services it needs, such as messaging, configuration, storage, directory selection, and file opening.

Implement those services separately for VS Code and the web host. Avoid emulating the entire VS Code API.

Use the existing messages and intent validation in `src/webview/panelContract.ts` as the starting point for the shared UI protocol.

### 2. Standalone server

Build a Node entry point that:

- Serves the frontend assets.
- Accepts WebSocket connections and validates UI commands.
- Creates the shared controller and chat registry.
- Launches and manages `nobs` using the existing spawn and ACP transport modules.
- Stores agent recipes, consent, session metadata, and caches locally.
- Shuts down owned processes when the server stops.

Use an explicit project working directory in place of the implicit VS Code workspace. Directory selection refers to paths on the server machine.

### 3. Browser shell and transport

Replace the direct `acquireVsCodeApi()` dependency in `src/webview/main.ts` with the shared UI bridge.

Provide a standalone page layout, theme values, and an agent/session sidebar using the existing session-tree model. Keep the existing renderer and chat interactions where practical.

Translate VS Code notifications and pickers into browser controls.

### 4. Alternatives to editor and terminal services

Provide basic read-only file and diff views for tool output. A full code editor can remain outside the initial scope.

Terminal-based agent sign-in needs an explicit alternative. For the first version, support signing in through an external terminal with clear instructions and a retry action. An embedded web terminal can be a later feature.

Clipboard and external-link actions use browser APIs where possible, with visible failure handling.

### 5. Connection and session lifecycle

Keep live agent state on the server. A browser refresh reconnects to that state and receives a fresh snapshot instead of launching another agent.

Distinguish a disconnected browser from a stopped chat. Handle lost connections without replaying prompts or permission answers automatically.

A server restart is different from a browser refresh. Session recovery after restart depends on the agent's load/resume capabilities. The current history store contains metadata rather than full transcripts; persistent transcript storage would be a separate feature.

## Initial scope and checks

The first useful version should support configuring an agent, choosing a project directory, starting a chat, streaming responses, answering permission requests, cancelling a turn, stopping a chat, and browsing available session history.

Bind to localhost initially. Protect the local command channel with origin checks and a local access token, since it can launch processes and access files. Keep the existing consent and intent-validation rules. Network access from other machines requires a separate authentication and access-control design.

Reuse core tests and add browser/server integration checks for chat streaming, permissions, reconnect snapshots, process cleanup, and both host adapters. Define how a second browser connection is handled before accepting simultaneous clients.

## Result

One repository produces two launch targets: a VS Code extension and a standalone web server. Most feature work remains shared. The initial effort is extracting the host boundary and implementing the web adapter, rather than rewriting the application.
