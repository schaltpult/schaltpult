# Milestone input: Standalone Web App

**Status:** Approved scope for future milestone creation; implementation has not started.
**Prepared:** 2026-11-06
**Review incorporated:** 2026-11-06; implementation/parity review, GSD ownership and audit requirements, capability prerequisites, and approved browser file/upload exceptions.
**Source idea:** [webapp.md](webapp.md)
**Suggested milestone name:** Standalone Web App
**Milestone version and phase numbers:** Assign when opening the milestone; do not reserve them here.

## Goal

Make ACP Client usable as a daily-driver browser application without requiring VS Code. Keep the VSIX as an independently usable launch target. Share application logic and browser UI components between both targets as much as practical.

One local Node server hosts multiple saved projects. Each project represents one directory and can run multiple agent chats. Each browser tab opens one project. Tabs that open the same project share its live chats, while retaining independent navigation and unsent drafts.

This document is input for `/gsd-new-milestone`. It does not replace the active milestone, edit its requirements, or authorize implementation before milestone planning.

## Confirmed product decisions

These decisions were made during the review of the source idea.

| Area | Decision |
| --- | --- |
| Intended outcome | A web daily driver with the current client's capabilities, rather than a reduced chat demo or architecture-only milestone |
| Code sharing | Share as much as practical between VSIX and browser, including application behavior and UI components |
| Server model | One server can host several projects at the same time |
| Project model | A saved single-folder project, with a directory, saved name/settings, and a recent-project entry |
| Tab model | Each browser tab opens one project; multiple tabs opening the same project share live chats |
| Tab-local state | Navigation, scrolling, unsent text/attachment drafts, and unfinished request forms are independent per tab; they survive refresh while the server lives |
| Duplicated tabs | Copy the initial selection, viewport and recoverable unfinished input into a distinct tab context; later edits, sends and attachment cleanup are independent |
| Unread state | Project-shared; displaying a transcript in any visible tab clears that transcript's unread marker across the project, without moving other tabs' scroll positions |
| Failed queued work | Retain failed submitted text and attachments as recoverable chat-owned work, including when the submitting tab disconnects; never insert them automatically into tab drafts |
| Stop and drafts | Stopping a shared chat preserves each tab's unsent text/attachments for explicit copy or reuse; it never submits them or recreates the chat automatically |
| Agent configuration | Server-wide defaults with project overrides; web configuration is independent of VS Code settings |
| Recipe changes | Edits and project-override removal keep existing processes running on their captured launch configuration; future launches/reconnects use the current effective recipe and recheck consent. Explicit agent removal remains a separate confirmed stop action |
| Behavioral settings | Preserve approval-policy and inactivity controls with global defaults/project overrides; keep the temporary per-chat approval override and opt-in traffic control |
| Diagnostics | Provide accessible lifecycle/error/stderr logs, classified opt-in protocol traffic, and a sanitized server/project configuration report |
| Telemetry | Preserve VSIX telemetry behavior; standalone telemetry collection is deferred |
| Layout | Keep Agents/history, Running agents, and Chat; allow a fourth region for viewing files |
| File region | An initially read-only project browser, including a file tree and file viewing |
| File authority | Confine project-tree and stored tool/request file-content reads to the resolved project directory, including symlink targets; refuse outside-project reads visibly |
| Attachments | Browser file-picker uploads and paste; no Attach action in the project browser initially |
| Upload fallback | Permit explicit browser refusal when uploaded bytes cannot be represented under the agent's capabilities; preserve the draft instead of inventing a filesystem link or staging files implicitly |
| Server restart | Restore on demand from history through agent load/resume capabilities; do not automatically launch previous chats |
| Installation | Run from a source checkout through documented npm build/start commands |
| Standalone acceptance target | Linux and Chromium first; preserve the extension's existing platform support |
| Milestone planning | Prefer more, smaller outcome-based phases, with an independently usable workflow and verification in each phase |
| VSIX phase gate | After every phase, including browser-only phases, a fresh VSIX must pass regressions, package, install, and remain usable; failure blocks phase completion |

The following source-idea decisions remain in scope: localhost-only access with origin checks and a local access token, ACP over stdio, server-owned live state, basic read-only file/diff viewing, external-terminal sign-in with instructions and retry, browser clipboard/link actions with visible failures, and cleanup of server-owned agent processes.

### Decisions that supersede the source idea

- Replace the source idea's server-wide single-browser-connection limit with simultaneous project-scoped browser tabs, including multiple tabs sharing one project.
- Replace the source idea's narrow first-use checklist with daily-driver capability parity for the current client, using host-appropriate alternatives.
- Extend basic chat-linked file viewing to a read-only project browser in a fourth UI region.
- Make per-tab drafts explicit instead of treating every presentation detail as project-wide chat state.
- Apply the approved browser file-authority and upload-fallback exceptions below; ordinary VSIX file and attachment behavior stays unchanged.

## Review against the current implementation

The source idea has the right transport boundary. The browser communicates with its Node host; that host continues to use the existing ACP stdio transport and process-management modules. A second ACP transport or a browser-side agent runtime is unnecessary.

The main implementation risks are larger than the source idea suggests:

| Finding | Evidence | Planning consequence |
| --- | --- | --- |
| An application service already exists | `src/application/chatService.ts`, especially `ChatService` and `createChatService` | Extend the existing application boundary instead of introducing a competing service/controller |
| The chat panel mixes application presentation and VS Code hosting | `src/webview/panel.ts`, especially `PanelDeps` and its VS Code import/lifecycle | Extract bounded host-neutral presentation modules and leave VS Code hosting in an adapter |
| Presentation ownership includes singleton attachment, focus and display state | `ChatService.attach()` in `src/application/chatService.ts`; attachment, registry focus and capture/display state in `src/agentOverview/coordinator.ts` | Separate project facts/event ingestion from per-view coordination; multicasting `attach()` or creating an unchanged coordinator per tab is insufficient |
| There are three independent browser surfaces | `src/webview/main.ts`, `src/webview/agentsView.ts`, `src/webview/agentOverview.ts`, and their providers | Share all three renderers and their contracts, rather than porting Chat alone |
| The extension composition root supplies many environment services | `src/extension.ts` and `PanelDeps` | The web adapter must cover configuration, storage, auth, pickers, attention, file/diff actions, clipboard, and lifecycle, not just WebSocket messaging |
| Process ownership is already explicit | `src/spawn.ts`, `src/transport.ts`, `src/chatRegistry.ts`, `src/host/processOwnership.ts` | Reuse existing ownership and retirement logic across both hosts |
| History stores metadata instead of complete transcripts | `src/historyStore.ts` and `ChatService.openSession()` | Browser refresh can recover live state; server restart requires explicit agent-supported load/resume |
| Discovery lifetime currently follows a history branch | HIST-1 in `build-spec.md`; `src/host/historyDiscoveryCoordinator.ts` and `src/discoveryConnection.ts` | Define discovery-operation ownership separately from shared metadata; one tab's collapse/refresh must not interrupt another tab's discovery or sign-in |
| Native file attachments and byte uploads have different fallbacks | `src/attachments/attachmentDraft.ts` and `src/attachments/blockBuilder.ts` | An opaque upload handle is not an agent-readable resource link; apply the approved browser refusal exception explicitly |
| Browser dependency boundaries are already enforced | `webpack.config.js`, especially `WebviewBoundaryGate` | Preserve these checks for shared browser components and add standalone build targets |

These are codebase observations, not a completed implementation verification. The active v2.1 work is still changing some of these files. Recheck the implementation and normative documents when this milestone opens.

## Baseline capability disposition

This inventory defines parity obligations instead of relying on the phrase daily driver. Normative sources are `build-spec.md`, `agentoverview.md`, and `docs/SUBAGENTS-SPEC.md`, including their amendments. Recheck the inventory against the completed remediation baseline before approving milestone requirements. Add any missing baseline obligation or obtain an explicit scope decision; do not infer deferral from an omitted row.

### Binding parity contract

- At milestone opening, pin the completed remediation baseline revision and the applicable normative amendments. That baseline is the parity floor, not an invitation to preserve known defects or continuously reinterpret what current means.
- For each baseline capability, record its user action, required result, state preserved, prohibited side effects, supported/degraded capability cases and verification oracle. Map those obligations to final requirements. The inventory's capability-family rows and a count of mapped WEB IDs alone are insufficient evidence of completeness.
- Preserve baseline observable behavior unless this input explicitly specifies a browser alternative or approved exception. Architecture preferences such as share as much as practical do not permit dropping behavior. Outside the exceptions below, a visible unsupported message cannot replace an accepted feature merely because its browser implementation is unfinished.
- For equivalent behavior, run the same representative ACP/input scenarios through both adapters and compare semantic transcript, lifecycle, interaction and ownership outcomes. Test each approved host-specific difference against its stated outcome separately. Component reuse, enabled controls and passing host-unit tests alone do not establish parity.
- The shared-tab transition contract below is normative. Candidate wording, technical research and phase splitting cannot weaken it. A remaining choice that changes observable behavior must receive an explicit scope decision before its consuming phase is planned; it is not implementation latitude. Capability gating may stage delivery, but every accepted feature must satisfy its final contract at milestone closeout.

### Approved browser parity exceptions

The owner confirmed these exceptions on 2026-11-06. They do not narrow ordinary VSIX behavior or authorize unrelated capability loss.

| Baseline behavior | Approved standalone result | Required verification |
| --- | --- | --- |
| A native picked file can use a filesystem `resource_link` when embedding is unavailable, oversized or unsuitable | Uploaded bytes have no trusted agent-readable filesystem URI. If the shared byte path cannot represent them, refuse the affected send with a visible reason and retain its text/attachments; do not send a reduced prompt, fabricate a link or stage a server-local file implicitly. Supported embedding remains required. | Test native link-only cases against browser byte outcomes, including absent capabilities, binary content and budgets; refused sends consume no draft and emit no prompt. |
| A stored native tool/request location can resolve outside the chat directory | Both project browsing and stored-location filesystem reads stay inside the resolved project directory. Outside-project targets, including escaping symlinks and child-directory locations, receive a visible refusal. Captured diffs use stored old/new content instead of rereading a path. | Test in-project reads, path-prefix siblings, traversal, stored outside-project targets and symlink escapes. Keep VSIX location behavior unchanged. |

File-view containment does not restrict the host's own application/configuration/storage reads or change agents' OS permissions. Those are separate authorities; project isolation is not an OS sandbox.

Candidate references below are delivery proposals, not assigned GSD phases. Their success checks appear in the candidate sections.

