/**
 * What the text of a workflow is worth to the engine: the tool reads it with these as it builds an
 * extension, and the application as it runs one (ADR 0097).
 */

/** The key a step is known by, from its displayed name: `Send the receipt` is `send-the-receipt`. */
export const stepKey = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** Cron counts them from Sunday. */
const WEEKDAYS = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
] as const;
export type Weekday = (typeof WEEKDAYS)[number];

const TIME = String.raw`([01]?\d|2[0-3]):([0-5]\d)`;
const DAILY = new RegExp(`^day at ${TIME}$`);
const WEEKLY = new RegExp(`^(${WEEKDAYS.join("|")}) at ${TIME}$`);
const MONTHLY = new RegExp(`^month on ([1-9]|[12]\\d|3[01]) at ${TIME}$`);

/**
 * The cron expression of `every` (ADR 0077): `day at 8:00` is `0 8 * * *`. None when it is not one of
 * those a workflow may say: a number of minutes that does not divide the hour would leave an
 * uneven gap at the end of each.
 */
export function cronOfEvery(every: string): string | undefined {
  if (every === "minute") return "* * * * *";
  if (every === "hour") return "0 * * * *";
  const minutes = Number(/^([1-9]\d?) minutes$/.exec(every)?.[1]);
  if (minutes > 1 && minutes < 60 && 60 % minutes === 0) return `*/${minutes} * * * *`;
  const at = (hour?: string, minute?: string) => `${Number(minute)} ${Number(hour)}`;
  const daily = DAILY.exec(every);
  if (daily) return `${at(daily[1], daily[2])} * * *`;
  const weekly = WEEKLY.exec(every);
  if (weekly) {
    return `${at(weekly[2], weekly[3])} * * ${WEEKDAYS.indexOf(weekly[1] as Weekday)}`;
  }
  const monthly = MONTHLY.exec(every);
  return monthly ? `${at(monthly[2], monthly[3])} ${monthly[1]} * *` : undefined;
}
