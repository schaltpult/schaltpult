// v2 display terminals inside a tool row. Split from toolRow.ts unchanged.

import { SHARED_TERMS } from "../presentation/commandCopy.js";
import { icon, type IconName } from "./icons.js";
import { h } from "./dom.js";
import { isPlainObject } from "../util/guards.js";
import { mapValid } from "../util/mapValid.js";
import type { ToolRowItem } from "./toolRowTypes.js";

// --- v2 display terminals ---------------------------------------------

/** Structural view of a host-built `ToolTerminalView` (agent data never
 *  reaches the renderer unvalidated; every field is re-checked here). */
type TerminalView = {
  terminalId: string;
  command?: string;
  cwd?: string;
  text: string;
  truncated: boolean;
  status: "running" | "exited";
  statusLabel: string;
  exitCode?: number;
  signal?: string;
  canCancel: boolean;
};

export function terminalViews(item: ToolRowItem): TerminalView[] {
  return mapValid(item.terminals, (raw) => {
    if (!isPlainObject(raw)) return undefined;
    const view = raw;
    if (typeof view.terminalId !== "string" || view.terminalId.length === 0) return undefined;
    return {
      terminalId: view.terminalId,
      ...(typeof view.command === "string" ? { command: view.command } : {}),
      ...(typeof view.cwd === "string" ? { cwd: view.cwd } : {}),
      text: typeof view.text === "string" ? view.text : "",
      truncated: view.truncated === true,
      status: view.status === "exited" ? "exited" : "running",
      statusLabel: typeof view.statusLabel === "string" ? view.statusLabel : "",
      ...(typeof view.exitCode === "number" ? { exitCode: view.exitCode } : {}),
      ...(typeof view.signal === "string" ? { signal: view.signal } : {}),
      canCancel: view.canCancel === true,
    };
  });
}

export interface TerminalBlockHandle {
  root: HTMLElement;
  update(view: TerminalView): void;
}

/** One display terminal inside its tool row: command, cwd, sanitized
 *  transcript, status and the opt-in Stop control. Text only (INV-C). */
export function mountTerminalBlock(view: TerminalView, emit: () => void): TerminalBlockHandle {
  const root = h("div", "tool-terminal");
  root.dataset.terminalId = view.terminalId;
  const head = h("div", "tool-terminal-head");
  const command = h("span", "mono tool-terminal-command");
  const cwd = h("span", "mono tool-terminal-cwd");
  const status = h("span", "tool-terminal-status");
  /** Mounted only while advertised, so no disabled/hidden control lingers. */
  let stop: HTMLButtonElement | null = null;
  head.append(command, cwd, status);
  const truncated = h("div", "tool-terminal-truncated");
  truncated.textContent = "Earlier output truncated.";
  truncated.hidden = true;
  const output = h("pre", "raw-detail tool-terminal-output");
  output.setAttribute("aria-label", "Terminal output");
  root.append(head, truncated, output);

  let statusKey = "";
  let truncatedShown = false;
  let outputText = "";
  /** The reader is at the end; who scrolled back to read stays there. */
  let following = true;
  output.addEventListener("scroll", () => {
    if (output.clientHeight > 0) following = output.scrollHeight - output.scrollTop - output.clientHeight < 8;
  });
  const update = (next: TerminalView): void => {
    if (next.command !== undefined) {
      command.textContent = `$ ${next.command}`;
      command.hidden = false;
    } else {
      command.hidden = true;
    }
    if (next.cwd !== undefined) {
      cwd.textContent = next.cwd;
      cwd.hidden = false;
    } else {
      cwd.hidden = true;
    }
    const key = `${next.status}|${next.statusLabel}`;
    if (key !== statusKey) {
      statusKey = key;
      status.dataset.state = next.status;
      status.textContent = "";
      const iconName: IconName = next.status === "running"
        ? "terminal"
        : next.exitCode === 0 && next.signal === undefined ? "check" : "circle-x";
      status.append(icon(iconName, 12), document.createTextNode(next.statusLabel));
    }
    if (next.canCancel && stop === null) {
      stop = h("button", "tool-cancel-item");
      stop.type = "button";
      stop.setAttribute("aria-label", SHARED_TERMS.stopAria.terminal);
      stop.textContent = SHARED_TERMS.stop;
      stop.addEventListener("click", emit);
      head.appendChild(stop);
    } else if (!next.canCancel && stop !== null) {
      stop.remove();
      stop = null;
    }
    if (truncatedShown !== next.truncated) {
      truncatedShown = next.truncated;
      truncated.hidden = !next.truncated;
    }
    if (outputText !== next.text) {
      outputText = next.text;
      output.textContent = next.text;
    }
    if (next.status === "running" && following) {
      // Follow the tail while the command runs; an exited transcript keeps
      // the reader's own scroll position.
      output.scrollTop = output.scrollHeight;
    }
  };
  update(view);
  return { root, update };
}