| Baseline capability / source | Standalone disposition | Source requirements / candidate checks |
| --- | --- | --- |
| Catalog, shipped `nobs --acp` default, literal argv, recipe validation and consent; AGT-1–3, AGT-6–7, CON-1 | Shared behavior; local configuration and project-scoped consent replace VS Code settings/storage | WEB-01, WEB-06–07; C01.1, C03.1–3 |
| Protocol initialization, error taxonomy, process ownership and shutdown; CON-2–4, CON-8–10, OBS-3 | Shared core; host-specific client identity/capabilities and server lifecycle | WEB-01, WEB-23–24; C01.2–3, C13.3 |
| Parallel root chats, lifecycle/recovery, rename and non-destructive switching; CHAT, BG, AO-01–09 | Shared behavior and components; browser navigation and visibility adapter | WEB-09, WEB-12–17; C06.1–4, C07–08 |
| Find conversation, Next input, explicit command targets and Escape precedence; CROSS-1, CROSS-3, AO-10/16, SUB-06–07 | Browser-search and keyboard controls replace native palette/Quick Pick entry points | WEB-30; C06.2, C11.1 |
| Composer, slash commands, options/model/mode, context/usage, reasoning/tool controls; UI and current visibility amendments | Shared components and capability gates | WEB-09; C09.1 |
| FIFO prompt queues, failure recovery and attachment ownership; current queue contract | Shared queue behavior; failed submissions remain shared recoverable work instead of entering a tab draft automatically | WEB-09, WEB-16, WEB-20, WEB-33; C09.2–4, C12.3 |
| Permission and form/URL elicitation cards, audits and cancellation; PERM-1–9, CON-10 | Shared validation/settlement; browser URL-open outcome and recoverable attention adapter | WEB-09, WEB-13–16, WEB-21–22, WEB-29; C01.2, C07–09 |
| Ask/Allow all and temporary per-chat policy; PERM-2, SUB-07 | Preserve controls, request-receipt policy and child inheritance; elicitation stays explicit | WEB-29; C03.4, C11.2 |
| Inactivity setting, disabled state and observe-only recovery; SVC-5–6 | Preserve default 300 seconds, `0` disable, validation and live application through web settings | WEB-22, WEB-29; C03.4, C09.5 |
| Drafts, partial forms, scroll/pinning, close confirmations and unread; AO-07/09, overview §§10.4/11.3, SUB-04–07 | Tab-local unfinished input/viewport; project-shared unread and lifecycle; preserve drafts on stop | WEB-13–16, WEB-31–32; C06–08, C11–12 |
| Nested/idle subagents, directed messages, restricted child inspection, input, cancellation and recovery; SUB-01–13 | Shared complete support contract; enable only after the browser's required child workflow is usable | WEB-10; C11.1–4, C13.2 |
| History discovery, capability fallbacks, pagination, Forget, copy, load/resume and options cache; HIST-1–8, AO-17 | Shared logic; project directory replaces history-folder selection and local storage replaces workspace state; discovery operations cannot interfere across tabs | WEB-07, WEB-11, WEB-17; C13.1–4 |
| Tool details, location authority and captured read-only diffs; UI-13, SUB-04, §4.5 | Shared validation and inert browser file/diff views; apply the approved refusal of outside-project filesystem reads | WEB-18–19; C10.1–3 |
| File/image/audio attachment validation, inline message images and reduced motion; current attachment/image contracts | Shared ingress, prompt building and rendering; browser uploads use bytes/opaque handles, with the approved refusal instead of native filesystem-link fallback | WEB-01, WEB-08, WEB-20; C12.1–3 |
| Agent and terminal-type authentication, discovery sign-in; CON-6, HIST-2 | Preserve supported methods; external-terminal guidance and explicit retry replace the native terminal where compatible | WEB-21; C05.1–3, C13.2 |
| Clipboard, safe links and attention notifications; PERM-3–4/7–9, §4.5 | Browser APIs and in-app controls with visible failures; native notification permission is optional | WEB-22; C05.3, C06.2/5, C10.2, C13.1 |
| Lifecycle/errors/stderr and crash context; CON-5, OBS-1 | Browser-accessible project/chat/discovery diagnostics; console output alone is insufficient | WEB-26; C01.4, C04.1 |
| Opt-in classified full-frame traffic, including discovery; CON-7, OBS-1 | Preserve default off, explicit sensitive-content warning and direction/classification; web-controlled access | WEB-27; C04.2 |
| Sanitized runtime/configuration report; AGT-5 | Adapt platform/PATH, effective layers, recipe shapes and last agentInfo to server/project terminology; omit argument/env values and credentials | WEB-28; C04.3 |
| Workspace trust and rendering/intent/path safety; §4.5, CROSS-4/6 | Explicit project recipe consent replaces the VS Code trust API precondition; local authorization does not grant launch consent | WEB-23; C01.1–3, C10.3 |
| VS Code built-in telemetry; OBS-2 | VSIX unchanged; no standalone telemetry collection in this milestone | WEB-02; mandatory VSIX gate; standalone collection explicitly deferred |
| Registry browse, agent-invoked fs/terminal, new protocol features, editor workbench and other existing deferrals | Remain deferred; parity does not reactivate backlog or superseded commands | Explicitly deferred section; check at requirements approval |

### Settings disposition

Setting names below identify existing behavior; the standalone configuration API does not need VS Code-prefixed keys. Persist retained settings outside user repositories and show their effective scope.

| Existing setting / control | Standalone scope and behavior |
| --- | --- |
| `acp.agents` | Server-wide recipes with project overrides; preserve the built-in `nobs --acp` default and literal command/args/env validation. A project override replaces the complete same-named recipe, including args/env; fields do not merge across recipe layers. Apply the mutation rules below. |
| `acp.defaultWorkingDirectory` | Adapt to the saved project's directory; show it before launch and filter history to it. Choosing a different directory opens/saves the appropriate project instead of silently changing a live chat's cwd. |
| `acp.autoApprovePermissions` | Default `ask`; project setting overrides the global default. A temporary root-chat override takes precedence and is shared by tabs on that chat; children inherit it. Changes apply to subsequent requests instead of retroactively settling pending cards. |
| Per-chat Ask/Allow all toggle | Chat-owned, non-persistent override; never a per-child or per-tab approval policy. Elicitation always requires an explicit response. |
| `acp.inactivityWarningSeconds` | Default 300; project setting overrides the global default; `0` disables. Preserve current invalid-value fallback/diagnostic behavior and live application to affected chats. |
| `acp.logTraffic` | Default off; server-wide opt-in control with the existing sensitive-content warning. Project/chat/discovery attribution must remain visible; the setting grants no cross-project command authority. |

Removing a project behavioral-setting override restores the global value. Global changes update projects without an override and leave explicit project values unchanged. The temporary chat policy retires with its chat.

Recipe mutations have these observable effects:

- Editing a recipe or removing its project override leaves existing processes and turns unchanged. Override removal exposes the same-named global recipe, if present. Every future process start/reconnect resolves the then-current effective recipe and validates consent before spawning; an unavailable recipe produces an actionable outcome instead of silently launching the captured old recipe. Cwd remains fixed for an existing chat.
- Keep consent keyed by project and the existing name/command/args identity; environment values do not enter that identity. A changed command/args must not reuse an old grant. Showing an updated recipe in another tab does not authorize a new launch.
- Distinguish Remove override from Remove agent. Explicit agent removal states its configuration scope and affected chat set, obtains scoped confirmation, then retires only those chats before removing the entry. Global removal affects projects inheriting that global recipe, not projects with their own override; project removal cannot stop another project's chats. Revalidate scope, entry and affected set before the first destructive effect; a changed set requires renewed confirmation instead of silently stopping newly affected chats. Preserve existing built-in-default refusal rules.
- Concurrent edits/removals based on the same recipe/setting state do not silently overwrite each other. The first accepted mutation commits; a conflicting stale mutation changes nothing and returns the current value/scope for explicit review. Unrelated project overrides and another tab's unfinished edit are not overwritten by a configuration broadcast.

## Architecture constraints

### Shared code is the default

- Both targets MUST use shared implementations of ACP handling, agent process management, chat lifecycle, prompt queueing, permissions/elicitation, subagent behavior, timeline reduction, configuration validation, and history logic.
- Both targets MUST use shared implementations of the existing Agents, Running agents, and Chat UI components, projections, and intent validation wherever their behavior is equivalent.
- Extract reusable rendering/bootstrap modules from the existing browser entry points. Avoid maintaining copied VSIX and standalone renderers.
- Component imports MUST NOT acquire a VS Code API, mount a global `#app`, or register host message listeners. Host bootstraps supply the mount root and bridge; component lifetime owns its listeners. Verify all three regions together so document-level keyboard handling, IDs and styles do not interfere.
- Keep shared application/presentation behavior independent of the VS Code runtime API. Explicit ports supply environment services.
- Keep the host-side application runtime in Node. Host-independent does not mean that process management or the ACP SDK must become browser-safe.
- Keep browser contracts and renderers free of runtime VS Code, Node, process-management, and ACP SDK imports.
- Use the existing TypeScript, build tooling, and plain-DOM UI as the starting point. A frontend framework migration is outside this milestone unless separately approved.
- Do not emulate the entire VS Code API. Define ports around the application's actual needs.

### Host-specific responsibilities

| Shared | VS Code adapter | Standalone adapter |
| --- | --- | --- |
| Chat/application behavior, projections, validators, existing UI components, ACP/process logic | VS Code activation, webview lifecycle and messaging, settings/storage, workspace trust, native editor/diff/terminal integration, VS Code notifications | HTTP/WebSocket serving, saved-project catalog, local settings/storage, browser shell and theme values, uploads, read-only project browser, browser notifications/controls and external sign-in guidance |

VSIX MUST continue to run without the standalone server. Running the extension and standalone app at the same time does not imply cross-host sharing of agents, chats, storage, or configuration.

### State ownership

| Scope | State |
| --- | --- |
| Server-wide | Project catalog, global agent recipes and defaults, local access authorization |
| Project-wide | Effective configuration, consent, session metadata/caches, live chat registry, agent-process ownership, transcripts held in memory, subagent trees, submitted queues and recoverable failed submissions, pending/settled interactions, unread/first-unseen markers, temporary chat approval policy and authoritative stopping state |
| Per browser tab | Selected project/chat/child, unsent text and attachment drafts including drafts retained after stop, unfinished request-form values, history expansion, scroll positions/pinning, presentation state and layout preferences; any server mirror is keyed by that tab's context |
| Per discovery operation | Connection/request ownership, pagination progress and authentication flow; shared/coalesced execution must preserve each participating view's authority and noninterference |
| Per connection | Transport readiness and snapshot synchronization; reconnecting does not create a replacement project or chat runtime |

Project-wide live state is authoritative on the server. Per-tab state must not become a second authority for chat lifecycle or request settlement. Draft ownership and submitted queue ownership are different: a draft belongs to a tab until submission; a submitted queue item belongs to its chat.

### Shared-tab transition contract

These rules fix externally observable outcomes, not storage mechanisms, message formats or component structure. Tab-local state may have a server mirror, but another tab cannot become its writer merely by selecting the same chat.

For browser display acknowledgements, visible means a visible document with the transcript installed and not covered/replaced by an application-owned surface. Do not infer OS-level window occlusion from focus or invent an occlusion detector.

| Event / precondition | Required outcome and forbidden alternative |
| --- | --- |
| Another tab creates, opens, renames or selects a chat | Update shared facts/lists without changing this tab's selection, viewport or unfinished input. Only the initiating tab follows its navigation action, and a late completion cannot override its newer navigation. |
| A tab collapses, refreshes or disconnects from history discovery | Do not cancel another view's active discovery, pagination or sign-in. Results/authentication actions remain bound to their original operation, project and recipe generation; a stale completion cannot replace another operation's cursor or target. Shared metadata updates do not change another tab's expansion or navigation. |
| Duplicate a tab | Initially copy selection, viewport, text, accepted attachment drafts and partial values for still-pending forms into a distinct context. Both copies are independently editable/sendable. Sending/removing/discarding one copy cannot consume the other's attachment ownership. In-progress uploads have an explicit pending/unavailable state instead of appearing falsely ready. Duplication itself submits nothing. |
| Refresh/reconnect the same tab | Retain that context's latest recoverable state. Once its new connection is active, an older connection cannot write later drafts, selections or actions into it. Actions accepted before handover retain their recorded outcomes; other tabs remain connected and independent. |
| Display transcript revision r | Acknowledge only content actually installed in the selected, visible Chat region of a visible document, through revision r. Later undisplayed content remains unread with its first-unseen marker even if it arrives before that acknowledgement. Hidden/covered/reloading/overview-only views acknowledge nothing; root display never acknowledges children. Broadcast the shared read result without navigating or scrolling another tab. |
| Submit a prompt while another tab also submits | Each user submission has one logical identity and acceptance outcome. Server acceptance captures the full submitted text/attachment ownership and fixes its immutable FIFO position. Accepted work follows server acceptance order; later submissions cannot jump older queued work. Identical text submitted by separate user actions remains distinct. Acceptance means server ownership, not proof of agent execution. |
| Lose a submission receipt | While the same server runtime survives, reconnect MUST recover an already-accepted submission's acceptance and delivery state. A lost receipt is not permission to report known accepted work as indefinitely uncertain, accept it again or clear newer draft edits. Rejected/unaccepted work remains recoverable in its originating draft; uncertainty about agent execution is reported separately and never triggers replay. |
| Two tabs answer a pending request | Commit one answer against the original project/root/child/connection/request owner. The other action is stale, and both tabs receive the same settled result. Invalidate saved partial answers in every tab on settlement/cancellation/retirement. A stale answer cannot bind to a reused ID or another selected target. |
| Queued delivery fails, including with no connected submitting tab | Retain full text, attachment ownership and failure reason as shared chat-owned recoverable work. Show failure/uncertain-execution truthfully; do not inject it into any composer or retry automatically. The failed item remains reachable after chat stop while the server lives. |
| Recover failed work into a tab draft | Recovery sends no prompt and is single-winner. Atomically transfer the complete item/attachment ownership into recoverable destination-draft state and consume the failed item. An interruption leaves either the original item or the complete destination draft recoverable, never neither. A claim or lost response alone cannot release the source bytes. A non-empty/newer destination requires an explicit conflict choice; stale recovery cannot overwrite it. |
| Confirm stop, including from another tab | Validate the captured chat/process authority and current consequences; changed destructive consequences require refreshed confirmation. End process/request authority, clear pending queued delivery with its notice, and preserve each tab's drafts plus already-failed work until explicit recovery/discard or server end. Show one scoped decision per initiating flow; other chats remain usable. Never expose another tab's draft contents, invent successful teardown or restart/send automatically. |
| Stop the root currently selected in one or more tabs | Each affected tab independently follows the existing next-surviving-root, else previous-root, else launcher rule, unless it has already made a newer selection. Tabs selecting another root do not move. Retained drafts stay associated with the stopped chat in an accessible recovery surface; selecting a survivor does not transfer or submit them. |
| A selected child becomes historical/unavailable | Preserve the restricted historical/unavailable view with ancestor context under the existing subagent contract; do not silently redirect its actions to the root. Request-owner retirement invalidates partial answers. Explicit root stop follows the preceding stopped-root rule. |
| Server runtime restarts | Restore only approved persistent metadata/configuration. Old request, submission, upload and view authority cannot target the new runtime. Explain unavailable drafts/bytes without restoring live cards, spawning agents or replaying actions. No cross-restart draft/queue/failed-work durability is promised. |

