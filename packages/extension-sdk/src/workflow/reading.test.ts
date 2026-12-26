import { describe, expect, it } from "vitest";

import { cronOfEvery, stepKey } from "./reading";

describe("the key of a step", () => {
  it.each([
    ["Send the receipt", "send-the-receipt"],
    ["Envoyer le reçu n° 2", "envoyer-le-recu-n-2"],
    ["  Done!  ", "done"],
    ["発送", ""],
  ])("%s is %s", (name, key) => expect(stepKey(name)).toBe(key));
});

describe("the time a workflow starts at", () => {
  it.each([
    ["minute", "* * * * *"],
    ["5 minutes", "*/5 * * * *"],
    ["30 minutes", "*/30 * * * *"],
    ["hour", "0 * * * *"],
    ["day at 8:00", "0 8 * * *"],
    ["day at 08:05", "5 8 * * *"],
    ["day at 23:59", "59 23 * * *"],
    ["sunday at 0:00", "0 0 * * 0"],
    ["monday at 8:30", "30 8 * * 1"],
    ["month on 1 at 8:00", "0 8 1 * *"],
    ["month on 31 at 8:00", "0 8 31 * *"],
  ])("%s", (every, cron) => expect(cronOfEvery(every)).toBe(cron));

  it.each([
    "7 minutes",
    "60 minutes",
    "1 minutes",
    "0 minutes",
    "day",
    "day at 24:00",
    "day at 8:60",
    "day at 8:5",
    "Monday at 8:00",
    "month on 0 at 8:00",
    "month on 32 at 8:00",
    " hour",
    "0 8 * * *",
  ])("%s is refused", (every) => expect(cronOfEvery(every)).toBeUndefined());
});
