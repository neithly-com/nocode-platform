import type { RateLimit } from "./define-route";

const SECONDS = { sec: 1, min: 60, hour: 3600, day: 86_400 } as const;

/** Requests per window, by caller address: `10/min`. */
export type Limit = `${number}/${keyof typeof SECONDS}`;

export function limitOf(limit: Limit): RateLimit {
  const [requests, window] = limit.split("/") as [string, keyof typeof SECONDS];
  if (!/^[1-9]\d*$/.test(requests) || !(window in SECONDS)) {
    throw new RangeError(`${limit} is not a limit: write it as 10/min (sec, min, hour or day)`);
  }
  return { requests: Number(requests), seconds: SECONDS[window] };
}
