import { spawn } from "node:child_process";
import { closeSync } from "node:fs";
import { join } from "node:path";
import { windowsBridgePath } from "../../src/processTree/windows.js";
import { spawnAgent } from "../../src/connection/spawn.js";

const role = process.argv[2];
if (role === "startup-host") {
  const helper = spawn(join(process.env.SystemRoot!, "System32/WindowsPowerShell/v1.0/powershell.exe"),
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", windowsBridgePath(), `acpgui-startup-${process.pid}`],
    { stdio: ["pipe", "ignore", "ignore"] });
  helper.once("spawn", () => process.send?.({ helper: helper.pid }));
  process.on("message", () => process.exit(0));
} else if (role === "host") {
  const agent = spawnAgent({ command: process.execPath, args: [__filename, "exited"] }, process.cwd(), { baseEnv: process.env });
  agent.child.stdin!.end();
  let text = "";
  agent.child.stdout!.on("data", (bytes: Buffer) => {
    text += bytes.toString("utf8");
    if (text.includes("\n")) {
      process.stdout.write(JSON.stringify({ ...JSON.parse(text), helper: agent.child.pid }) + "\n");
    }
  });
  process.on("message", () => process.exit(0));
} else if (role === "grandleaf") {
  process.on("SIGTERM", () => {});
  process.send?.({ pid: process.pid });
  process.disconnect?.();
  setInterval(() => {}, 1000);
} else if (role === "leaf") {
  process.on("SIGTERM", () => {});
  const grandchild = spawn(process.execPath, [__filename, "grandleaf"], {
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  grandchild.once("message", (message) => {
    process.send?.({ pid: process.pid, grandchild: (message as { pid: number }).pid });
    process.disconnect?.();
  });
  setInterval(() => {}, 1000);
} else if (role === "cooperative-leaf") {
  // No SIGTERM trap: default disposition, so a group TERM genuinely retires it.
  const grandchild = spawn(process.execPath, [__filename, "cooperative-grandleaf"], {
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  grandchild.once("message", (message) => {
    process.send?.({ pid: process.pid, grandchild: (message as { pid: number }).pid });
    process.disconnect?.();
  });
  setInterval(() => {}, 1000);
} else if (role === "cooperative-grandleaf") {
  process.send?.({ pid: process.pid });
  process.disconnect?.();
  setInterval(() => {}, 1000);
} else if (role === "cooperative" || role === "cooperative-exited") {
  // Root either keeps the tree alive or exits immediately, in both cases
  // leaving cooperative descendants as the only captured-group members.
  const leaf = spawn(process.execPath, [__filename, "cooperative-leaf"], {
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  leaf.once("message", (message) => {
    process.stdout.write(JSON.stringify(message) + "\n", () => {
      if (role === "cooperative-exited") process.exit(0);
    });
  });
  setInterval(() => {}, 1000);
} else {
  const leaf = spawn(process.execPath, [__filename, "leaf"], {
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  leaf.once("message", (message) => {
    if (role === "input-closed") closeSync(0);
    process.stdout.write(JSON.stringify(message) + "\n", () => {
      if (role === "exited") process.exit(0);
      if (role === "input-closed") setTimeout(() => process.stdout.write("final-output\n"), 300);
    });
  });
  setInterval(() => {}, 1000);
}