Keep upload bytes while any tab draft, submitted item, failed item or completed recovery still owns them. Disconnect, lost acknowledgement, stopping another owner or queue cleanup cannot release those bytes. Test complete release after explicit discard/runtime end; this requirement does not prescribe reference counting or a storage library.

## Requirements and acceptance checks

The `WEB-xx` IDs are proposed milestone-input identifiers. Milestone creation can regroup them, but MUST preserve the approved scope and trace each accepted requirement to an implementation phase and verification check.

### Shared implementation and both launch targets

- **WEB-01: Shared runtime and host boundary.** Extract host-neutral application presentation and explicit host ports from the existing implementation. Both VSIX and standalone MUST use the same application behavior, projections, validators, and relevant browser UI components. Build-graph/import checks MUST reject forbidden host imports and require both targets to consume the declared shared entry points. Cross-host behavioral contracts MUST check semantic equivalence; text-similarity or clone-detection heuristics are not a parity oracle.
- **WEB-02: Preserve the extension.** Existing extension settings, multi-chat behavior, native editor/diff/terminal integrations, and supported platform paths MUST continue to work. Behavior-preserving extraction MUST be checked against the extension's tests before web-specific behavior is layered on it. The extension MUST remain buildable, packageable, and usable throughout the work. Every phase, including a browser-only phase, MUST pass the mandatory VSIX delivery gate below before it can be marked complete.
- **WEB-03: Standalone launch.** A source checkout MUST build and start a local Node server with documented npm commands. The server MUST serve its own browser assets and provide a usable local URL and documented authorization-bootstrap flow. A user MUST be able to authorize the first tab, open additional tabs, and refresh without undocumented token repair. No running VS Code instance is required.

### Projects, configuration, and storage

- **WEB-04: Saved single-folder projects.** Users MUST be able to choose a server-local directory, save/open its project, and reopen it from recent projects. Each project MUST have a stable identity across refresh and server restart. Multiple projects MUST be usable concurrently through one server.
- **WEB-05: Project isolation.** Each project MUST own its live chats, selection contexts, processes, consent, and project-local metadata. A command or snapshot for one project MUST NOT act on another project's chats, including when session IDs or other agent-supplied IDs coincide.
- **WEB-06: Global defaults with project overrides.** Users MUST be able to manage global agent recipes and project-specific overrides through the web app. Shared validation MUST apply to complete effective recipes under the settings/mutation contract above. Changes MUST persist and update connected tabs without overwriting unfinished edits. Recipe edits/override removal MUST leave existing processes running; future process starts use current configuration and consent. Explicit agent removal and conflicting stale writes MUST follow their stated scope/confirmation and no-silent-overwrite rules.
- **WEB-07: Persistent consent and metadata.** Reuse the current consent identity and history/cache logic with local storage adapters. Consent MUST remain project-scoped and recipe-sensitive. Saved projects, configuration, consent, session metadata, and appropriate existing caches MUST survive server restart. Full transcripts are outside persistent storage scope.

### Shared daily-driver UI

- **WEB-08: Browser shell.** The shell MUST retain Agents/history, Running agents, and Chat as distinct functional regions and support a fourth file region. It MUST provide usable resizing/navigation, theme values, focus behavior, and existing accessibility/reduced-motion behavior in Chromium. The detailed arrangement belongs in UI planning; this input does not prescribe pixel geometry.
- **WEB-09: Root-chat parity.** The browser MUST support configuring/selecting an agent, creating multiple chats, starting and streaming turns, non-destructive switching, cancellation, explicit stop, renaming, prompt queues, slash commands, model/mode/options controls, usage/context display, reasoning/tool visibility controls, and existing recovery/error presentation. Switching chats MUST NOT pause a turn, start another agent, or issue a conversation-switch ACP call.
- **WEB-10: Subagent parity.** The shared Running agents overview and Chat components MUST retain nested/idle subagent presentation, child transcript streaming, attention/unread information, child inspection, child-owned permission/elicitation cards, and capability-gated cancellation. Existing child-view restrictions and parent-mediated recovery rules MUST remain intact.
- **WEB-11: Agent and history surfaces.** The browser MUST retain agent add/edit/remove/consent flows and available session discovery/history actions, including refresh, pagination where supported, and capability-gated load/resume. Host-specific pickers and confirmations MUST have browser controls instead of inert actions or global blocking dialogs. Discovery-operation ownership MUST satisfy the shared-tab noninterference contract; shared cached metadata does not make one tab the owner of another tab's cursor, connection or sign-in.

### Shared projects, independent tabs, and reconnect

- **WEB-12: Simultaneous project views.** Tabs opening the same project MUST see the same live chats, transcripts, subagent state, submitted queues, pending interactions, and lifecycle changes. Opening another tab MUST NOT transfer exclusive control, stop a chat, replace a project's runtime, or suppress another tab's updates.
- **WEB-13: Independent tab presentation.** Tabs MUST be able to select different chats or children, scroll independently, and maintain independent unsent text, attachment drafts and unfinished request forms. Switching, refresh and reconnect MUST restore valid state while the server lives; stopped-chat drafts remain recoverable under WEB-32. Duplication MUST copy the initial recoverable state into a distinct context under the transition contract, without coupling later edits, sends, cleanup or navigation. Settled/cancelled or retired requests MUST invalidate saved partial answers across tabs. Other-tab mutations and stopped/historical selection MUST follow the stated per-tab navigation rules.
- **WEB-14: Complete reconnect snapshots.** Refresh or temporary connection loss MUST reconnect to existing project state without spawning duplicate agents. Reconnect snapshots MUST include current timelines, root/child facts, pending/settled interactions, queue/failed-submission state, lifecycle/options/usage data, and the tab's applicable draft/presentation state. Snapshot-to-live synchronization MUST avoid missing or duplicating updates, including updates emitted while snapshot construction flushes pending reducer work. Restoring an older snapshot MUST NOT overwrite newer tab input or selection.
- **WEB-15: Race-safe shared actions.** Permission/elicitation answers and destructive chat actions MUST be validated against current project/chat/request and connection/work ownership. If two tabs answer the same pending request, only one answer may reach the agent; the other tab MUST receive current settled state or an explicit stale-action result. Repeated stop/cancel, stale child actions, recovery claims and recipe edits MUST preserve ownership and lifecycle invariants. A delayed root cancellation for turn T1 MUST NOT cancel queued successor T2; retired-generation actions MUST NOT affect a replacement process. Preserve child cancellation's existing observed-work and pending-cancel rules instead of inventing agent assignment IDs.
- **WEB-16: Disconnect is not stop.** Disconnecting or closing the last tab MUST leave live chats and recoverable pending requests on the server. Submitted queues/failed work remain chat-owned. Acceptance MUST capture submission ownership and FIFO order under the transition contract. Within the same server runtime, reconnect MUST recover a particular accepted submission's acceptance/delivery state after a lost receipt, without text/count inference or accepting it again. Distinguish unaccepted/rejected work and uncertain agent execution instead of calling a known acceptance uncertain. Preserve newer edits and never replay a prompt/answer or submit a draft automatically.
- **WEB-17: Restart recovery on demand.** Server restart MUST restore saved project/configuration/history metadata, rather than automatically launching previous agents. Users MUST explicitly reopen history sessions through agent-advertised load/resume support. Unsupported, gone, and authentication-required sessions MUST have clear outcomes. Server restart does not promise offline transcripts or recovery of unsent drafts.

### Browser-specific host services

- **WEB-18: Read-only project browser.** The fourth region MUST allow browsing the selected project's directory tree and opening files read-only. Chat/tool/request location actions MUST open the appropriate permitted file and line there. All filesystem reads for these views MUST stay within the resolved project directory, including symlink targets and stored root/child locations; outside-project targets MUST receive the approved visible refusal instead of bypassing containment. Missing, unreadable, binary, and unsupported files MUST have visible outcomes. Project content, including HTML/SVG and script-bearing filenames/text, MUST remain inert instead of executing under the application's origin or acquiring command-channel authority. The region MUST NOT save/edit files or expose an Attach action in this milestone.
- **WEB-19: Read-only diffs.** Tool-output Review diff actions MUST show the host-captured old/new content in a read-only browser view. Preserve existing truncation/refusal semantics. A repository-wide source-control interface or general Git diff browser is outside scope.
- **WEB-20: Uploads and paste.** Browser file-picker uploads and supported paste flows, including image paste, MUST feed the shared attachment validation and prompt-building pipeline. Preserve current capability gates, type checks, combined prompt budgets, draft chips, and visible failure handling. Browser uploads MUST NOT be treated as trusted arbitrary server filesystem paths or agent-readable resource links. Apply the approved refusal when the byte path cannot represent an attachment; preserve the full draft and emit no reduced prompt. Refresh and multi-tab behavior MUST preserve draft ownership and attachment isolation.
- **WEB-21: Authentication alternatives.** Preserve agent-provided authentication methods where applicable. When sign-in requires a terminal, show actionable instructions for the configured executable, appended authentication argv, cwd and required environment on the server machine, with an explicit retry. Verify the external-terminal alternative against the agent's capability contract before advertising terminal auth; omit unsupported capabilities and show a truthful manual alternative. Do not call `authenticate` for a terminal-type method or treat an instruction acknowledgement as a successful terminal exit. Retry MUST NOT resend a failed prompt automatically. An embedded web terminal is outside scope.
- **WEB-22: Browser actions and attention.** Clipboard and external-link actions MUST use browser-appropriate APIs with visible blocked/failed outcomes. Preserve URL-elicitation consent/open/accept/completion distinctions; a blocked open MUST NOT be reported as accepted. Pending-input attention and observe-only stall/recovery controls MUST remain usable without VS Code notifications. Requests MUST remain reachable when another chat or tab has focus. A disconnected tab with recoverable server-owned requests is not an unreachable UI; distinguish that case from an interaction that cannot be constructed or presented, which MUST receive the existing explicit failure/settlement outcome. Native browser-notification permission MUST NOT be a prerequisite for answering requests.

### Local serving, process ownership, and validation

- **WEB-23: Local access boundary.** Bind to localhost for this milestone. Apply origin checks and local access-token protection to the command channel and sensitive HTTP/file/configuration/diagnostic/upload operations. The documented bootstrap MUST authorize intended local tabs without exposing a reusable secret through public assets or unauthenticated sensitive endpoints. Verify missing/invalid authorization and wrong-origin/host access against the server's supported URL policy. Keep consent, strict intent validation, CSP/safe rendering and authoritative host-side ID/path resolution. Selecting/saving a project or holding an access token MUST NOT grant recipe consent; explicit project-scoped launch consent replaces the VS Code trust API precondition for standalone chat and discovery spawns. Project file operations MUST be scoped and validated; client paths MUST NOT bypass that authority. Project isolation is routing/storage isolation, not an OS sandbox: agents retain the server user's OS permissions. Remote binding and multi-user authorization are outside scope.
- **WEB-24: Process lifecycle.** The server MUST own all chat/discovery agent processes and retire them through existing ownership/termination mechanisms on shutdown. Ctrl-C/server stop MUST clean up processes from every open project. A browser connection ending MUST NOT trigger server-wide or project-wide process cleanup. Deliberately stopping one chat MUST preserve other chats, tabs, and projects.
- **WEB-25: Acceptance evidence.** Verify the standalone flow on Linux and Chromium through real HTTP/WebSocket/browser integration and the representative standalone soak below. Reuse core/adapter suites and add multi-project, multi-tab, refresh, request-race, file, upload, authentication-retry, restart and process-cleanup coverage. Every phase MUST preserve previously delivered browser workflows and pass the mandatory VSIX gate. Establish its installed-editor execution route in C01's prerequisite work before feature implementation. Record actual evidence separately from planned checks; Linux results do not establish native cross-platform browser validation.

