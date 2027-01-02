// "Signed-in devices": who is signed in to this server, each with Sign out.

import type { SignedInDevicesAnswer } from "../client/signedInDevices.js";
import { withEllipsis } from "../presentation/commandCopy.js";
import { deviceDetail, deviceName, signOutQuestion, SIGNED_IN_DEVICES_COPY as COPY } from "../presentation/signedInDevicesView.js";
import type { MenuPage } from "./chatMenu.js";
import { answerNotice, choice, runPageRequest, words } from "./questions.js";
import { cleanLine } from "./sanitize.js";

type SignedInDevicesHost = {
  /** Read the devices, or sign one out. Undefined when the server does not answer. */
  ask(signOutId?: string): Promise<SignedInDevicesAnswer | undefined>;
  tell(text: string): void;
  refresh(): void;
  /** Close the open question. */
  close(): void;
};

export function signedInDevicesPage(host: SignedInDevicesHost): MenuPage {
  let answer: SignedInDevicesAnswer | undefined;
  const show = (next: SignedInDevicesAnswer | undefined, done?: string): void => answerNotice(host, next, value => {
    // A failed request says nothing about who is signed in: keep the rows.
    answer = value.problem === undefined ? value : { ...value, devices: answer?.devices ?? [] };
  }, done);
  runPageRequest(() => host.ask(), next => show(next));
  return {
    title: COPY.title,
    note: () => answer === undefined ? COPY.loading : answer.problem === undefined ? COPY.about : cleanLine(answer.problem),
    entries: () => (answer?.devices ?? []).map(device => {
      const name = deviceName(device);
      const shown = device.current ? `${name} (${COPY.current.toLowerCase()})` : name;
      const agent = device.userAgent === "" ? [] : [words(cleanLine(device.userAgent))];
      if (device.local) {
        return {
          id: `device:${device.id}`, label: shown, detail: deviceDetail(device, Date.now()),
          ask: () => () => ({ key: `device:${device.id}`, title: name, rows: [words(COPY.local), choice("OK", () => host.close())] }),
        };
      }
      const question = signOutQuestion(device);
      return {
        id: `device:${device.id}`, label: withEllipsis(`${COPY.signOut}: ${shown}`), detail: deviceDetail(device, Date.now()),
        ask: () => () => ({
          key: `device:${device.id}`, title: question.title,
          rows: [
            ...agent,
            ...question.paragraphs.map(text => words(text)),
            choice(COPY.keep, () => host.close()),
            choice(question.confirm, () => { host.close(); runPageRequest(() => host.ask(device.id), next => show(next, COPY.signedOut)); }),
          ],
        }),
      };
    }),
  };
}
