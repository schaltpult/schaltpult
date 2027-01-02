// The requests behind "Signed-in devices", the same for the web app and the
// terminal client.

import { SIGNED_IN_DEVICES_COPY as COPY } from "../presentation/signedInDevicesView.js";
import { DEVICE_SIGN_OUT_PATH, DEVICES_PATH, parseSignedInDevices, type SignedInDevice } from "../wire/signedInDevices.js";
import type { ClientHttp } from "./ports.js";

const TIMEOUT_MS = 15_000;

export type SignedInDevicesAnswer = { readonly devices: readonly SignedInDevice[]; readonly problem?: string };

/** Read the devices, or sign one out and read the rest. Undefined when the server does not answer. */
export async function askSignedInDevices(http: ClientHttp, signOutId?: string): Promise<SignedInDevicesAnswer | undefined> {
  try {
    const response = signOutId === undefined
      ? await http(DEVICES_PATH, { timeoutMs: TIMEOUT_MS })
      : await http(DEVICE_SIGN_OUT_PATH, { method: "POST", json: { id: signOutId }, timeoutMs: TIMEOUT_MS });
    const devices = response.ok ? parseSignedInDevices(await response.json().catch(() => undefined)) : undefined;
    if (devices !== undefined) return { devices };
    return { devices: [], problem: response.status === 404 ? COPY.oldServer : COPY.failed(response.status) };
  } catch {
    return undefined;
  }
}
