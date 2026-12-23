// The image in the desktop's clipboard, read with the desktop's own program.

import { execFile } from "node:child_process";
import { errorMessage } from "../util/errorMessage.js";

export type ClipboardProgram = { readonly command: string; readonly args: readonly string[] };

export function desktopClipboardProgram(env: NodeJS.ProcessEnv): ClipboardProgram {
  return env.WAYLAND_DISPLAY
    ? { command: "wl-paste", args: ["--no-newline", "--type", "image/png"] }
    : { command: "xclip", args: ["-selection", "clipboard", "-target", "image/png", "-out"] };
}

/** Undefined when the clipboard holds no image. An image above the limit comes
 * back cut, but longer than `maxBytes`, so that the caller can say so. */
export function readDesktopImage({ command, args }: ClipboardProgram, maxBytes: number, timeoutMs = 5000): Promise<Buffer | undefined> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { encoding: "buffer", maxBuffer: maxBytes + 1, timeout: timeoutMs }, (error, output) => {
      if (error === null) return resolve(output);
      if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" && output.length > maxBytes) return resolve(output);
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return reject(new Error(`${command} is not installed`));
      if (error.killed === true) return reject(new Error(`${command} gave no answer`));
      // Both programs end with a code when there is no image to give.
      if (typeof error.code === "number") return resolve(undefined);
      reject(new Error(errorMessage(error)));
    });
  });
}
