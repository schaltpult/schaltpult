// "Signed-in devices" in the settings drawer: each sign-in with Sign out.

import { askSignedInDevices, type SignedInDevicesAnswer } from "../../client/signedInDevices.js";
import type { ClientHttp } from "../../client/ports.js";
import { deviceDetail, deviceName, signOutQuestion, SIGNED_IN_DEVICES_COPY as COPY } from "../../presentation/signedInDevicesView.js";
import { withEllipsis } from "../../presentation/commandCopy.js";
import { confirmDialog } from "../confirmDialog.js";
import { settingsSection } from "../settingsSection.js";

type SignedInDevicesList = {
  readonly element: HTMLElement;
  read(): void;
};

export function createSignedInDevicesList(http: ClientHttp): SignedInDevicesList {
  const { section: element, list } = settingsSection("settings-devices", COPY.title, { sectionClass: "settings-section", list: false });
  const about = document.createElement("p");
  about.className = "settings-description";
  about.textContent = COPY.about;
  const status = document.createElement("p");
  status.dataset.role = "devices-status";
  status.setAttribute("role", "status");
  status.tabIndex = -1;
  element.append(about, status, list);

  /** Only the answer to the newest request is shown. */
  let newest = 0;
  async function ask(signOutId?: string): Promise<void> {
    const request = ++newest;
    const answer = await askSignedInDevices(http, signOutId);
    if (request !== newest) return;
    show(answer, signOutId === undefined ? "" : COPY.signedOut);
  }

  function show(answer: SignedInDevicesAnswer | undefined, said: string): void {
    status.textContent = answer === undefined ? COPY.lost : answer.problem ?? said;
    // A failed request says nothing about who is signed in: keep the rows.
    if (answer === undefined || answer.problem !== undefined) return;
    const refocus = list.contains(document.activeElement);
    const now = Date.now();
    list.replaceChildren(...answer.devices.map(device => {
      const row = document.createElement("li");
      row.className = "settings-row permission-rule";
      row.dataset.role = "device";
      const name = deviceName(device);
      const title = document.createElement("strong");
      title.textContent = device.current ? `${name} (${COPY.current.toLowerCase()})` : name;
      // The whole text tells two similar browsers apart.
      if (device.userAgent !== "") title.title = device.userAgent;
      const detail = document.createElement("p");
      detail.className = "settings-hint";
      detail.textContent = deviceDetail(device, now);
      row.append(title, detail);
      if (device.local) {
        const why = document.createElement("p");
        why.className = "settings-hint";
        why.textContent = COPY.local;
        row.append(why);
        return row;
      }
      const signOut = document.createElement("button");
      signOut.type = "button";
      signOut.dataset.role = "device-sign-out";
      signOut.textContent = withEllipsis(COPY.signOut);
      signOut.setAttribute("aria-label", `${COPY.signOut}: ${title.textContent}`);
      signOut.addEventListener("click", () => {
        void confirmDialog(signOutQuestion(device)).then(yes => { if (yes) void ask(device.id); });
      });
      row.append(signOut);
      return row;
    }));
    // The focused button is gone: stay in the list.
    if (refocus) (list.querySelector<HTMLElement>("button") ?? status).focus();
  }

  return {
    element,
    read() {
      if (list.childElementCount === 0) status.textContent = COPY.loading;
      else status.textContent = "";
      void ask();
    },
  };
}
