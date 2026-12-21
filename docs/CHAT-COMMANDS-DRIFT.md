# Chat command drift between the two hosts

N-1 moved the domain part of each command both hosts implement into `src/application/chatCommands.ts`.
Where the panel (`src/vscode/panel.ts`, `INTENT_HANDLERS`) and the server (`src/server/handlers/*.ts`)
behaved differently, the difference was kept behind a named option or at the host's call site until the
user decided. Every decided row is under "Resolved"; the option is deleted and both hosts run the same code.

## Open

Two rows need no action:

| Command | Panel behaviour | Server behaviour | Status |
|---|---|---|---|
| `chat/auto-approve-toggle` | sets it, re-posts the interactions for the focused view | sets it, echoes `chat/auto-approve` | no action: no domain drift, each view needs its own refresh; the set is shared (`setChatAutoApprove`) |
| `chat/close-keep` | both panel Keep paths (the chat card intent and the overview card action) call `cancelCloseDecision`: when the coordinator's pending close is this chat, withdraw the stop guard (`stopGuard.cancel`), settle the confirmation and refresh the welcome view | cancels the stop decision unconditionally (`runtime.cancelStop`), clears the captured stop order, republishes roots | kept as is: no domain drift (user decision 2026-12-11); both panel paths now cancel the guard (T-2), the surrounding state is host-owned |

### P-1: the PanelHostState each host feeds the validator

Both hosts build the validator's `PanelHostState` through one pure function, `projectPanelHostState`
(`src/application/panelHostState.ts`). Every decided drift row is under "Resolved"; no host option is
left, so the function takes only the facts (`HostStateInput`).

Not options, because the two hosts already agree (the shared function holds the one rule): the chat id of
the view (`consent`, `show-chat`, `show-child` own one; the panel also has `select-agent`, a view the
browser lacks), the displayed scope's tool items, the session options (shown chat only, cached options
until the chat has its own), the recovery gate, load overlay, restart offer and restart confirmation (all
`show-chat` only), the open chat ids and the pending close.

Host-only parts stay explicit optional input fields: `pendingForm` and `pendingRemoveAgent` (the
browser has no management forms) and `launcher` (the browser has no unified launcher in its state).

### Intended differences

- **Agent form capability.** The VS Code literal agent form edits name, displayName, command,
  args and protocol. It has no `env` or `hiddenOptions` control
  (`LITERAL_FORM_CAPABILITIES`): an edit keeps the stored `env` and `hiddenOptions` when the
  incoming definition omits them. The form always submits the selected protocol explicitly
  (so an edit can switch back from `v2` to `v1`); a definition that omits protocol keeps the
  stored selection. The standalone management form edits all of them
  (`MANAGEMENT_FORM_CAPABILITIES`). The server store keeps a stored `protocol` when a save
  omits it (`STORED_SAVE_CAPABILITIES`); an omitted `env` or `hiddenOptions` clears it. Both
  hosts share the conversion (`agentDefinitionFromForm`) and the keep rule
  (`preserveOmittedAgentFields`) in `src/discovery/agentConfig.ts`.
- `agents/copy-result`: the browser reports the clipboard outcome and the server annotates the
  session row; VS Code copies natively through `schaltpult.copySessionId` and logs and ignores the
  browser-only `agents/copy-result` intent.
- The replacement session's `created` focus condition: the server requires the started chat to be
  in the `show-chat` view and focused (`focusedChatId === started`); the panel only requires the
  `show-chat` view and the started chat to be registered.
- `chat/attach-paste-uri`: the panel reads the file URI locally through `vscode.workspace.fs`; the
  server refuses it with `uri-only` by design (the browser has no host file access).
- `chat/option-favorite` without a favourites store: the panel returns silently when its
  `modelFavorites` dependency is absent; the server answers `unavailable`. The state only arises
  when the dependency is absent.

### Q-6: `chat/send` outcome mapping (open, no action taken)

Q-6 moved the server's `chat/send` into `src/server/handlers/chatSend.ts` without changing behaviour. Read
side by side with the panel's `chat/send` (`src/vscode/handlers/composer.ts`, which calls
`chatService.submitPrompt`), the two hosts express the same intent through different mechanisms. The rows
below are the rule differences, for a later decision; neither host was changed.