### Explicit parity and shared-work obligations

- **WEB-26: Accessible lifecycle diagnostics.** Users MUST be able to inspect lifecycle/errors/stderr for the relevant project, chat or discovery action from the browser. Preserve crash-associated stderr and shared error taxonomy; server console output alone is insufficient. Provide the launch-failure diagnostic surface in the first browser slice and extend it as workflows ship.
- **WEB-27: Opt-in protocol traffic.** Users MUST be able to enable and inspect direction-tagged, classified full-frame traffic for chat and discovery connections, with visible project/connection attribution. Default off and preserve the sensitive-content warning and existing logging contract. Diagnostic actions MUST obey local authorization.
- **WEB-28: Sanitized configuration report.** Users MUST be able to inspect a server/project report covering host platform/executable search path, effective configuration layers and recipe launch shapes, and last reported agentInfo. Reuse the existing allowlisted projection; exclude argument/env values, credentials, raw settings and the full environment.
- **WEB-29: Behavioral settings and approval policy.** Users MUST be able to configure global/project approval defaults and inactivity thresholds, remove overrides and observe live effective values under the settings table above. Retain the temporary root-chat policy override shared across tabs and inherited by children. Apply policy changes only to subsequent permission requests; preserve audit cards and explicit elicitation. Test defaults, disabled/invalid values, precedence and scope isolation.
- **WEB-30: Search and next-input navigation.** Users MUST be able to search open conversations and known children by the existing title/agent/directory context, and navigate to the next pending-input/sign-in owner in stable order. Browser keyboard controls MUST preserve local Escape precedence and explicit targets. Selecting search results or attention targets MUST reveal the correct root/child without ACP calls or process creation.
- **WEB-31: Project-shared unread.** Unread and first-unseen markers MUST follow the transition contract. A visible installed root/child transcript acknowledges only its own content through the revision actually displayed; a delayed acknowledgement MUST NOT clear newer unseen content. Other tabs receive the shared result without navigation, scroll or draft changes. Hidden/covered/overview-only views and root selection MUST NOT acknowledge unseen child content.
- **WEB-32: Scoped stop and preserved drafts.** Every stop entry point MUST use the same server-validated, conversation-scoped confirmation guard for working/waiting/cancelling turns, establishment/authentication, pending input or known unsent drafts. Confirmation MUST describe actual queue/request/process consequences without exposing another tab's draft contents or falsely claiming draft loss. Stop MUST preserve tab-local drafts/attachments and keep explicit recovery reachable without a live card or automatic submission/restart. Stale confirmation and teardown failure MUST have truthful outcomes.
- **WEB-33: Recoverable queued failures.** A failed submitted queue item MUST retain full text, attachments and reason as shared chat-owned recoverable work while the server lives, even with no submitting tab or after chat stop. Recovery/discard MUST be single-winner and MUST NOT overwrite unrelated/newer drafts or retry automatically. Recovery MUST atomically establish the complete recoverable destination draft and transfer ownership before consuming the source; interrupted recovery or a lost receipt MUST leave one complete recoverable owner, never lose the work. Do not recreate live membership to expose it.

## Normative reconciliation ledger

These are required future amendments/checks, not changes to the active milestone's specifications. At milestone opening, record each item's disposition, dated amendment location and acceptance owner against the then-current baseline. Resolve an item before planning its first affected phase; an unresolved normative conflict blocks that phase. Apply browser-specific alternatives without changing ordinary VSIX behavior. Completed remediation amendments can satisfy entries after verification; do not repeat or undo them.

| Key / existing source | Browser disposition or prerequisite | First affected candidate / evidence |
| --- | --- | --- |
| AM-01; build-spec §2.2, AGT-1/3, HIST-3/7, §4.2 | Explicit shared composition/storage replace VS Code host assumptions. Record complete-recipe override, keep-running edit, scoped confirmed removal and stale-write rejection behavior without changing VSIX configuration semantics. Preserve strict TypeScript/browser boundaries and reconcile server dependencies with the allowlist. | C01 before extraction; boundary/build contracts. Apply the stated settings rules before C03 and history amendments before C13. |
| AM-02; build-spec §4.5, AGT-7 | Explicit project-scoped recipe consent is the standalone spawn gate; token authorization and project selection are not consent. Preserve OS-privilege warnings and grant identity for both chats and discovery. | C01; unauthorized/unconsented spawn and consent-change fixtures. |
| AM-03; CON-2, §2.4, SUB-01 | Supply truthful host identity/version and per-host implemented capability selection. Browser staging must not remove VSIX support. Omit subagents and unavailable elicitation/auth modes until their complete browser contracts pass. | C01; serialized initialize frames for both hosts. Extend before C05/C11 enablement. |
| AM-04; CON-6, HIST-2, terminal-auth row in §2.4 | Verify whether external-terminal guidance satisfies each supported method's negotiation/launch contract. Preserve terminal-vs-agent method separation, environment/argv semantics and explicit retry. Omit terminal capability if unsupported; instruction acknowledgement is not exit success. | C05; serialized negotiation/terminal/discovery auth fixtures. Record actual-agent interoperability separately when available; unavailable demonstrations remain unverified. |
| AM-05; PERM-3–4/7–9, SUB-07 | In-app attention replaces native notifications. Disconnected/recreatable tab contexts retain requests; only genuinely unconstructable/unpresentable interactions use the existing failure/settlement path. Browser URL-open failure is distinct from accepted external completion. | C01; root request, last-tab and blocked-link fixtures. Extend for child/discovery workflows. |
| AM-06; build-spec §2.2-3, UI-11, BG-1, overview §§8/11, SUB-04/07 | Split tab-local selection/drafts/partial forms/viewport from project-shared unread and live request state. A visible installed transcript acknowledges only its own unread marker, without moving other tabs. | C01 architecture, C07–08 delivery; independent-view and visibility/snapshot evidence. Extend before C11/C12. |
| AM-07; overview §10.4, TAB-5, existing queue failure contract | Preserve scoped stop guards while replacing browser draft-loss consequences with recoverable drafts. Failed submitted work remains shared instead of being restored automatically into the sole presentation's draft. | C01 stop seam; C06 confirmation, C09 recovery, C12 byte-ownership evidence. |
| AM-08; CON-10, CROSS-1, current root cancellation and queue contracts | Validate action ownership beyond chat membership. A stale T1 cancel cannot affect successor T2; uncertain submissions reconcile individually without replay or draft overwrite. Preserve existing child observed-work restrictions. | C01 command envelope; C07–09 race evidence, extended before C11. |
| AM-09; UI-13, build-spec §4.5, SUB-04 | Browser tree navigation and stored tool/request reads are confined to the resolved project directory. Record the approved outside-project/symlink-escape refusal exception without narrowing VSIX behavior. File/diff content stays inert; preserve receipt-time context, captured texts and refusal/truncation semantics. | C10; canonical containment, stored outside-project targets, symlink escapes, inert content and captured-diff evidence. |
| AM-10; AGT-5, CON-5/7, OBS-1–3 | Provide web diagnostics with the existing privacy/error contracts. Telemetry stays VS Code-specific; standalone collection is deferred. | C01 lifecycle/error surface and telemetry disposition; C04 complete diagnostic workflow. |
| AM-11; UI-1 queue sentence, PERM-2 audit wording, current Annex-2 amendments | Use the completed remediation/queue contract instead of stale no-queue or no-audit wording. Preserve existing deferrals and superseded command decisions. | Baseline check before C01; dated source pointers in the parity inventory. |
| AM-12; CROSS-5, build-spec §4.4, SUB-13/AC-17, release guide | Preserve resource/latency budgets and installed-extension evidence rules; add the standalone transport workload rather than substituting synthetic core evidence for browser/server results. | C01 execution-route readiness; affected phase workloads and final standalone soak. |
| AM-13; HIST-1–2/4/7 | Adapt branch-owned discovery lifetime to independent tabs. Preserve shared metadata, consent, capability gates and discovery-scoped authentication without allowing one view to cancel another operation. | C13; two-view collapse/refresh/pagination/authentication races and owned-process release. |
| AM-14; baseline attachment contracts and browser byte path | Record the approved explicit-refusal exception for native filesystem-link-only cases. Opaque upload handles are not resource links; supported byte embedding and all validation/ownership rules remain required. | C12; capability/type/budget refusal matrix, preserved drafts and no reduced prompt. |

## Phase-shaping guidance

**Planning preference:** Favor more, smaller phases over a few broad completion phases. Each phase should deliver one coherent user workflow across the required layers. The phase count MUST follow the work rather than a fixed target or the default granularity range.

- Each proposed roadmap phase MUST have an outcome-oriented goal, explicit requirement ownership and dependencies, and 2–5 observable success criteria. Plan counts can remain TBD until phase planning.
- Prefer a complete, narrow workflow to a horizontal layer such as all host interfaces, all server endpoints, or all UI components. Do not create omnibus phases named around finishing parity, browser integration, or polish.
- Put bounded shared-code extraction into prerequisite plans within the phase that first uses it. Keep behavior-preserving refactor plans separate from semantic-change plans. A separate prerequisite phase needs its own independently useful and verifiable outcome.
- Design project ownership and independent presentation contexts before the first browser slice. Do not introduce a temporary single-attachment architecture that later requires wholesale replacement.
- Enable only capabilities whose required workflow is usable end-to-end. Preserve existing capability gates and normative support contracts while later workflows are still being delivered.
- Every phase MUST include its relevant integration checks and usable build/start or feature documentation. Extend multi-project, multi-tab, reconnect, and process-cleanup checks whenever a phase adds state or actions to those workflows.
- Every phase MUST pass the mandatory VSIX delivery gate, including browser-only phases. A working browser feature cannot compensate for a broken extension. After the first browser slice, later phases MUST preserve the previously supported web workflows and run their affected regression checks.
- Treat the final cross-phase integration audit and milestone handoff as closeout gates. They supplement phase verification instead of becoming a phase where testing or integration first happens.

Several source requirements bundle workflows, including WEB-04, WEB-06–09, WEB-11, WEB-13–15, WEB-20, WEB-22–23, WEB-25 and WEB-29. Use the provisional decomposition below to produce atomic, user-observable milestone requirements. Preserve every source obligation and assign each accepted atomic requirement to exactly one owning phase. Keep sharing, extension compatibility, local authorization, lifecycle and evidence rules as continuing gates after initial delivery; do not duplicate their implementation in every phase or mark a bundle complete after one part ships. Gate checklists supplement the 2–5 user-outcome criteria instead of consuming their slots.

The installed GSD milestone workflow and requirements/roadmap templates require atomic testable requirements, exactly one owning phase, full coverage, observable phase outcomes and approval of the transformed requirements/roadmap. The fresh installed-VSIX gate and baseline parity contract are additional project requirements, not claims about GSD defaults. Keep both sets of obligations through conversion.

## Suggested phase candidates

The following thirteen candidates illustrate delivery boundaries, including a usable diagnostics workflow. `C01`–`C13` are local references, not assigned GSD phase numbers or a required phase count. Recheck order and sizing after research. Split further when a candidate contains independently deliverable workflows; combine candidates only when the split cannot yield a usable capability. A short success-criteria list does not establish that a candidate is small.

The scope inputs below provide traceability to the proposed WEB requirements, rather than final ownership assignments. A source ID can inform several candidates until its bundled obligations are split and mapped once in the actual milestone roadmap.

### C01. Run a local browser chat

