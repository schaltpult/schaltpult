// "Signed-in devices" in words, the same in the web app and the terminal client.

import { relativeTime } from "../util/format.js";
import type { SignedInDevice } from "../wire/signedInDevices.js";
import { COMMAND_COPY } from "./commandCopy.js";

export const SIGNED_IN_DEVICES_COPY = {
  title: COMMAND_COPY["panel.signedInDevices"].label,
  about: "Browsers and terminals that are signed in to this server. Names come from the devices themselves.",
  loading: "Loading the devices…",
  current: "This device",
  signOut: COMMAND_COPY["device.signOut"].label,
  keep: COMMAND_COPY["device.signOut"].cancel,
  signedOut: "The device is signed out.",
  lost: "The server did not answer.",
  oldServer: "This server is too old for it. Update the server.",
  failed: (status: number) => `The devices could not be read (${status}).`,
  /** Why the shared sign-in has no "Sign out". */
  local: "Terminal clients on the server's computer share one sign-in. They need no password, so signing them out would change nothing.",
} as const;

// The first match counts: Edge, Opera and Samsung Internet also say Chrome, and Chrome also says Safari.
const PROGRAMS: readonly (readonly [RegExp, string])[] = [
  [/schaltpult-tui/i, "Terminal client"],
  [/Edg(e|A|iOS)?\//, "Edge"],
  [/OPR\//, "Opera"],
  [/SamsungBrowser\//, "Samsung Internet"],
  [/Firefox\/|FxiOS\//, "Firefox"],
  [/Chrome\/|CriOS\//, "Chrome"],
  [/Safari\//, "Safari"],
];
const SYSTEMS: readonly (readonly [RegExp, string])[] = [
  [/Android/, "Android"],
  [/iPhone/, "iPhone"],
  [/iPad/, "iPad"],
  [/Windows/, "Windows"],
  [/CrOS/, "ChromeOS"],
  [/Mac OS X|Macintosh/, "macOS"],
  [/Linux/, "Linux"],
];
const match = (table: readonly (readonly [RegExp, string])[], text: string): string | undefined =>
  table.find(([pattern]) => pattern.test(text))?.[1];

export function deviceName(device: Pick<SignedInDevice, "userAgent" | "local">): string {
  if (device.local) return "Terminal clients on the server's computer";
  const program = match(PROGRAMS, device.userAgent) ?? "Unknown program";
  const system = match(SYSTEMS, device.userAgent);
  return system === undefined ? program : `${program} on ${system}`;
}

export function deviceDetail(device: SignedInDevice, now: number): string {
  const active = device.connected ? "Connected now" : `Last active ${relativeTime(device.lastActiveAt, now)}`;
  return `${active} · signed in ${relativeTime(device.signedInAt, now)}`;
}

export function signOutQuestion(device: SignedInDevice): { title: string; paragraphs: string[]; confirm: string } {
  return {
    title: COMMAND_COPY["device.signOut"].question({ name: deviceName(device) }),
    paragraphs: device.current
      ? ["You are using this device. To come back you need the username and password, or a new link from a terminal client."]
      : ["It loses its connection at once. Agents and chats go on.", "Whoever knows the password can sign in again. If the device is lost, set a new password too."],
    confirm: COMMAND_COPY["device.signOut"].confirm,
  };
}