| Case | Panel behaviour | Server behaviour |
|---|---|---|
| Uncertain delivery | clears `Sending…`, raises the `uncertain` bar entry, appends the warning notice to the chat (`delivery.uncertain-ran` or `delivery.uncertain-not-restored`); draft not restored, chips already cleared at acceptance | posts a settled `receipt` with `failedWork: true` and clears `Sending…`; no `uncertain` bar entry, no appended notice, no `prompt-error`, no draft restore (the failed-work row is the record) |
| Failed (not uncertain) | clears `Sending…`, raises `not accepted`, marks the failed chips (`markSendErrors`), restores the draft (`setDraft(text)`), re-posts the chips, posts `prompt-error` with the text | posts a settled `receipt` with `failedWork: true` and clears `Sending…`; the draft is not restored and no `prompt-error` is posted; the bytes were already moved to the submission owner (chips are not restored) |
| Refused before acceptance | no refusal vocabulary: a recovery-blocked or unknown-id-only send returns silently or posts `prompt-error` (empty send) | `submission-refused` frame plus `not accepted` or the attachment refusal sentence on the bar; `action-conflict` also posts `prompt-error` with the text; preflight refusals re-post the chips |
| Unknown chat | returns silently (service outcome `unknown-chat` only clears `Sending…`) | `refuseSend(envelope, "unknown-chat")`, a refusal frame to the acting connection |
| Replayed action id | not applicable: the panel mints no action id, so a retry is a new send | an in-flight replay posts nothing (the original call will); a settled replay re-posts its settled `receipt`; a changed payload is refused as `action-conflict` |
| Accepted and sent | clears `Sending…`, raises the `accepted` bar entry, keeps the skip notices (`attachmentNotices`) | posts the settled `receipt` and clears `Sending…`; no `accepted` bar entry |
| Draft clear | clears the host draft unconditionally before resolving attachments; restores it on failure | clears at the acceptance verdict, and only when the draft text and revision are still the submitted ones |
| Chip restore | `postAttachments` after failure and after the busy-queue path | `postAttachments` after an unavailable-handle, unrepresentable or too-large refusal; none after a failed delivery |
| Busy turn | the shared routing enqueues queue submissions (`enqueuePrompt`) or send-now next rows (`enqueueNextPrompt`), clears chips, posts the queue | the shared routing and acceptance service decide queue/next/send (not compared further) |
| Thrown error | clears `Sending…` and rethrows | refuses with `internal-error` when the lease is still active, then rethrows |

Not a duplication: the two paths share the prompt service, but the server answers with receipts and
`failedWork` rows while the panel answers with bar entries and a draft restore. A decision is needed on
whether the failed and uncertain delivery should look the same to the user on both hosts (bar entry,
appended notice, draft and chip restore), and which vocabulary wins.

## Resolved

Five commands were unified on the server's behaviour (user decision 2026-12-11). The option and its
other branch are deleted from the shared function; both hosts run the same domain code. The panel passes
the owner of the displayed scope (the displayed child's id in the child view, otherwise the root).

- `chat/queue-remove`: unified on server behaviour (user decision 2026-12-11). Both hosts call `removeQueued` and log `acted: false`.
- `chat/queue-clear`: unified on server behaviour (user decision 2026-12-11). Both hosts clear queued rows only; Discard passes `includeNext: true` to also clear next rows.
- `chat/queue-resume`: shared from the start (`resumeQueuedPrompts`). Both hosts clear a Stop pause through the aggregate; resuming an unpaused queue is a no-op and the idle head drains after resume.
- `chat/queue-show`: shared from the start (`readQueuedPromptText`); both hosts answer the requesting connection with one `queued-prompt-text` frame (`present` with the full text or `absent`) and never broadcast or push `queued-prompts`.
- `chat/permission-answer`: unified on server behaviour (user decision 2026-12-11). The card is filtered by owner on both hosts; the stale notice and the `tab/origin answered` publish stay server presentation.
- `chat/elicitation-answer`: unified on server behaviour (user decision 2026-12-11). The four strict rules apply on both hosts.
- `tool/open-location`: unified on server behaviour (user decision 2026-12-11). Card filtered to the displayed scope's owner; child cwd is receipt-time, then effective, then root.

Five more commands were unified on the server's behaviour (user decision 2026-12-11, group B). The panel
changed, the server did not. The checks live once in `chatCommands.ts`; each host only presents the outcome.

- `directed/open`: adopted server behaviour (user decision 2026-12-11). `requireLinkable` is gone: both hosts refuse a row whose `link.linkable !== true`. The panel's click stays inert and logs `panel: directed/open ignored — message <id> is not linkable`.
- `recovery/new-session-confirm`: adopted server behaviour (user decision 2026-12-11). `confirmReplacement` accepts a confirm only if this chat was armed and its binding still needs recovery (`recoveryKindOf`). The panel shows the server's "no longer valid" warning notice (a `notice` frame) and logs the reason.
- `recovery/restart-request`: adopted server behaviour (user decision 2026-12-11). `launchRefusal` (agent definition still in the effective catalog and consented) runs on both hosts before arming. On refusal the panel arms nothing, logs, and posts one error `notice` frame with the server's sentence. Both restart commands (`recovery/restart-request` and the panel's `overview/restart-request` action) go through `armRestart` and the shared `launchRefusal`.
- `consent/accept`: adopted server behaviour (user decision 2026-12-11). `grantShownConsent` withdraws the grant when the current catalog entry's launch identity (`sameLaunchIdentity`) differs from the one shown on the card. The panel also flushes the grant (`deps.consent.flush()`) before starting and refuses the launch with the server's notice when the flush fails.
- `child/cancel-work`: adopted server behaviour (user decision 2026-12-11). `childCancelEffect` (moved from `server/channel.ts` into the shared layer; `channel.ts` re-exports it) maps the `CancelActivation` on both hosts: nothing, the stale-action notice, or the send-failed notice. The panel posts the same `notice` frames the server sends, through `coordinator.cancelChildWorkActivation`.