**Goal:** A user can run one agent chat in a chosen server-local directory through shared Chat behavior and UI, without VS Code.
**Depends on:** Current remediation baseline.
**Scope inputs:** WEB-01–03, WEB-07, WEB-09, WEB-15–16, WEB-22–26, WEB-32.
**Success criteria:**
1. Documented checkout commands and authorization bootstrap open a usable local page. The shipped recipe or an available, already-authenticated agent launches only after project-scoped recipe consent and streams a response in the selected directory.
2. The user can answer supported root permission/form/URL requests, cancel the captured turn/process rather than successor work, and explicitly stop through shared components and a scoped guard that keeps unsent text reachable for explicit reuse. URL opening/acceptance uses a browser gesture-compatible adapter with truthful blocked-open outcomes. Initialize frames advertise only supported host capabilities; malformed/unconstructable interactions settle explicitly.
3. Closing the page leaves the agent and recoverable requests alive; stopping the server retires owned processes. Missing/invalid authorization and wrong-origin/host sensitive requests are refused.
4. The browser exposes relevant launch/lifecycle/error/stderr diagnostics, including crash context, instead of requiring access to the server console.

Resolve the C01 ledger entries before planning, and complete its installed-VSIX readiness prerequisite before feature implementation. Design project/view ownership and action/snapshot correlation for the full model, then implement only the extraction/bootstrap this workflow consumes. Reuse those modules in the working VSIX. Keep unavailable browser controls/capabilities explicitly gated; an early single-chat slice is not permission to introduce a single-attachment runtime that must later be replaced.

At roadmap sizing, assess a usable authenticated streaming-chat slice followed by a supported-root-interaction slice. If split, omit unavailable request capabilities until the latter ships and update ownership accordingly. Basic consent, action targeting, stop/retained drafts, local authorization and process cleanup stay with their first consuming workflow; do not replace this assessment with a horizontal host-port phase.

### C02. Save and open isolated projects

**Goal:** A user can work in several saved single-folder projects through one server.
**Depends on:** C01.
**Scope inputs:** WEB-04, WEB-05, WEB-07.
**Success criteria:**
1. The user can choose a server-local directory, save its project name/settings, and reopen it from recent projects after server restart.
2. Separate tabs can run chats in projects A and B without crossing their current default configuration, consent, process ownership or chat state. This does not claim the override-editing workflow delivered by C03.
3. Wrong-project commands and coinciding agent-supplied session IDs cannot expose or modify the other project's chats.

### C03. Manage agent recipes and behavioral settings

**Goal:** A user can configure agents, approval defaults and inactivity behavior with visible global/project precedence.
**Depends on:** C02.
**Scope inputs:** WEB-06, WEB-07, WEB-11, WEB-15, WEB-29.
**Success criteria:**
1. The user can add, edit, and remove global recipes and project overrides with shared validation and visible effective configuration.
2. Recipes, overrides, and project-scoped consent survive restart; changing a launch identity requires the appropriate new consent.
3. A project override replaces a complete recipe. Editing it or removing the override keeps existing chats running on captured configuration; future launches/reconnects use the current recipe and consent. Explicit agent removal confirms/stops only its scoped affected chats. Conflicting stale writes change nothing; removing a behavioral override restores the global value.
4. Global/project approval defaults and inactivity thresholds persist and apply live with the defined defaults, invalid-value fallback and `0` disable. A temporary root-chat policy remains chat-owned; policy changes do not answer earlier requests or auto-submit elicitation.

### C04. Diagnose agent setup and protocol failures

**Goal:** A user can diagnose launch, connection and protocol failures from the web app without exposing configuration secrets in diagnostic summaries.
**Depends on:** C03.
**Scope inputs:** WEB-26–28, WEB-23.
**Success criteria:**
1. Relevant lifecycle/errors/stderr and crash context are accessible with clear project/chat/discovery attribution, including failed executable resolution or handshake.
2. The user can enable full-frame traffic through an explicit sensitive-content warning, inspect its direction/classification for chat and discovery connections, and disable it again; the default is off.
3. A sanitized server/project configuration report explains platform/PATH, effective layers, launch shapes and last agentInfo without argument/env values, credentials, raw settings or a full environment dump. Unauthorized diagnostics access is refused.

Discovery fixtures can establish diagnostic coverage here before C13 delivers the history browser. Do not activate discovery outside its consent gate to obtain diagnostics.

### C05. Sign agents in without a VS Code terminal

**Goal:** A user can complete supported agent sign-in and retry chat establishment from the browser.
**Depends on:** C03.
**Scope inputs:** WEB-21, WEB-22.
**Success criteria:**
1. Supported agent-provided sign-in choices appear in the shared authentication UI; external-terminal guidance uses the correct executable/argv/cwd and required environment overlays instead of dumping the full server environment. Capability advertisement matches the verified browser alternative.
2. After signing in, the user can explicitly retry and establish the chat without automatically resending a failed prompt.
3. Blocked external links or clipboard actions used by the sign-in flow have visible outcomes; failed sign-in leaves an actionable retry state.

### C06. Run and navigate parallel root chats

**Goal:** A user can manage several ongoing root conversations through the shared Agents, Running agents, and Chat regions.
**Depends on:** C03.
**Scope inputs:** WEB-01, WEB-08–09, WEB-22, WEB-24, WEB-30, WEB-32.
**Success criteria:**
1. The user can start multiple chats, see their state in Running agents, select/rename a chat, and target only the intended conversation for actions.
2. Find conversation searches existing title/agent/directory context with current attention ranking; Next input cycles pending root-input/sign-in owners in stable order. Keyboard navigation and local Escape handling work without ACP calls.
3. Stop entry points use one scoped guard with truthful process/request/queue consequences and no global blocking dialog. Affected views independently select the next surviving root, previous root or launcher without overriding newer navigation. Retained drafts remain bound to the stopped chat for explicit reuse; no live card or automatic send is invented.
4. Switching preserves streaming and scroll state, starts no replacement process, and issues no conversation-switch ACP call.
5. The three regions support resizing, keyboard/focus navigation, theme values and existing accessibility in Chromium; pending root input remains reachable while another chat is selected.

### C07. Share a live project across independent tabs

**Goal:** Several tabs can use the same project-owned chats without sharing navigation, drafts or partial request answers.
**Depends on:** C03, C06.
**Scope inputs:** WEB-12–13, WEB-15, WEB-29, WEB-31–32.
**Success criteria:**
1. Two tabs on one project see the same live conversations and submitted messages without duplicate agents, displaced connections, or suppressed updates.
2. Each tab selects/scrolls and edits text/partial root forms independently. Duplication copies initial recoverable state into a distinct context, then edits/navigation/sends diverge. Other-tab create/open/rename actions cannot steal selection; settlement/cancellation invalidates unfinished answers everywhere.
3. Concurrent root answers reach the agent at most once. Stale stop/cancel actions preserve captured work ownership. The configuration-conflict and shared-policy behavior already delivered in C03 converges across views; stopping from one tab preserves another tab's drafts and leaves unrelated chats/projects usable.
4. Installing a selected root transcript in a visible document acknowledges project-shared unread only through its displayed revision, without scrolling/navigating other tabs. Delivering that acknowledgement after a newer unseen update does not clear the newer marker. Hidden/overview-only tabs acknowledge nothing; input remains distinct from read state.

### C08. Reconnect without losing tab work

**Goal:** A user can refresh or disconnect a project tab and return to its existing chats and unsent work.
**Depends on:** C07.
**Scope inputs:** WEB-13, WEB-14, WEB-16.
**Success criteria:**
1. Refresh restores selection, scroll/pinning, unsent text and unfinished root-form input while the same server/request remains valid; the other tab's presentation stays independent. Recovery never replaces newer local input with an older snapshot.
2. Refresh during streaming, snapshot-construction flushes or pending input installs a complete snapshot and live tail without duplicate processes, gaps or replayed prompts/answers.
3. Disconnecting every tab leaves chats and pending interactions available for return; a recoverable disconnected UI does not trigger unreachable-request cancellation.
4. A lost receipt for an accepted submission recovers its acceptance/delivery state in the same runtime without text matching, indefinite uncertainty or resubmission, including identical-text submissions. Newer draft edits survive; an old same-tab connection is inert after handover. Restart rejects stale runtime/action/upload references instead of targeting replacement work.

### C09. Compose and control ongoing turns

**Goal:** A user can use the existing root composer and turn controls in the browser, including while a turn is running.
**Depends on:** C06, C08.
**Scope inputs:** WEB-09, WEB-12, WEB-14–16, WEB-22, WEB-29, WEB-33.
**Success criteria:**
1. Slash commands and supported model/mode/options controls work through the shared UI, with correct capability fallbacks, usage/context display, and reasoning/tool visibility controls.
2. Busy-turn submissions enter the shared FIFO in server acceptance order, with existing remove/clear controls. Later arrivals cannot overtake older queued work; other tabs see the same order while drafts stay independent. Refresh/lost receipts preserve accepted work without duplicate delivery.
3. A failed queued submission remains shared recoverable work while its submitting tab is absent. Recovery/discard is single-winner and never sends or overwrites newer/unrelated drafts. Interrupting recovery leaves the full source item or full destination draft, including ownership, recoverable; chat stop does not erase failed work.
4. Delaying a T1 cancel until queued successor T2 runs cannot cancel T2; retired-process commands cannot affect a replacement generation.
5. Approval controls, observe-only stall attention and explicit live-root restart/reconnect/load/resume recovery remain actionable with current capability gates. Recovery requires the stated user action instead of prompt replay, automatic process effects or destructive navigation.

### C10. Browse project files and captured diffs read-only

**Goal:** A user can inspect project files and tool-reported changes in the fourth browser region.
**Depends on:** C02, C06, C08.
**Scope inputs:** WEB-08, WEB-18–19, WEB-22–23.
**Success criteria:**
1. The user can browse the selected project's tree and open files read-only, including the appropriate line from a stored chat/tool location. File navigation is tab-local.
2. Review diff displays host-captured old/new text with existing truncation/refusal behavior; raw tool-detail copy and blocked clipboard actions have visible outcomes.
3. Missing/unreadable/binary/unsupported and unauthorized paths have clear outcomes. Canonical containment rejects traversal, path-prefix siblings and symlink escapes for tree and stored root/child tool/request locations, including otherwise valid outside-project targets. HTML/SVG, filenames and file/diff text cannot execute or gain app authority; there are no save/edit or project-tree Attach actions.

### C11. Monitor and interact with subagent work

**Goal:** A user can inspect live subagents, answer their requests, and control supported child work through either host.
**Depends on:** C08, C09, C10.
**Scope inputs:** WEB-10, WEB-12–15, WEB-22, WEB-29–31.
**Success criteria:**
1. Shared overview and search show nested/idle children and ancestor context; child inspection, participant links and Next input reveal the correct restricted transcript without switch RPCs or extra processes.
2. Child permissions/elicitation remain answerable under the receipt-time root policy; racing answers/cancels settle once. Authorized child cancellation, child-view restrictions, stored file/diff actions and parent-mediated recovery preserve the complete support contract.
3. Tabs inspecting different roots/children retain independent viewport and partial forms across refresh. A settlement invalidates saved answers everywhere; a visible child transcript clears only that child's project-shared unread.
4. Serialized initialize frames enable browser subagents only after its required contract passes while VSIX capabilities stay intact. Failed restore/request-only context, historical grants and background child work retain current semantics.

Keep inspection and interaction together unless research proves a smaller slice satisfies the complete existing subagent support contract. C09 supplies live-root recovery; C11 includes its descendant-aware parent reconnect/load/resume execution and accessible recovery entry point, including failed-restore/request-only cases. C13 adds saved-session discovery/history selection instead of supplying a prerequisite after subagent enablement. Do not expose an inspectable child whose required requests cannot be answered.

### C12. Upload and paste attachments into chat

**Goal:** A user can attach browser-selected files and pasted images through the shared composer and validation pipeline.
**Depends on:** C08, C09. Extend child-navigation checks when C11 ships; root uploads do not require subagent enablement.
**Scope inputs:** WEB-13–14, WEB-20, WEB-32–33.
**Success criteria:**
1. File-picker uploads and supported paste flows produce usable attachment drafts and pass through shared capability checks, type validation, prompt budgets, and visible failure handling. Native link-only fallback cases follow the approved browser refusal: retain text/attachments and send nothing instead of fabricating a resource link, staging a file implicitly or dropping unsupported content.
2. Two tabs hold different attachment drafts for one chat; duplicated tabs initially copy accepted drafts with independent ownership. Sending/removing one copy cannot invalidate the other. Refresh, navigation among delivered root/child views and chat stop preserve explicit recovery while the server lives. Uploads are bytes/opaque authorized handles instead of trusted server paths.
3. Ownership transfers through submission, queue failure and explicit recovery/discard without releasing another owner's bytes. Two-tab recovery races, acknowledgement loss and an absent submitting tab neither lose attachments nor duplicate submissions.

### C13. Browse history and reopen sessions on demand

