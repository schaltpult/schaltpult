// Tutorial copy shared by the capture scripts (step ids) and the page
// generator (website/src/content/docs/tutorials/*.mdx).
// @ts-check

import { COMMAND_COPY, SHARED_TERMS, withEllipsis } from "../../src/presentation/commandCopy.ts";
import { vscodeCommand } from "../lib/vscodeCommands.mjs";

const AGENTS = COMMAND_COPY["panel.savedSessions"].surfaces.panel;
const NEW_CHAT = COMMAND_COPY["chat.new"].label;
const START_CHAT = COMMAND_COPY["chat.new"].start;
const START_A_CHAT = COMMAND_COPY["chat.new"].heading;
const CHAT = SHARED_TERMS.panels.chat;
const CHATS = SHARED_TERMS.panels.chats;
const PROJECTS = SHARED_TERMS.panels.projects;
const SETTINGS = SHARED_TERMS.panels.settings;
const FILES = COMMAND_COPY["panel.files"].label;
const AGENT_DEFINITIONS = COMMAND_COPY["panel.agentDefinitions"].label;
const STOP = COMMAND_COPY["turn.stop"].short;
const SEND_QUEUED = COMMAND_COPY["queue.send"].label;
const DISCARD = COMMAND_COPY["queue.discard"].label;
const SEND_NOW = COMMAND_COPY["composer.sendNow"].label;
const SEARCH_EARLIER = withEllipsis(COMMAND_COPY["transcript.searchEarlier"].label);
const SAVE_MARKDOWN = withEllipsis(COMMAND_COPY["transcript.saveMarkdown"].label);
const WRITE_IN_EDITOR_TAB = COMMAND_COPY["transcript.writeInEditor"].surfaces.vscode;
const ATTACH_FILES_MENU = withEllipsis(COMMAND_COPY["transcript.attachFiles"].label);
const SERVER_SETTINGS = COMMAND_COPY["panel.serverSettings"].label;
const EDIT_AGENT = COMMAND_COPY["agents.editDefinition"].short;
const REMOVE_AGENT = COMMAND_COPY["agents.removeDefinition"].short;
const REFRESH_SESSIONS = vscodeCommand("schaltpult.refreshSessions").title;
const FORGET_SESSION = vscodeCommand("schaltpult.forgetSession").title;
const VSCODE_SETTINGS = vscodeCommand("schaltpult.openSettings").palette;
const OPEN_CHAT_IN_EDITOR = vscodeCommand("schaltpult.openChatInEditor").palette;
const NEW_CHAT_PALETTE = vscodeCommand("schaltpult.newConversation").palette;
const ADD_AGENT_DEFINITION = vscodeCommand("schaltpult.addAgent").palette;