### P-1: host state (user decision 2026-12-11)

Six `HostStatePolicy` options were unified; the option type, both policy constants and the other branches
are deleted. The golden fixtures in `test/fixtures/hostStateGolden/` changed only where listed.

- `liveRule`: unified on server behaviour (user decision 2026-12-11, P-1). `live` is the view being `show-chat`, whatever the phase. On the panel `chat/stop` from the chat view of a crashed or errored chat is accepted and takes the `closeChat` path; `chat/cancel-turn` and `chat/dismiss-health` are admitted and act on nothing (the aggregate decides; dismiss-health still answers with the turn-health fact).
- `lifecycleScope`: unified on panel behaviour (user decision 2026-12-11, P-1). `crashed` reads the selected chat in every view, so `chat/reconnect` works from the child view of a crashed chat. On the server the selected chat in `show-child` is the displayed child's root chat and the reconnect handler restores that root (`test/serverChildViewReconnect.test.ts`).
- `authFlowScope`: unified on server behaviour (user decision 2026-12-11, P-1). The sign-in flow is described only in `show-chat`, never for an empty chat id; the panel refuses `chat/auth-*` from the child view.
- `childCards`: unified on server behaviour (user decision 2026-12-11, P-1). A historical child's cards are dropped unless the node is request-only (`actionableChildPending`); the panel no longer answers them.
- `newSessionConfirm`: unified on server behaviour (user decision 2026-12-11, P-1). The armed new-session chat is visible only while `show-chat` shows it.
- `childIds`: unified on server behaviour (user decision 2026-12-11, P-1). The announced-child membership gate holds real rows only (`rowChildIdsByChat`), never the `ig:` group ids; `coordinator.childIdsByChat()` still feeds the overview provider and the server's authority facts, which toggle idle groups.

### RQ9: presentation of a vanished child (user decision, R round section 10)

- `presentChild` of a child that left the tree: adopted server behaviour. The panel no longer returns silently; it posts the show-child frame with `unavailable: true` and the shared unreachable facts (`src/presentation/unreachableChild.ts`), the child's empty card set, and the `unreachable` banner (`child-recovery`), and posts no snapshot. Reached on reload replay and re-present of a displayed child that has since vanished; a fresh activation of an unknown child is still refused by the coordinator.

### T round decisions (2026-12-20)

- `agents/open-session`: both hosts map outcomes through `openSessionOutcomeEffects` in
  `src/sessionTree/openSession.ts`. VS Code raises the web app's catalog sentences
  (`agents.open-gone`, `agents.open-unknown-agent`, `agents.session-stale`) through its panel notice
  path; a refusal from `openSessionAllowed` raises `agents.session-stale` too. The server's row statuses
  and frames are unchanged.
- `welcome/click` on an agent no longer in the catalog: the browser's
  `configuration/missing-agent-definition` reason/hint and VS Code's catalog notice come from the
  shared `missingAgentDefinitionNotice`; VS Code shows the same sentence and refreshes welcome.
- `recovery/new-session-confirm` with `consent-required`: both hosts post the "launch consent is
  required" notice and open the consent card. The server keeps its `beginLaunch` "already starting"
  gate. Its consent purpose is `{ kind: "launch" }`: accepting starts a fresh conversation with the
  project's canonical cwd (the panel's `start` continuation restarts with the old chat's cwd); neither
  path transfers the draft.
- `recovery/retry`: both hosts raise the load overlay around the retry (label: session title else
  agent name), lift it, and re-present/refocus the chat. The server uses `loadOverlays` plus
  `load/overlay` frames and `presentLiveChat`.
- `overview/next-input` with nothing pending: both hosts raise `overview.none-need-input`
  ("No conversation needs input."); `chats.none-need-input` is deleted.