**Goal:** A user can find previous sessions and explicitly reopen them after server restart where the agent supports it.
**Depends on:** C02, C03, C05, C08, C11.
**Scope inputs:** WEB-07, WEB-11–13, WEB-17, WEB-21–22, WEB-24.
**Success criteria:**
1. Project session metadata/caches survive restart, and the shared history surface supports available discovery, refresh, pagination, Forget, and session-ID copy actions with existing capability/consent gates.
2. Explicit load/resume reuses an already-open/in-flight session; unsupported, gone and authentication-required cases have actionable outcomes, discovery-owned sign-in and correct subagent recovery.
3. Stop retires all owned chat/discovery processes; restart restores project/configuration/history metadata without live cards, automatic agents or prompt replay. Still-open tabs reject old runtime/upload/request authority and explain unavailable drafts/attachments without promising offline transcripts or restart draft persistence.
4. Two tabs can browse history independently. Collapsing, refreshing or disconnecting one view cannot interrupt another view's pagination/sign-in, replace its cursor, or route a stale discovery/authentication action to another operation. Release unused discovery processes without stopping another active owner.

## Provisional requirement decomposition and coverage

The keys below identify source obligations for handoff; they are not assigned GSD REQ-IDs or phase numbers. Each row has one proposed delivery owner and an observable acceptance reference (`Cxx.n`). Rows marked **Bundle** still need conversion into independently checkable capabilities; a single candidate can own several final atomic requirements. During milestone creation, retain parent WEB IDs and ledger/parity sources, split remaining bundles and replace candidate ownership with one approved phase per requirement. Keep architectural/security/evidence constraints as named gates linked to final requirements and phase verification; assign any implementation needed to establish a gate one owner.

All rows inherit the VSIX, affected browser regression, shared-boundary, local-authorization and process-ownership gates. The last column identifies additional continuing checks, not extra implementation owners. A gate's first implementation does not discharge its future enforcement. Bundled WEB requirements remain incomplete until all their accepted clauses and applicable gates are verified.

| Source / clause key | Delivery obligation or conversion bundle | Proposed owner / acceptance | Additional continuing checks |
| --- | --- | --- | --- |
| WEB-01.runtime | **Bundle:** Shared application/ACP/process core and explicit host ports | C01 / C01.1–3 | Both-host behavioral contracts on shared changes |
| WEB-01.components | **Bundle:** Shared equivalent Agents/overview/Chat components and projections | C06 / C06.1–5 | Joint mount/dispose, scoped handlers/styles; extend to child/attachment/history consumers |
| WEB-01.boundaries | Build graph rejects forbidden imports and requires declared shared entry points | C01 / C01.1–2 plus boundary gate | Every browser/shared build; behavioral contracts check semantic divergence |
| WEB-02.extension | Independently usable VSIX and installed smoke execution route | C01 / mandatory VSIX gate | Fresh artifact/install and affected native paths every phase |
| WEB-03.launch | Documented build/start/assets/authorization flow without VS Code | C01 / C01.1 | Refresh/additional-tab bootstrap as those workflows ship |
| WEB-04.catalog | Save/select/reopen a single-folder project with stable identity | C02 / C02.1 | Restart and alias/path policy |
| WEB-04.concurrent | Concurrent saved projects on one server | C02 / C02.2 | New state/actions tested across projects |
| WEB-05.isolation | Commands/snapshots/IDs resolve only in their project ownership | C02 / C02.3 | Coincident root/child/request IDs and wrong-project actions |
| WEB-06.recipes | **Bundle:** Manage validated global recipes and project overrides | C03 / C03.1–2 | Effective-configuration broadcasts |
| WEB-06.override | Whole-recipe replacement instead of field merging | C03 / C03.3 | Override removal exposes the current global recipe |
| WEB-06.edit-effects | Recipe edits/override removal keep current processes running | C03 / C03.3 | Future spawn uses current recipe/consent; fixed chat cwd |
| WEB-06.remove | Scoped confirmed removal stops only the current affected chat set | C03 / C03.3 | Reconfirm changed consequences; unaffected overrides keep working |
| WEB-07.consent | Persistent project/recipe-sensitive consent | C03 / C03.2 | Initial spawn gating is WEB-23.launch-consent in C01; extend durability checks to discovery/restart |
| WEB-07.settings | Persist saved effective configuration and scope overrides | C03 / C03.2–4 | Scope/removal/restart behavior |
| WEB-07.metadata | Persist session metadata and current history/options caches | C13 / C13.1/3 | Metadata-only restart and durability |
| WEB-08.shell | Usable three-region shell and current accessibility/theme behavior | C06 / C06.5 | Real-browser geometry/focus/contrast/reduced motion |
| WEB-08.file-region | Usable fourth region with independent navigation | C10 / C10.1 | Tab-local file view and resizing |
| WEB-09.turn | Launch, stream and answer supported root requests | C01 / C01.1–2 | Root behavioral contracts |
| WEB-09.parallel | Multiple root chats with non-destructive switching and rename | C06 / C06.1/4 | Zero switch RPCs and independent streams |
| WEB-09.slash | Existing slash-command completion and selection | C09 / C09.1 | Capability fallbacks and snapshot parity |
| WEB-09.session-controls | **Bundle:** Existing options/model/mode controls | C09 / C09.1 | Capability fallbacks, explicit targets and canonical updates |
| WEB-09.usage | Existing usage/context display | C09 / C09.1 | Root/child scope and unknown-value semantics |
| WEB-09.visibility | **Bundle:** Existing reasoning/tool visibility controls | C09 / C09.1 | Disclosure choice and reduced-motion parity |
| WEB-09.queue | Shared FIFO busy-turn submission and queue controls | C09 / C09.2 | Cross-tab/reconnect and accepted-submission outcomes |
| WEB-09.recovery | Explicit live-root restart/reconnect and advertised load/resume recovery | C09 / C09.5 | No automatic process effects/replay; descendant extension before C11 enablement |
| WEB-10.inspection | Nested/idle child overview, directed content and restricted inspection | C11 / C11.1 | Zero-RPC navigation and root draft preservation |
| WEB-10.interaction | Child-owned requests and capability-gated cancellation | C11 / C11.2 | Two-tab races, stale grants and root policy |
| WEB-10.recovery | Parent-mediated historical/request-only child recovery, including live-root load/resume | C11 / C11.4 | Full failed-restore contract before enablement; saved-history entry in C13 |
| WEB-11.agents | Shared agent add/edit/remove/consent controls | C03 / C03.1–3 | Scoped confirmations and literal argv |
| WEB-11.history | Discovery, pagination and available history actions | C13 / C13.1–2 | Consent/capabilities, no live discovery cards |
| WEB-11.discovery-views | Independent history operations with scoped pagination/authentication | C13 / C13.4 | Collapse/refresh/disconnect, stale results and last-owner cleanup |
| WEB-12.shared | Fan-out of authoritative live project state to independent views | C07 / C07.1 | Queue/child/upload extensions in consuming phases |
| WEB-13.contexts | **Bundle:** Independent navigation/input and copy-then-diverge tab duplication | C07 / C07.2 | No selection stealing; independent sends/cleanup and settlement invalidation |
| WEB-13.refresh | Preserve valid tab-local input and viewport through refresh | C08 / C08.1 | Old snapshots cannot overwrite newer edits |
| WEB-13.children | Independent child partial forms/viewport | C11 / C11.3 | Root/child switching, refresh and cross-tab settlement |
| WEB-13.attachments | Independent refresh-safe attachment drafts | C12 / C12.2 | No cross-tab handle/byte ownership leakage |
| WEB-14.snapshot | Complete root snapshot/live synchronization | C08 / C08.2 | Updates during construction/flush and stale snapshots |
| WEB-14.queue-state | Snapshot/reconcile queue and recoverable failure state | C09 / C09.2–3 | Lost acknowledgements and disconnected submitter |
| WEB-14.child-state | Snapshot/live synchronization for child state and requests | C11 / C11.3–4 | Interleaved live/restore traffic |
| WEB-14.upload-state | Reconcile attachment ownership on reconnect | C12 / C12.2–3 | Server-restart invalidation |
| WEB-15.root-races | Settle root requests once across tabs | C07 / C07.3 | Numeric/string IDs, cancellation and retirement |
| WEB-15.configuration-races | Reject conflicting stale recipe/behavioral-setting mutations | C03 / C03.3 | First accepted write wins; multi-view convergence in C07; unfinished edits stay independent |
| WEB-15.current-work | Refuse stale captured-turn/process-generation actions | C01 / C01.2 | Two-tab extension in C07; retired/replacement owners remain isolated |
| WEB-15.queued-successor | A delayed T1 cancel cannot affect queued successor T2 | C09 / C09.4 | Extend initial work targeting to queue drain/settle races |
| WEB-15.child-races | Refuse stale/repeated child answers and cancels | C11 / C11.2/4 | Existing observed-work/pending-cancel invariants |
| WEB-16.disconnect | Last-tab disconnection leaves live chats/requests recoverable | C08 / C08.3 | No-tab queue/child extensions |
| WEB-16.outcomes | Recover a particular accepted submission's outcome without replay | C08 / C08.4 | Lost receipts, identical text, newer edits and immutable acceptance/FIFO order |
| WEB-17.reopen | Explicit capability-gated recovery after server restart | C13 / C13.2–3 | No automatic processes, prompts or stale authority |
| WEB-18.tree | Read-only project browsing and permitted stored file/line navigation | C10 / C10.1 | Resolved project containment, outside-target refusal and receipt-time context |
| WEB-18.inert | Visible unsupported-file outcomes and non-executing content | C10 / C10.3 | HTML/SVG/script-bearing content and absent edit/Attach |
| WEB-19.diff | Read-only captured old/new diff presentation | C10 / C10.2 | Existing truncation/refusal, no disk writes |
| WEB-20.ingress | Browser picker/paste into shared attachment validation | C12 / C12.1 | Capability/type/frame budgets and visible failures |
| WEB-20.refusal | Unsupported byte sends preserve the draft instead of using a native filesystem-link fallback | C12 / C12.1 | No fabricated URI, implicit staging, reduced prompt or consumed draft |
| WEB-20.ownership | Safe draft/queue/failure/recovery byte ownership transfer | C12 / C12.3 | Disconnect, stop, recovery races and explicit discard |
| WEB-21.agent-auth | Supported agent-method sign-in and explicit retry | C05 / C05.1–2 | No failed-prompt replay; discovery extension |
| WEB-21.terminal-capability | External-terminal capability eligibility proven against the protocol contract | C05 / C05.1 | Omit unsupported capability; no fake exit success |
| WEB-21.terminal-guidance | Actionable external-terminal instructions and explicit retry | C05 / C05.1–2 | Correct argv/env/cwd and no failed-prompt replay |
| WEB-22.url-elicitation | Gesture-compatible URL opening with distinct blocked/open/accept/completion outcomes | C01 / C01.2 | Root refresh/races and child extension before enablement |
| WEB-22.actions | Browser clipboard/link actions for sign-in with visible failed outcomes | C05 / C05.3 | Extend shared primitives to file/history consumers |
| WEB-22.attention | Reachable non-blocking in-app pending-input attention | C06 / C06.2/5 | Child/discovery owner routing and optional OS notifications |
| WEB-22.unreachable | Distinguish disconnected/recoverable UI from unconstructable input | C01 / C01.2–3 | Last-tab, snapshot and child request cases |
| WEB-22.health | Observe-only stall/explicit recovery controls | C09 / C09.5 | Meaningful progress and no automatic effects |
| WEB-23.authorization | Local bootstrap and authorized command/sensitive HTTP access | C01 / C01.1/3 | Wrong/missing origin/host/token, new endpoint families |
| WEB-23.launch-consent | Explicit project/recipe launch-consent gate independent of local authorization | C01 / C01.1 | Discovery and recipe-change extensions |
| WEB-23.intents | Strict intent validation against authoritative target ownership | C01 / C01.2–3 | New command families and stale/unknown-key cases |
| WEB-23.rendering | Safe rendering and CSP for the standalone shell | C01 / C01.1–3 | New regions, uploads and file/diff additions |
| WEB-23.file-authority | Validated project navigation and contained stored tool-target reads | C10 / C10.1/3 | Canonical containment, symlink escape and wrong-project/path cases |
| WEB-24.shutdown | Retire owned processes on server stop instead of browser disconnect | C01 / C01.3 | All-project/discovery/child lifecycle extensions |
| WEB-24.isolated-stop | Stop one chat without affecting other work | C06 / C06.3 | Multi-tab/project and shutdown-resource baseline |
| WEB-25.vsix-route | Executable installed-VSIX evidence procedure | C01 / readiness and mandatory VSIX gate | Final-revision fresh artifact/install and reruns every phase |
| WEB-25.browser-route | Executable real-server/transport/Chromium evidence procedure | C01 / C01.1–4 | Final-revision evidence and affected workflow reruns every phase |
| WEB-25.workload | Real transport acceptance harness with phase-sized workloads | C01 / C01.1–4 and standalone soak gate | Extend to full specified workload as features ship; complete at closeout |
| WEB-26.chat-diagnostics | Accessible launch/chat lifecycle/error/stderr and crash diagnostics | C01 / C01.4 | Preserve taxonomy and crash context |
| WEB-26.discovery-diagnostics | Complete project/chat/discovery attribution and discovery failure access | C04 / C04.1 | Executable-resolution/handshake failures; history UI consumer in C13 |
| WEB-27.traffic | Opt-in classified chat/discovery protocol traffic | C04 / C04.2 | Default off, warning and local authorization |
| WEB-28.report | Sanitized server/project runtime/configuration report | C04 / C04.3 | Allowlisted fields and exclusion of sensitive values |
| WEB-29.settings | **Bundle:** Persistent approval/inactivity defaults and override controls | C03 / C03.4 | Defaults, invalid/disabled values, live scope changes |
| WEB-29.policy | Shared temporary root policy and request-receipt audit behavior | C03 / C03.4 | Multi-tab/child inheritance; elicitation stays explicit |
| WEB-30.roots | Search and Next input with keyboard/local Escape behavior | C06 / C06.2 | Stable ranking/order and no-target state |
| WEB-30.children | Child search/attention reveals correct ancestry/idle group | C11 / C11.1 | No RPC or root/child target confusion |
| WEB-31.roots | Visible root display acknowledges shared unread only through its installed revision | C07 / C07.4 | Late acknowledgements cannot clear newer unseen updates; hidden views acknowledge nothing |
| WEB-31.children | Visible child display acknowledges only that child's installed revision | C11 / C11.3 | Newer unseen content, ancestor rollups and independent tab viewport |
| WEB-32.confirmation | Scoped stop guard with truthful consequences | C01 / C01.2 | Parallel/background entry points in C06, cross-tab consequences in C07; stale confirmation and teardown failure |
| WEB-32.drafts | Reachable tab-draft recovery after stop without live membership | C01 / C01.2 | Parallel/cross-tab context in C06–07; attachment bytes in C12 |
| WEB-33.failures | Retain failed submissions independently of submitting tab | C09 / C09.3 | After stop; retain attachments once delivered |
| WEB-33.recovery | Single-winner recovery/discard with atomic recoverable ownership transfer | C09 / C09.3 | Interruptions leave a complete source or destination; no overwrite/resend; byte checks in C12 |