/** @typedef {"webapp" | "vscode" | "tui"} TutorialSurface */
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
          "Select **Schaltpult** in the Activity Bar. The container holds **" + AGENTS + "** for configured agents and session history, **" + CHATS + "** for live chats, and **" + CHAT + "** for the current chat. Drag the side bar and pane sashes to give the chat more room.",
      },
      {
        id: "02-consent",
        title: START_A_CHAT + " and approve the agent",
        image: "First-run consent",
        body:
          "Choose **" + START_CHAT + "** to launch the configured agent. Before an agent runs for the first time, a consent card shows the full command and arguments. Review them and choose **Accept** to run the agent under your account and credentials in the workspace folder.",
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
          "When an agent asks before acting, a permission card appears inline in the chat. Answering it settles the request, and **" + CHATS + "** flags any chat that needs your input.",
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
          "Run **" + VSCODE_SETTINGS + "** from the Command Palette to open the extension's settings, including `schaltpult.busySendMode` (shown here as **Busy Send Mode**).\n\n<BusySendNote />",
      },
      {
        id: "08-editor-tab",
        title: "Move the chat into an editor tab",
        image: "Chat in an editor tab",
        body:
          "Run **" + OPEN_CHAT_IN_EDITOR + "**, also available as a title bar action in the Chat view. The same chat moves into a full-width editor tab, while the side bar keeps the agents and running chats.",
      },
      {
        id: "09-editor-split",
        title: "Split the chat beside your code",
        image: "Chat beside your code",
        body:
          "Editor tabs move and split like any other tab. Move the chat tab into its own editor group to keep the chat beside the file you are reading.",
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
          "While an agent works, messages you send join the chat queue; the composer shows the queued count and rows. Press **" + STOP + "** or <Kbd>Escape</Kbd> to cancel the current turn: the queued messages stay and pause under **Queued · paused**. **" + SEND_QUEUED + "** sends them in order and **" + DISCARD + "** clears them. A message sent while paused joins the back of the queue, and on ACP v2 **" + SEND_NOW + "** sends the current draft ahead of the queue.",
      },
      {
        id: "12-multiple-conversations",
        title: "Run several chats at once",
        image: "Two chats in the " + CHATS + " view",
        body:
          "Run **" + NEW_CHAT_PALETTE + "** to start another chat while the current one keeps its own agent process, transcript and pending requests. **" + CHATS + "** lists every live chat and flags any that need input; select a card to switch the chat without interrupting the others.",
      },
      {
        id: "13-history",
        title: "Reopen a saved session",
        image: "Session history reopened",
        body:
          "Expand an agent in the **" + AGENTS + "** view to list its saved sessions. Select a session to reopen it in the chat; an agent that advertises `session/load` or `session/resume` replays or restores the conversation. Use **" + REFRESH_SESSIONS + "** to list again, and **" + FORGET_SESSION + "** to remove local metadata only.",
      },
      {
        id: "14-earlier",
        title: "Find an earlier message and work with the chat",
        image: "Earlier messages",
        body:
          "The View menu (the eye) works with the whole chat. **" + SEARCH_EARLIER + "** finds what you sent in any chat of this folder and puts it into the message box without sending it. **" + SAVE_MARKDOWN + "** writes the conversation to a file, and **" + WRITE_IN_EDITOR_TAB + "** gives a long message a full editor: save the tab to put the text into the box. <Kbd>Alt+Up</Kbd> and <Kbd>Alt+Down</Kbd> go through your messages.\n\nSent messages are saved for the search and can contain secrets; set `schaltpult.promptHistory` to `off` to remove them. The menu of a **" + CHATS + "** card pins a chat to the top.",
      },
      {
        id: "15-agent-management",
        title: "Add or edit an agent",
        image: "Add agent form",
        body:
          "Run **" + ADD_AGENT_DEFINITION + "** from the Command Palette to define an agent; the " + AGENTS + " view row menu offers **" + EDIT_AGENT + "** and **" + REMOVE_AGENT + "**. A definition is a literal command, one argument per box, optional environment values, protocol (`v1`, `v2` or `auto`) and `hiddenOptions` in `schaltpult.agents`. Changing the command, arguments or environment asks for consent again.",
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
      "The [Web app guide](/guides/webapp/) covers parallel chats, multiple tabs, attachments, history, subagents and diagnostics.",
    steps: [
      {
        id: "01-start",
        title: "Start the server and open the app",
        image: "Start page",
        body:
          "From a checkout, run `npm run build:standalone` once, then start the local server with `npm run start:web` or `node dist/server/main.js`. A downloaded tarball already contains the build: extract it and run `bin/schaltpult-web`, with no build step needed. The `--help` (or `-h`) flag lists every server option and exits without starting. Open the loopback address the server prints in a browser on the same computer. The page exchanges the one-time token for a session cookie and shows the start page with recent projects.",
      },
      {
        id: "02-projects",
        title: "Open a project",
        image: "Projects drawer",
        body:
          "Open the **" + PROJECTS + "** drawer in the header. Enter a directory to save it as a project; recent projects stay in the drawer for quick reopening. A project keeps its own chats, consent grants, settings overrides and agent processes.",
      },
      {
        id: "03-launcher",
        title: START_A_CHAT,
        image: "Agent launcher",
        body:
          "Choose **" + NEW_CHAT + "** to open the launcher. Pick an agent, check the working directory and start the chat. The directory is captured when the chat starts, so moving or changing the project afterwards leaves the live chat where it is.",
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
          "Type a prompt in the composer and press <Kbd>Enter</Kbd>. Thoughts, plan steps, tool calls and the streamed Markdown answer arrive in one timeline, and you can start other chats while the turn runs.",
      },
      {
        id: "06-diff",
        title: "Review the edit",
        image: "Edit diff",
        body:
          "File edits appear as tool calls in the timeline. Expand an edit row to read its unified diff inline, and select **Open file** on a file location to open it in the " + FILES + " panel.",
      },
      {
        id: "07-permission",
        title: "Answer a permission request",
        image: "Permission request",
        body:
          "When an agent asks before acting, a permission card blocks the chat until you choose an option. The settled card stays in the timeline as an audit record. You can auto-approve requests with the `autoApprovePermissions` setting.",
      },
      {
        id: "08-files",
        title: "Browse project files",
        image: "Files panel",
        body:
          "Open **" + FILES + "** in the header to browse the selected project. The browser is read only and stays inside the project root; select a file to read its numbered contents.",
      },
      {
        id: "09-palette",
        title: "Find commands and themes",
        image: "Command palette",
        body:
          "Press <Kbd>Ctrl+K</Kbd> or <Kbd>Cmd+K</Kbd>, or use the search icon in the header, to open the command palette. It filters saved projects, chats, panels, settings and themes as you type.",
      },
      {
        id: "10-settings",
        title: "Adjust settings and appearance",
        image: "Settings panel",
        body:
          "The **" + SETTINGS + "** drawer shows each setting with its effective value and defining scope, global or per project. **Appearance** in the same drawer holds the theme and density choices.\n\nThe **" + CHAT + "** section includes **Send while busy** (`busySendMode`). <BusySendNote inline />",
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
          "While an agent works, messages you send join the chat queue; the composer shows the queued count and rows. Choose **" + STOP + "** to cancel the current turn: the queued messages stay and pause under **Queued · paused**. **" + SEND_QUEUED + "** sends them in order and **" + DISCARD + "** clears them. A message sent while paused joins the back of the queue, and on ACP v2 **" + SEND_NOW + "** sends the current draft ahead of the queue.",
      },
      {
        id: "13-multiple-conversations",
        title: "Run several chats at once",
        image: "Two chats in the " + CHATS + " view",
        body:
          "Choose **" + NEW_CHAT + "** to start another chat without closing the current one. Each chat keeps its own agent process, transcript and pending requests, and **" + CHATS + "** lists every open chat and flags any that need input. Selecting a card changes what the chat shows; the other chats keep running.",
      },
      {
        id: "14-history",
        title: "Reopen a saved session",
        image: "Session history reopened",
        body:
          "Expand an agent in the **" + AGENTS + "** list to load its saved sessions. Select a session to reopen it: an agent that advertises `session/load` or `session/resume` restores it in the chat and adds it to **" + CHATS + "**. If the session is gone or the agent cannot load it, the chat names the failure and keeps the recovery choices visible.",
      },
      {
        id: "15-earlier",
        title: "Find an earlier message and work with the chat",
        image: "Earlier messages",
        body:
          "The View menu (the eye) works with the whole chat. **" + SEARCH_EARLIER + "**, or <Kbd>Alt+R</Kbd>, finds what you sent in any chat of the project and puts it into the message box without sending it. **" + SAVE_MARKDOWN + "** downloads the conversation, and <Kbd>Alt+Up</Kbd> and <Kbd>Alt+Down</Kbd> go through your messages.\n\nSent messages are saved on the server for the search and can contain secrets; set **Saved messages** to **Off** in the settings to remove them. The menu of a **" + CHATS + "** card pins a chat to the top.",
      },
      {
        id: "16-all-projects",
        title: "See the agents of all projects",
        image: CHATS + " of two projects",
        body:
          "**" + CHATS + "** has a group for every project with an open chat, so you see what works and what waits, wherever you are. The bell in the header counts the requests of all projects. The **" + AGENTS + "** list is grouped the same way: unfold another project to see its agents and saved sessions.",
      },
      {
        id: "17-switch-project",
        title: "Go to another project",
        image: "The other project",
        body:
          "Select a chat of another project to go there. The header names the project, its directory and its git branch. The agents of the project you left keep working, and your unsent text waits for you. The project name in the header opens the **" + PROJECTS + "** drawer with all saved projects; <Kbd>Ctrl</Kbd>-click a chat to open it in a new tab instead.",
      },
      {
        id: "18-agent-management",
        title: "Manage agents and overrides",
        image: "Agent definitions drawer",
        body:
          "Open **" + AGENT_DEFINITIONS + "** in the header to see every agent definition with its scope: global or this project. Edit a definition's literal command, argument list, environment, protocol and `hiddenOptions`, or save a project override without changing the global file. Changing the command, arguments or environment asks for consent again on the next launch.",
      },
    ],
  },
  tui: {
    title: "Terminal client tutorial",
    description:
      "A step-by-step tour of the Schaltpult terminal client: open a project, start an agent, review its edits, answer its requests and reopen sessions.",
    intro:
      "This tour walks through a conversation with an Agent Client Protocol (ACP) agent in the terminal client. For installation, see [Getting started](/getting-started/#terminal-client).",
    outro:
      "The [Terminal client guide](/guides/tui/) lists every key and covers remote servers, subagents, forking, unsent text and the limitations.",
    steps: [
      {
        id: "01-project",
        title: "Start the client and open a project",
        image: "Project list",
        body:
          "From a checkout, run `npm run build:standalone` once, then `npm run start:tui`. A downloaded tarball needs no build: extract it and run `bin/schaltpult-tui`. The client joins the Schaltpult server that already runs on this computer, or starts its own.\n\nChoose a saved project, the current directory or another one with <Kbd>Up</Kbd>, <Kbd>Down</Kbd> and <Kbd>Enter</Kbd>, or click it. Everything in this tour works with the keyboard and with the mouse.",
      },
      {
        id: "02-new-chat",
        title: "Pick an agent",
        image: "Agents of the project",
        body:
          "Press <Kbd>F4</Kbd> and choose an agent. The keys are named in the last line, where you can also click them, and <Kbd>F1</Kbd> lists all of them. The **" + AGENTS + "** pane at the top left shows the same agents, with **" + CHATS + "** below it.",
      },
      {
        id: "03-consent",
        title: "Approve the first launch",
        image: "First-run consent",
        body:
          "Before an agent runs for the first time, the client shows its command, arguments, environment variable names and directory. Read them, then choose **Allow and start** to run the agent under your account and credentials.",
      },
      {
        id: "04-chat",
        title: "Send a prompt",
        image: "Chat turn",
        body:
          "Type a prompt and press <Kbd>Enter</Kbd>. <Kbd>Alt+Enter</Kbd> starts a new line. The plan, the tool calls and the Markdown answer stream into the transcript, which follows new text until you scroll up. <Kbd>End</Kbd> follows again.",
      },
      {
        id: "05-details",
        title: "Review tool calls and diffs",
        image: "Edit diff",
        body:
          "Tool calls and thoughts take one line each. Click one to open it, or press <Kbd>F6</Kbd> to show the details of all of them. File edits show their diff in place. Scroll with the wheel or <Kbd>PgUp</Kbd> and <Kbd>PgDn</Kbd>.",
      },
      {
        id: "06-permission",
        title: "Answer a permission request",
        image: "Permission request",
        body:
          "A request appears above the message box and never takes the keyboard from what you are typing. Press <Kbd>Tab</Kbd> to go to it, choose an answer and press <Kbd>Enter</Kbd>, or click the answer. The chat list and the last line flag every chat that needs your input; <Kbd>F7</Kbd> goes to the next one.",
      },
      {
        id: "07-queue",
        title: "Queue a message while the agent works",
        image: "Queued message",
        body:
          "While the agent works, <Kbd>Enter</Kbd> queues your message and it is sent when the turn ends. The queue is shown above the message box; **Queued messages** in the menu removes one or all. If the agent supports it, <Kbd>Alt+S</Kbd> sends the message into the running turn instead.",
      },
      {
        id: "08-stop",
        title: COMMAND_COPY["turn.stop"].help,
        image: "Stop the agent",
        body:
          "Press <Kbd>Esc</Kbd> twice to stop the agent. The first press only asks, so a stray <Kbd>Esc</Kbd> does not end a long run. Queued messages then wait: open **Queued messages** in the menu and choose **" + SEND_QUEUED + "** or **" + DISCARD + "**.",
      },
      {
        id: "09-mention",
        title: "Mention a project file",
        image: "File completion",
        body:
          "Type `@` and the start of a name to complete a path from the project root, one folder at a time. <Kbd>Tab</Kbd> takes the selected entry. A `/` at the start of the message lists the commands of the agent. To send a file itself, use **" + ATTACH_FILES_MENU + "** in the menu, or <Kbd>Ctrl+V</Kbd> for an image in the clipboard. Over SSH that needs a terminal with the kitty clipboard protocol (OSC 5522).",
      },
      {
        id: "10-menu",
        title: "Open the menu",
        image: "Menu",
        body:
          "<Kbd>F5</Kbd> opens everything else about the chat: the model and other options of the agent, automatic approval, attachments, renaming, saved sessions, project files and messages. <Kbd>Esc</Kbd> goes back one page.",
      },
      {
        id: "11-files",
        title: "Read project files",
        image: "Project file",
        body:
          "Choose **" + FILES + "** in the menu and open a file to read it with line numbers. When the server runs on this computer, <Kbd>e</Kbd> opens the file in `$VISUAL` or `$EDITOR`, and closing the editor brings you back.",
      },
      {
        id: "12-parallel",
        title: "Run a second chat",
        image: "Two chats",
        body:
          "Press <Kbd>F4</Kbd> again to start another chat; the first one keeps running. <Kbd>F2</Kbd> goes to the chat list, and a click opens a chat directly. Unsent text stays with its chat.",
      },
      {
        id: "13-earlier",
        title: "Find an earlier message",
        image: "Earlier messages",
        body:
          "Press <Kbd>Ctrl+R</Kbd> to search what you sent before, in any chat of the project. Type a part of it; <Kbd>Enter</Kbd> puts it into the message box without sending it. For a long message, <Kbd>Alt+E</Kbd> opens the box in your editor. <Kbd>Shift+Up</Kbd> and <Kbd>Shift+Down</Kbd> go through your messages in the transcript.\n\nThe server saves sent messages for the search, and they can contain secrets. **" + SERVER_SETTINGS + "** in the menu has **Saved messages** to turn that off and remove them. The menu also pins a chat to the top of the list and saves one as Markdown.",
      },
      {
        id: "14-history",
        title: "Reopen a saved session",
        image: "Saved sessions in the Agents pane",
        body:
          "Choose an agent in the **" + AGENTS + "** pane to list its saved sessions, then choose a session to reopen it. **" + NEW_CHAT + "** starts a fresh one. Agents that cannot list sessions say so in the pane.",
      },
      {
        id: "15-all-projects",
        title: "See the agents of all projects",
        image: "Chats of two projects",
        body:
          "To add a second project, press <Kbd>F3</Kbd>, choose **Add project…** and enter the full path of its directory. The client saves the project and goes to it. The chat list then has a header for every project with a running chat, and the **" + AGENTS + "** pane has one for every saved project. A chat that waits for your answer says so, in whatever project it is.",
      },
      {
        id: "16-switch-project",
        title: "Go to another project",
        image: "Project list below the first line",
        body:
          "Choose a chat of another project to go there, or press <Kbd>F7</Kbd> to go to the next chat that waits for you. The first line names the project, its git branch and its directory; click it or press <Kbd>F3</Kbd> for the list of projects. Agents keep working in the projects you leave, and unsent text stays with its chat.",
      },
      {
        id: "17-layout",
        title: "Arrange the screen",
        image: "Resized panes",
        body:
          "Drag the border beside the chat, or the one between **" + AGENTS + "** and **" + CHATS + "**, to resize the panes. A double click on a border restores the automatic size, and <Kbd>F8</Kbd> hides the " + AGENTS + " pane. The client remembers the layout.\n\nPress <Kbd>Ctrl+C</Kbd> twice to quit. A server that the client started ends with it, and the client says first how many running chats will stop. Chats on a server that it joined keep running, and you can continue them in the browser. The next start goes on in the same project and chat; `--choose` shows the project list instead.",
      },
    ],
  },
};
