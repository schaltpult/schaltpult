// GET /api/devices and POST /api/devices/sign-out: who is signed in to the
// standalone server. Pure: no DOM, vscode or node imports.

import { fieldsOf } from "../util/guards.js";

export const DEVICES_PATH = "/api/devices";
export const DEVICE_SIGN_OUT_PATH = "/api/devices/sign-out";

export type SignedInDevice = {
  /** Names the sign-in; never its secret. */
  id: string;
  /** What the client called itself: text of any client. */
  userAgent: string;
  /** The terminal clients of the server's own computer, which share one sign-in. */
  local: boolean;
  /** The sign-in that asked. */
  current: boolean;
  connected: boolean;
  signedInAt: number;
  lastActiveAt: number;
};

export type SignedInDevicesBody = { devices: SignedInDevice[] };

export function parseSignedInDevices(body: unknown): SignedInDevice[] | undefined {
  const { devices } = fieldsOf(body);
  if (!Array.isArray(devices)) return undefined;
  return devices.flatMap((entry: unknown): SignedInDevice[] => {
    const { id, userAgent, local, current, connected, signedInAt, lastActiveAt } = fieldsOf(entry);
    if (typeof id !== "string" || typeof userAgent !== "string" || typeof signedInAt !== "number" || typeof lastActiveAt !== "number") return [];
    return [{ id, userAgent, local: local === true, current: current === true, connected: connected === true, signedInAt, lastActiveAt }];
  });
}