## Delivery gates

### Installed-editor execution readiness

In C01's prerequisite work, before its feature implementation, record the available VS Code executable/version and display or automation route, an isolated profile/extensions location, a deterministic agent fixture, and the responsible operator/verifier. Select an automated installed-editor runner or a named repeatable manual procedure. Document fresh-artifact installation, launch/consent, streaming, parallel switching, root input, cancel and stop steps, plus revision/hash/result capture. The route MUST test the installed VSIX instead of substituting a fake DOM, a browser renderer harness or a development-host bundle. Do not replace the user's regular installation to run this gate.

Treat this readiness work as a prerequisite plan in C01 instead of a standalone infrastructure phase. An unavailable execution route blocks execution readiness; an unavailable or unperformed installed smoke blocks phase completion. This document specifies the required route but does not claim that one is currently ready or has passed.

### Mandatory VSIX delivery gate after every phase

The future roadmap MUST include this gate in every phase's completion criteria. It applies even when a phase changes only browser code or build configuration.

1. **Regression, build and freshness:** `npm run typecheck && npm run test:unit && npm run package` MUST pass on the final phase revision. The unit suite MUST exit cleanly; packaging MUST build a fresh VSIX instead of reusing an earlier artifact. Run the packaged-byte checks after packaging (`ACP_VERIFY_PACKAGE=1 npm run test:unit` on Linux; use the release guide's native platform form elsewhere), and verify that the gated assertions actually ran. Keep standalone outputs/dependencies outside the VSIX distribution unless explicitly required by its shared runtime.
2. **Installed-extension smoke:** Install and load that fresh VSIX through the recorded execution route. Exercise agent launch/consent, prompt streaming, parallel-chat switching, root request answering, cancellation and stopping without the standalone server. The deterministic agent supplies repeatable coverage without external authentication; it does not establish real-agent interoperability.
3. **Affected native-host behavior:** Run the additional browser, integration, soak, and package-freshness checks relevant to the changed shared/extension paths. If editor/diff actions, settings, terminal authentication, history, subagents, or platform-specific process handling are touched, verify their corresponding extension contracts. Preserve existing platform support; this does not expand the agreed native standalone-browser validation matrix.
4. **Evidence and blocking:** Record checked revision, VSIX identity/hash, VS Code version, execution route, executed checks, actual gated-test execution and installed-smoke result in phase evidence. Separate automated, manual and unperformed rows. Rerun affected gates after review fixes. A failed or unperformed mandatory check MUST block completion; do not substitute an older VSIX or defer an extension regression.

### Other per-phase gates and milestone closeout

WEB-01, WEB-23, WEB-24 and WEB-25 apply throughout delivery. Each phase MUST verify its workflow through Chromium and the real server/transport where applicable, preserve previously delivered browser workflows, and exercise affected shared contracts. Extend cross-project/tab, snapshot, request/command race, upload ownership and cleanup checks whenever new state/actions enter those paths. Keep build/start/feature instructions usable. Inspection of a test's name or a configured CI job is not executed evidence.

After the feature phases, run the complete end-to-end scenario below and the cross-phase integration/soak audit. That closeout confirms that independently verified workflows work together; it is not a separate testing, polish, or handoff feature phase. Assign any discovered implementation gap to a concrete requirement and capability rather than a miscellaneous completion bucket.

### GSD verification record

Carry this input's obligations into the normal GSD artifacts instead of maintaining a disconnected completion checklist. Use the installed workflow/templates at milestone opening; this input does not change GSD's artifact schemas.

| Artifact | Required linkage |
| --- | --- |
| Final `REQUIREMENTS.md` and linked coverage ledger | Each accepted source clause, parity obligation and amendment maps to final atomic requirement IDs or named continuing gates, with one delivery owner and an acceptance oracle. Separate proposed, approved and executed status. |
| Phase `PLAN.md` files | Every assigned final requirement appears in plan `requirements`; tasks name executable checks and applicable phase gates. Refactor and semantic-change plans remain distinct. |
| Plan `SUMMARY.md` files | `requirements-completed` lists only implemented and verified obligations, with code/test/evidence references; partial bundles are not completion claims. |
| Phase `VERIFICATION.md` | Requirement tables independently verify final IDs and cite delivered behavior plus executed evidence. Name the installed-VSIX, browser, boundary, authorization and ownership gate results, including unperformed blockers. |
| Milestone audit | Cross-check requirements/traceability, summary completion claims and phase verification; verify cross-phase wiring and the complete browser/VSIX workflows. Missing verification or an assigned but unverified requirement is a gap instead of a pass. |

Honor the then-active GSD configuration/capability gates. Current settings enable research, plan checking, verification, Nyquist validation, UI generation/safety, code review, API coverage and security enforcement. Frontend phases need their applicable UI contract; validation strategies and threat/API coverage must cover the new command/HTTP boundaries. Keep applicable UI/validation/security/UAT artifacts and distinguish planned, executed and genuinely not-applicable checks. A draft validation strategy is not executed validation; configured CI is not execution evidence. These workflow checks supplement the project's stricter delivery gates.

### Representative standalone soak

Extend the real HTTP/WebSocket/Chromium harness with each consuming workflow; exercise available portions in its phase instead of waiting for closeout. The completed milestone MUST run:

- At least five concurrent root chats distributed over at least two projects, with two tabs on one project and another tab on the other project.
- Ten children per root, a nested branch, and at least 500 timeline items in each repeatedly selected root/child session, following the subagent specification's AC-17 workload. Include interleaved streaming, large supported message images, root/child switching, partial forms, queued work and view recreation.
- Refresh/reconnect while accepted updates arrive, including reducer flushes during snapshot construction. A paused/disconnected consumer MUST NOT block other tabs/projects or lose accepted server timeline state; recovery can install a current snapshot instead of replaying every intermediate paint.
- Ordinary and forced-high-contrast Chromium runs with recorded switch latency. Preserve existing budgets, including the owner-revised image-heavy switch-paint p95 ceiling of 500 ms; record the tested revision, workload, browser/environment and measured result. Any proposed budget change requires a separate explicit decision instead of silently relaxing a test.
- Exactly-once request settlement, zero navigation/switch ACP calls, and no duplicate agents or submission replay. After explicit recovery/discard of retained drafts/failed work, chat/discovery closure and server shutdown, processes/listeners/request resources MUST return to their applicable baseline. Intentional retained recoverable work is not proof of a leak, but its explicit release MUST be verified.

Synthetic agents may supply deterministic child traffic and failure/race cases, but the serving, WebSocket and browser path MUST be real. Report that result separately from existing core soak and real-agent evidence. Native VSIX platform validation retains its existing scope; Linux browser/server results do not establish native Windows evidence.

## Technical research and phase-planning questions

The product rules above are settled. Research the mechanisms below and record their decisions before the affected phase is planned. A technical choice that changes approved behavior requires an explicit scope decision instead of being treated as implementation latitude.

1. **Presentation ownership:** How should the single `ChatService.attach()` seam and panel/coordinator orchestration become a shared project runtime with independent view contexts? Separate project event ingestion/facts from per-view navigation/capture/display, including registry focus and display-store authority. Do not instantiate an unchanged coordinator per tab or treat attachment fan-out alone as the solution. Implement the settled unread, partial-form and preserved-draft rules with explicit display acknowledgements and target ownership.
2. **All three renderer bridges:** How should Chat, Agents, and Running agents be bootstrapped as shared components in one browser document while retaining independent VS Code webview entry points? Audit import-time bootstrap, mount roots, document-level handlers, ID/style scope, disposal, readiness replay and theme assumptions. Verify declared shared imports and joint-region behavior instead of relying on source similarity.
3. **Web serving and local authorization:** Select conventional HTTP/WebSocket infrastructure that fits the current Node toolchain. Audit new dependencies and reconcile the allowlist. Define usable local authorization bootstrap, supported localhost URL/origin/host policy, refresh/additional-tab access and rejection tests. Do not lock a framework/library or require remote access/account infrastructure.
4. **Identity and storage:** Define stable project identity, directory aliases/symlinks, project URL routing, tab identity across refresh/duplication, server-runtime identity and versioned storage. Reject obsolete request/upload/action authority after restart. A local application-data location is the proposed default; do not add files to user repositories implicitly.
5. **Recipe configuration:** Choose storage/write adapters that implement the settled complete-recipe override, keep-running edit, scoped agent-removal and conflicting-stale-write rules. Amend the standalone AGT-3 mapping before C03 without changing native VSIX semantics. Recipe mutation behavior, behavioral-setting precedence/defaults and temporary chat policy are product contracts, not open research choices.
6. **Transport synchronization:** Choose authoritative identifiers/correlation, command-outcome records, revision boundaries, atomic snapshot/live handoff and stale responses. Prove particular-submission reconciliation, preservation of post-submit edits, T1→T2 cancellation safety and updates emitted during snapshot construction. Mechanisms must satisfy the behavioral contract without blind replay or text/count heuristics.
7. **File access and freshness:** Implement the approved resolved-project containment for every project-tree and stored tool/request file-content read, including root/child locations and symlink targets; outside-project viewing is no longer an open policy choice. Define canonical resolution/revalidation, hidden/ignored entry treatment and refresh-on-open. Distinguish stored tool authority from client navigation paths without letting either bypass containment. Choose inert presentation consistent with CSP and safe URL rules. Filesystem watching and rich syntax/editor machinery are not assumed requirements.
8. **Recoverable work and uploads:** Choose storage/handle mechanisms for tab drafts, chat-owned queues, failed submissions and explicit recovery/discard. Preserve bytes across refresh, disconnect and stop while required; define complete release after discard/runtime end. Recovery claims must be single-winner without overwriting current drafts. Reuse current attachment/frame budgets. Enumerate native link-only versus byte-embedding cases and implement the approved recoverable refusal instead of inventing an agent-readable upload URI or staged-file feature.
9. **Sign-in and browser actions:** Verify negotiation/launch/retry contracts through protocol/source review and deterministic serialized fixtures; these satisfy the mandatory capability-contract checks. Seek real-agent interoperability evidence where available and record unavailable demonstrations as unverified instead of making them an additional enablement gate. Record AM-04 before advertising terminal auth; account for browser gesture restrictions on URL open/accept and clipboard. Choose in-app attention without treating OS notification refusal or absent tabs as unreachable input.
10. **Baseline, diagnostics and execution route:** Recheck remediation changes, normative sources, toolchain/runtime versions and packaging. Inventory existing safe log/report projections, route them to web diagnostics, and record standalone telemetry deferral. Establish the isolated installed-VSIX smoke procedure and real server/browser harness; extend the specified workloads with each feature instead of postponing integration to closeout. Keep standalone build outputs/dependencies separate from VSIX packaging.
11. **Discovery operation ownership:** Choose per-view or shared/coalesced discovery connections while preserving the stated noninterference contract, consent and scoped authentication. Define pagination/result ownership, participating-view retirement and last-owner process release separately from shared session metadata. Do not copy the native branch-collapse teardown rule into a shared project controller unchanged.

## End-to-end milestone acceptance

The completed milestone MUST demonstrate the following on Linux and Chromium:

1. Build/start from the checkout without VS Code. Complete documented authorization in the first tab, open additional tabs and refresh; verify missing/invalid token and wrong-origin/host rejection for commands and sensitive HTTP operations. Project selection/token possession alone must not authorize unconsented launches.
2. Save A and B with global recipes and an A override. Verify whole-recipe replacement, unchanged live processes after edits/override removal, and current recipe/consent on future starts. Race two edits from one base: one commits and the stale one changes nothing. Explicit global agent removal cannot stop A's overriding chats; scoped removal must confirm its affected set. Verify restart persistence and independent consent/history.
3. Set global/project approval and inactivity values, including `0` and invalid input. Verify live scope precedence, temporary root policy shared across tabs, child inheritance and receipt-time policy; Allow all never answers elicitation.
4. Inspect launch/error/stderr/crash diagnostics. Opt into classified chat/discovery traffic through its warning, then disable it. Inspect the sanitized effective-configuration/agentInfo report and verify excluded fields; distinguish full traffic's intentional sensitive content from sanitized summaries.
5. Open two tabs on A and one on B; run multiple chats concurrently. Use search/Next input and keyboard Escape precedence, rename and switch without pausing work or issuing ACP navigation calls.
6. Inspect nested/idle children, directed messages and restricted transcripts. Answer root/child requests, exercise supported cancellation and parent recovery, and verify that serialized host capabilities match the delivered workflows.
7. Give the A tabs different targets, viewports and unfinished text/attachment/forms. Duplicate one and verify initial state is copied into a distinct context, then edits/navigation diverge. Send/remove an accepted attachment in one copy; the other remains usable. Another tab's create/open/rename cannot steal selection or overwrite unfinished input.
8. Display root/child revision r in one visible tab, accept newer unseen content, then deliver the old display acknowledgement. Only content through r becomes read; newer content remains unread. Other tabs' viewport/input and pending attention remain unchanged. Hidden/covered/overview-only views and root display cannot acknowledge unseen child content.
9. Race two tabs answering one root request and one child request; only one answer per owner reaches the agent and both views settle. Cancel a request from the agent and verify every tab invalidates its unfinished form. Exercise stale grant, stop confirmation, retired-process and delayed T1→T2 cancellation cases.
10. Lose the receipt for an accepted submission, including one of two identical messages, and recover its acceptance/delivery state without replay or indefinite uncertainty. Race busy-turn submissions and verify one acceptance-order FIFO with no later overtaking. Preserve newer drafts; old-connection writes after same-tab handover are inert. Refresh during streaming, pending input and snapshot flushes without duplicate agents or missing/duplicated updates.
11. Disconnect all A tabs while work runs or requests wait, then return to the same chats/requests. Fail queued delivery while its submitter is absent. Race recovery/discard and interrupt recovery before/after destination commitment: the full failed item or full destination draft, including attachments, remains recoverable. No unrelated/newer draft is overwritten and nothing sends automatically.
12. Stop a shared chat while another tab has text/attachments for it. Verify scoped confirmation, teardown and pending-queue notice; affected tabs independently select the specified neighbor/launcher unless they have newer navigation. Unaffected tabs stay selected. Drafts/failed work stay tied to the stopped chat for explicit reuse, not the survivor, without a live card or automatic replacement. Report teardown failure truthfully.
13. Browse A's tree, open an in-project stored file/line and captured diff read-only. Verify canonical containment for both tree paths and stored root/child tool/request targets, including traversal, path-prefix siblings and symlink escapes; outside-project reads receive the approved refusal. Verify unsupported outcomes and inert HTML/SVG/file/diff text. Confirm no file-save or project-tree Attach action and no disk reread for a captured diff.
14. Upload files and paste an image through shared validation. Verify supported byte embedding, the approved native-link-only refusal cases, budgets, independent refresh-safe drafts, child navigation and byte ownership across queue failure, recovery, stop and discard. Refused sends retain all draft text/attachments, emit no reduced prompt and invent no resource link.
15. Exercise supported sign-in and external-terminal instructions/retry, discovery-owned authentication, clipboard/link failure and URL-elicitation open/accept/completion without VS Code APIs or failed-prompt replay.
16. Run the representative standalone soak through the real serving/WebSocket/Chromium path. Record workload, environment, measured budgets, accepted-state integrity and post-release resource baselines separately from core/mock-agent evidence.
17. Browse/paginate history and handle discovery sign-in in two tabs. Collapse/refresh/disconnect one view without interrupting the other's operation or cursor; reject stale results/authentication actions and release unused discovery processes. Stop the server and verify all owned chat/discovery processes retire. Restart with old tabs still open: reject obsolete action/request/upload authority and explain unavailable drafts/bytes. Restore saved metadata and explicitly load/resume history without automatic agents, live cards or prompt replay.
18. Build/package/install the final VSIX through the recorded route and exercise corresponding multi-chat, subagent, attachment and native-host flows without the server. Retain each earlier phase's fresh installed-VSIX and browser regression evidence as well; this final pass is not a substitute.

Automated integration may use deterministic mock agents for race/lifecycle cases. A real-agent browser smoke SHOULD establish that the server's environment, executable discovery, and ACP handshake work outside the extension host. Record simulated evidence separately from real-agent or manual evidence.

## Verification rules

- Apply the mandatory VSIX delivery gate after every phase, including browser-only phases; the milestone-end check cannot replace it.
- Preserve the completed browser workflows at each later delivery. Verify feature deltas against the provisional traceability matrix and update final requirement ownership/evidence without duplicating owners.
- For every delivered transition in the shared-tab contract, verify both its required outcome and its forbidden alternative, including stated races/interruptions. For parity, compare shared semantic behavior to the pinned baseline and test each approved host difference separately; checklist coverage or architectural similarity is not a substitute.
- Run existing typechecking, unit, and affected browser/soak suites at relevant gates; verify that passing runs exit cleanly.
- Exercise both adapters through shared behavioral contracts where possible. File placement alone does not prove code sharing or preserved behavior.
- Use the repository's shared fake DOM harness for renderer unit tests. Use Chromium for layout, focus, scroll, clipboard, file-input, and live transport behaviors that a fake DOM cannot establish.
- Fixtures that spawn child processes MUST kill them if any later setup step throws, as required by `AGENTS.md`.
- Do not add Mocha `--exit` or `exit: true` to hide leaked handles.
- Keep explicit evidence for cross-project ID collisions, shared unread/independent forms, two-tab settlement/recovery races, lost acknowledgements with identical text, stale turn/process actions, snapshot flush races, last-tab retention, inert files, retained bytes and final resource release.
- Reconcile the parity inventory and amendment ledger before approving the final atomic requirements; resolve each applicable amendment before phase planning. A source requirement cannot be marked complete based on one delivered part or a future check.
- Verify the approved browser exceptions explicitly: confined filesystem reads and recoverable upload refusal are deliberate differences, not evidence of ordinary parity or permission to degrade other cases. Include independent discovery operations and pre-enable subagent restoration in coverage.
- Carry final requirement IDs and named gate results through plans, summaries and verification into the GSD milestone audit; an evidence document outside that chain does not discharge an orphaned requirement.

## Explicitly deferred

- Remote/LAN serving, multi-user accounts, roles, and collaborative access control.
- Synchronizing live state or settings between a running VS Code extension and the standalone server.
- Multi-folder workspaces.
- Persistent/offline transcripts, transcript export, and restart persistence of drafts, submitted queues or recoverable failed work.
- Automatic restoration or startup of agents after server restart.
- Shared collaborative composer drafts or unfinished form editing; submitted queues/failed work and unread are shared, but unfinished tab input is not.
- File editing/saving, a full code editor, a source-control workbench, and an embedded web terminal.
- Attaching files from the project browser.
- Outside-project file-content reads through the standalone tree or stored tool/request actions, and automatic server-file staging to reproduce native attachment resource-link fallback; use the approved browser exceptions.
- Agent-invoked client filesystem/terminal capabilities; the existing deferral remains in force.
- New agent-management/protocol features that are absent from the baseline client.
- Installable npm CLI distribution, standalone executable packaging, and container distribution.
- Mobile-specific layout and mandatory standalone browser/native validation beyond Linux and Chromium.
- A new frontend framework or state-management library solely for the web target.
- Standalone telemetry collection or replacement telemetry infrastructure; VSIX built-in telemetry behavior remains unchanged.

## Milestone-creation handoff

When opening the new milestone:

1. Read this input together with [the original idea](webapp.md), the then-current `.planning/PROJECT.md`, `.planning/STATE.md`, `.planning/ROADMAP.md`, `.planning/REQUIREMENTS.md`, release/acceptance guidance and normative feature specifications.
2. Confirm the active remediation milestone's disposition. Do not silently replace or abandon it, and do not reuse its phase numbers.
3. Use the confirmed product decisions and settings/transition contracts as settled scope, including copy-then-diverge duplication, keep-running recipe edits, revision-scoped shared unread, acceptance-order FIFO, recoverable receipts, atomic failed-work recovery and discovery noninterference. Preserve the owner-approved contained-file-read and recoverable-upload-refusal exceptions. Research mechanisms instead of reopening these outcomes unless a contradiction requires a new scope decision.
4. Pin the completed remediation baseline revision/amendments and reconcile the parity inventory at behavior level. Map each capability's action, result, preserved state, forbidden effects and degraded cases to requirements/evidence; family rows or WEB-ID counts alone do not establish parity. Preserve explicit deferrals instead of resurrecting superseded commands or new protocol features.
5. Convert the WEB source clauses and provisional decomposition into atomic milestone requirements; split every remaining conversion bundle. Preserve source/ledger traceability, map every resulting requirement to exactly one owning phase and evidence check, and verify 100% coverage in both directions. Establish action targeting and URL-elicitation opening at their first consuming workflow, configuration-conflict rejection with configuration editing, full diagnostics in its own delivery, and parent restoration before subagent enablement. Sharing/compatibility/authorization/lifecycle/evidence invariants remain continuing gates after initial delivery.
6. Record the normative ledger's dated amendments and first consuming phases. Resolve each before that phase is planned, including C01 trust/composition/capability/state decisions. Keep ordinary VSIX behavior unchanged unless separately approved.
7. Use C01–C13 as candidate boundaries, not a fixed count, phase numbers or estimates. Keep extraction with consuming workflows and verification in every phase. Recheck sizing/dependencies after research instead of treating this input as an executable plan.
8. Establish and record the installed-editor execution route in C01's prerequisite work before feature implementation. Include the fresh VSIX and affected browser regression gates in every phase's completion criteria/plans, including browser-only phases. Extend the real transport/soak harness as each capability ships. Preserve applicable configured GSD preflights and carry final IDs/gate evidence through plan `requirements`, summary `requirements-completed`, phase verification tables and the milestone audit.
9. Present the complete transformed atomic requirements and proposed roadmap for user confirmation under the GSD workflow. Approved source scope does not waive those approval gates. Do not activate this milestone or alter current planning state merely by editing this input.
