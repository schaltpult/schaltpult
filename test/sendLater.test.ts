// "Send later" in words and times, in the computer's own time zone.

import assert from "node:assert/strict";
import { atTime, inAmount, momentText, parseWhen, scheduledText, SEND_LATER_COPY } from "../src/presentation/sendLater.js";

const NOW = new Date(2027, 0, 31, 14, 5, 30).getTime();
const at = (day: number, hours: number, minutes: number): number => new Date(2027, 0, day, hours, minutes).getTime();

describe("send later: times", () => {
  it("turns an amount or a time of today or tomorrow into an instant", () => {
    assert.deepEqual(inAmount(NOW, "20", "minutes"), { at: NOW + 20 * 60_000 });
    assert.deepEqual(inAmount(NOW, "2", "hours"), { at: NOW + 2 * 3_600_000 });
    assert.deepEqual(atTime(NOW, "today", "18:30"), { at: at(31, 18, 30) });
    assert.deepEqual(atTime(NOW, "tomorrow", "8:00"), { at: at(32, 8, 0) }, "over the end of the month");
  });

  it("refuses what is no time, and a time that has passed", () => {
    for (const amount of ["", "0", "-3", "1.5", "1000", "x"]) assert.deepEqual(inAmount(NOW, amount, "minutes"), { problem: SEND_LATER_COPY.badAmount }, amount);
    for (const time of ["", "24:00", "8:60", "noon"]) assert.deepEqual(atTime(NOW, "today", time), { problem: SEND_LATER_COPY.badTime }, time);
    assert.deepEqual(atTime(NOW, "today", "14:05"), { problem: SEND_LATER_COPY.passed });
  });

  it("reads one line of text", () => {
    for (const [text, expected] of [
      ["20m", NOW + 20 * 60_000], ["in 20 minutes", NOW + 20 * 60_000], [" 2H ", NOW + 2 * 3_600_000],
      ["18:30", at(31, 18, 30)], ["today at 18.30", at(31, 18, 30)], ["tomorrow 8:00", at(32, 8, 0)],
    ] as const) assert.deepEqual(parseWhen(NOW, text), { at: expected }, text);
    for (const text of ["", "20", "later", "18:30 please"]) assert.deepEqual(parseWhen(NOW, text), { problem: SEND_LATER_COPY.example }, text);
  });

  it("says when, and why a message was not sent", () => {
    assert.equal(momentText(at(31, 18, 30), NOW), "today at 18:30");
    assert.equal(momentText(at(32, 8, 0), NOW), "tomorrow at 08:00");
    assert.equal(momentText(at(29, 8, 0), NOW), "on 2027-01-29 at 08:00");
    assert.equal(scheduledText({ sendAt: at(31, 18, 30) }, NOW), "Sends today at 18:30");
    assert.match(scheduledText({ sendAt: at(31, 13, 0), held: "late" }, NOW), /^Not sent\. The time has passed: today at 13:00/);
    assert.match(scheduledText({ sendAt: at(31, 18, 30), held: "restart" }, NOW), /^Not sent after the restart/);
  });
});
