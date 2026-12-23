// Tutorial copy shared by the capture scripts (step ids) and the page
// generator (website/src/content/docs/tutorials/*.mdx).
// @ts-check

/** @typedef {"webapp" | "vscode"} TutorialSurface */
/** @typedef {{ id: string, title: string, body: string, image: string }} TutorialStep */
/** @typedef {{ title: string, description: string, intro: string, outro: string, steps: readonly TutorialStep[] }} Tutorial */

/** @type {Readonly<Record<TutorialSurface, Tutorial>>} */
export const TUTORIALS = {
  vscode: {
    title: "VS Code tutorial",
    description:
      "A step-by-step tour of the Schaltpult extension in VS Code: open the views, run an agent, review changes and move the chat into an editor tab.",
    intro:
      "This tour walks through a conversation with an Agent Client Protocol (ACP) agent in the VS Code extension. For installation and agent setup, see [Getting started](/getting-started/#vs-code-extension).",
    outro:
      "See [VS Code settings and commands](/reference/vscode/) for the full list of settings and commands, and [Configuration](/reference/configuration/) to add agents.",
    steps: [
      {
        id: "01-activity-bar",
        title: "Open the Schaltpult views",
        image: "Schaltpult views",
        body:
          "Select **Schaltpult** in the Activity Bar. The container holds **Agents** for configured agents and session history, **Running agents** for live chats, and **Chat** for the current conversation. Drag the side bar and pane sashes to give the chat more room.",
      },
      {
        id: "02-consent",
        title: "Start a conversation and approve the agent",
        image: "First-run consent",
        body:
          "Choose **Start conversation** to launch the configured agent. Before an agent runs for the first time, a consent card shows the full command and arguments. Review them and choose **Accept** to run the agent under your account and credentials in the workspace folder.",
      },
      {
        id: "03-chat",
        title: "Send a prompt",
        image: "Chat in the sidebar",
        body:
          "Type a prompt and press <Kbd>Enter</Kbd>. The agent's thoughts, plan, tool calls and Markdown answer stream into the Chat view beside your code.",
      },
      {
        id: "04-diff",
        title: "Review changes in the diff editor",
        image: "Review diff",
        body:
          "File edits appear as tool calls. Expand an edit row and choose **Review diff** to open the change in the native VS Code diff editor beside the chat.",
      },
      {
        id: "05-permission",
        title: "Answer permission requests",
        image: "Permission request",
        body:
          "When an agent asks before acting, a permission card appears inline in the conversation. Answering it settles the request, and **Running agents** flags any conversation that needs your input.",
      },
      {
        id: "06-commands",
        title: "Reach every action from the Command Palette",
        image: "Command Palette",
        body:
          "Press <Kbd>F1</Kbd>, or open the Command Palette from the View menu, and type `Schaltpult:` to list every extension command, including modes, models, settings, logs and moving the chat.",
      },
      {
        id: "07-settings",
        title: "Open settings and choose how busy sends work",
        image: "Schaltpult settings",
        body:
          "Run **Schaltpult: Settings** from the Command Palette to open the extension's settings, including `schaltpult.busySendMode` (shown here as **Busy Send Mode**).\n\nWhile an agent connected over ACP v2 is working, a send-action button appears next to Send: with **Queue** (the default), <Kbd>Enter</Kbd> queues your message and the button reads **Send now**; with **Send now**, <Kbd>Enter</Kbd> sends to the running turn at once and the button reads **Queue**. The button and <Kbd>Alt+Enter</Kbd> send the current draft with the other mode. A send-now bypasses the queue; the agent decides whether to insert it into the current work or hold it, and if another request is already in flight the message waits as a **Sends next** row above queued rows. On ACP v1 messages always queue and the control stays hidden.",
      },
      {
        id: "08-editor-tab",
        title: "Move the chat into an editor tab",
        image: "Chat in an editor tab",
        body:
          "Run **Schaltpult: Open Chat in Editor**, also available as a title bar action in the Chat view. The same conversation moves into a full-width editor tab, while the side bar keeps the agents and running chats.",
      },
      {
        id: "09-editor-split",
        title: "Split the chat beside your code",
        image: "Chat beside your code",
        body:
          "Editor tabs move and split like any other tab. Move the chat tab into its own editor group to keep the conversation beside the file you are reading.",
      },
      {
        id: "10-attachments",
        title: "Attach files to a prompt",
        image: "Attachments in the composer",
        body:
          "Use the paperclip button in the composer or paste an image to attach files to the next prompt. Chips show each attachment and its size, and you can remove one before sending. The agent receives embedded resources for the prompt capabilities it advertises.",
      },
      {
        id: "11-busy-controls",
        title: "Queue, stop and cancel while the agent works",
        image: "Queued messages paused after Stop",
        body:
          "While an agent works, messages you send join the chat queue; the composer shows the queued count and rows. Press **Stop** or <Kbd>Escape</Kbd> to cancel the current turn: the queued messages stay and pause under **Queued · paused**. **Send queued** sends them in order and **Discard** clears them. A message sent while paused joins the back of the queue, and on ACP v2 **Send now** sends the current draft ahead of the queue.",
      },
      {
        id: "12-multiple-conversations",
        title: "Run several conversations at once",
        image: "Two conversations in Running agents",
        body:
          "Run **Schaltpult: New Conversation** to start another chat while the current one keeps its own agent process, transcript and pending requests. **Running agents** lists every live chat and flags any that need input; select a card to switch the chat without interrupting the others.",
      },
      {
        id: "13-history",
        title: "Reopen a saved session",
        image: "Session history reopened",
        body:
          "Expand an agent in the **Agents** view to list its saved sessions. Select a session to reopen it in the chat; an agent that advertises `session/load` or `session/resume` replays or restores the conversation. Use **Refresh Sessions** to list again, and **Forget Session** to remove local metadata only.",
      },
      {
        id: "14-agent-management",
        title: "Add or edit an agent",
        image: "Add agent form",
        body:
          "Run **Schaltpult: Add Agent Configuration** from the Command Palette to define an agent; the Agents view row menu offers **Edit agent** and **Remove agent**. A definition is a literal command, one argument per box, optional environment values, protocol (`v1`, `v2` or `auto`) and `hiddenOptions` in `schaltpult.agents`. Changing the command, arguments or environment asks for consent again.",
      },
    ],
  },
  webapp: {
    title: "Web app tutorial",
    description:
      "A step-by-step tour of the Schaltpult web app: open a project, start an agent, review its edits and answer its requests.",
    intro:
      "This tour walks through a conversation with an Agent Client Protocol (ACP) agent in the standalone web app. For installation and server options, see [Getting started](/getting-started/#standalone-web-app).",
    outro:
      "The [Web app guide](/guides/webapp/) covers parallel conversations, multiple tabs, attachments, history, subagents and diagnostics.",
    steps: [
      {
        id: "01-start",
        title: "Start the server and open the app",
        image: "Start page",
        body:
          "From a checkout, run `npm run build:webapp` once, then start the local server with `npm run start:web` or `node dist/server/main.js`. A downloaded tarball already contains the build: extract it and run `node server/main.js`, with no build step needed. The `--help` (or `-h`) flag lists every server option and exits without starting. Open the loopback address the server prints in a browser on the same computer. The page exchanges the one-time token for a session cookie and shows the start page with recent projects.",
      },
      {
        id: "02-projects",
        title: "Open a project",
        image: "Projects drawer",
        body:
          "Open the **Projects** drawer in the header. Enter a directory to save it as a project; recent projects stay in the drawer for quick reopening. A project keeps its own conversations, consent grants, settings overrides and agent processes.",
      },
      {
        id: "03-launcher",
        title: "Start a conversation",
        image: "Agent launcher",
        body:
          "Choose **New conversation** to open the launcher. Pick an agent, check the working directory and start the conversation. The directory is captured when the chat starts, so moving or changing the project afterwards leaves the live conversation where it is.",
      },
      {
        id: "04-consent",
        title: "Approve the first launch",
        image: "First-run consent",
        body:
          "The first launch of an agent shows a consent card with the full command and arguments. Agents run under your user account and credentials, so review the command and choose **Accept** to grant this launch definition for the project.",
      },
      {
        id: "05-chat",
        title: "Send a prompt",
        image: "Chat turn",
        body:
          "Type a prompt in the composer and press <Kbd>Enter</Kbd>. Thoughts, plan steps, tool calls and the streamed Markdown answer arrive in one timeline, and you can start other conversations while the turn runs.",
      },
      {
        id: "06-diff",
        title: "Review the edit",
        image: "Edit diff",
        body:
          "File edits appear as tool calls in the timeline. Expand an edit row to read its unified diff inline, and select **Open file** on a file location to open it in the Files panel.",
      },
      {
        id: "07-permission",
        title: "Answer a permission request",
        image: "Permission request",
        body:
          "When an agent asks before acting, a permission card blocks the conversation until you choose an option. The settled card stays in the timeline as an audit record. You can auto-approve requests with the `autoApprovePermissions` setting.",
      },
      {
        id: "08-files",
        title: "Browse project files",
        image: "Files panel",
        body:
          "Open **Files** in the header to browse the selected project. The browser is read only and stays inside the project root; select a file to read its numbered contents.",
      },
      {
        id: "09-palette",
        title: "Find commands and themes",
        image: "Command palette",
        body:
          "Press <Kbd>Ctrl+K</Kbd> or <Kbd>Cmd+K</Kbd>, or use the search icon in the header, to open the command palette. It filters saved projects, conversations, panels, settings and themes as you type.",
      },
      {
        id: "10-settings",
        title: "Adjust settings and appearance",
        image: "Settings panel",
        body:
          "The **Settings** drawer shows each setting with its effective value and defining scope, global or per project. **Appearance** in the same drawer holds the theme and density choices.\n\nThe Conversation section includes **Send while busy** (`busySendMode`). While an agent connected over ACP v2 is working, a send-action button appears next to Send: with **Queue** (the default), <Kbd>Enter</Kbd> queues your message and the button reads **Send now**; with **Send now**, <Kbd>Enter</Kbd> sends to the running turn at once and the button reads **Queue**. The button and <Kbd>Alt+Enter</Kbd> send the current draft with the other mode. A send-now bypasses the queue; the agent decides whether to insert it into the current work or hold it, and if another request is already in flight the message waits as a **Sends next** row above queued rows. On ACP v1 messages always queue and the control stays hidden.",
      },
      {
        id: "11-attachments",
        title: "Attach files to a prompt",
        image: "Attachments in the composer",
        body:
          "Use the paperclip button to attach local files, or paste an image into the composer. Each attachment appears as a chip with its name and size, and you can remove one before sending. The files are embedded in the next prompt; images and audio require the agent to advertise those prompt capabilities. The [Web app guide](/guides/webapp/) lists the size and count limits.",
      },
      {
        id: "12-busy-controls",
        title: "Queue, stop and cancel while the agent works",
        image: "Queued messages paused after Stop",
        body:
          "While an agent works, messages you send join the chat queue; the composer shows the queued count and rows. Choose **Stop** to cancel the current turn: the queued messages stay and pause under **Queued · paused**. **Send queued** sends them in order and **Discard** clears them. A message sent while paused joins the back of the queue, and on ACP v2 **Send now** sends the current draft ahead of the queue.",
      },
      {
        id: "13-multiple-conversations",
        title: "Run several conversations at once",
        image: "Two conversations in Running agents",
        body:
          "Choose **New conversation** to start another conversation without closing the current one. Each conversation keeps its own agent process, transcript and pending requests, and **Running agents** lists every open conversation and flags any that need input. Selecting a card changes what the chat shows; the other conversations keep running.",
      },
      {
        id: "14-history",
        title: "Reopen a saved session",
        image: "Session history reopened",
        body:
          "Expand an agent in the **Agents** list to load its saved sessions. Select a session to reopen it: an agent that advertises `session/load` or `session/resume` restores the conversation in the chat and adds it to **Running agents**. If the session is gone or the agent cannot load it, the chat names the failure and keeps the recovery choices visible.",
      },
      {
        id: "15-agent-management",
        title: "Manage agents and overrides",
        image: "Agent management drawer",
        body:
          "Open **Agent management** in the header to see every agent definition with its scope: global or this project. Edit a definition's literal command, argument list, environment, protocol and `hiddenOptions`, or save a project override without changing the global file. Changing the command, arguments or environment asks for consent again on the next launch.",
      },
    ],
  },
};
