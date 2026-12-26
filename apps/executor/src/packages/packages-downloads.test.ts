import { afterEach, describe, expect, it, vi } from "vitest";

import { InvalidRequest } from "#src/names";
import { PackagesService, weeksOf } from "#src/packages/packages.service";

const service = (registry = "https://registry.npmjs.org") =>
  new PackagesService({ NPM_REGISTRY: registry } as never);

afterEach(() => vi.unstubAllGlobals());

/** `count` days from 2026-12-01, each with its own number of downloads. */
const days = (count: number, downloads = (index: number) => index + 1) =>
  Array.from({ length: count }, (_, index) => ({
    day: new Date(Date.UTC(2026, 11, 1 + index)).toISOString().slice(0, 10),
    downloads: downloads(index),
  }));

describe("the downloads of each week (docs/test-plan: npm packages)", () => {
  it("reads the last year of the public service, one entry per week", async () => {
    const fetched = vi.fn(async (_url: string) => Response.json({ downloads: days(14) }));
    vi.stubGlobal("fetch", fetched);
    expect(await service().dailyDownloads("@nestjs/core")).toEqual([
      { from: "2026-12-01", to: "2026-12-07", downloads: 28 },
      { from: "2026-12-08", to: "2026-12-14", downloads: 77 },
    ]);
    expect(fetched.mock.calls[0]?.[0]).toBe(
      "https://api.npmjs.org/downloads/range/last-year/@nestjs%2Fcore",
    );
  });

  it("cuts the weeks from the latest day, keeps 52 of them, and leaves a part of a week out", () => {
    const weeks = weeksOf(days(3 + 53 * 7, () => 1));
    expect(weeks).toHaveLength(52);
    // The last week ends on the last day npm counted.
    expect(weeks.at(-1)).toEqual({ from: "2027-12-03", to: "2027-12-09", downloads: 7 });
    expect(weeksOf(days(6))).toEqual([]);
  });

  it("says nothing instead of failing when npm does not answer or answers badly", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("down", { status: 503 })),
    );
    expect(await service().dailyDownloads("necord")).toBeNull();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ downloads: "none" })),
    );
    expect(await service().dailyDownloads("necord")).toBeNull();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new Error("offline"))),
    );
    expect(await service().dailyDownloads("necord")).toBeNull();
  });

  it("asks nothing of npm for a private registry, and refuses a name that is not a package", async () => {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    expect(await service("https://npm.example.com").dailyDownloads("necord")).toBeNull();
    await expect(service().dailyDownloads("../etc/passwd")).rejects.toBeInstanceOf(InvalidRequest);
    expect(fetched).not.toHaveBeenCalled();
  });

  it("asks npm once an hour for a package, and not at all for a page opened again", async () => {
    vi.useFakeTimers();
    try {
      const fetched = vi.fn(async (_url: string) => Response.json({ downloads: days(7) }));
      vi.stubGlobal("fetch", fetched);
      const instance = service();
      await instance.dailyDownloads("necord");
      await instance.dailyDownloads("necord");
      expect(fetched).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(3_600_001);
      await instance.dailyDownloads("necord");
      expect(fetched).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not read a too large answer, and does not follow a redirect", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("x".repeat(200_000), { status: 200 })),
    );
    expect(await service().dailyDownloads("necord")).toBeNull();
    const fetched = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response("", { status: 302, headers: { location: "http://169.254.169.254/" } }),
    );
    vi.stubGlobal("fetch", fetched);
    expect(await service().dailyDownloads("other")).toBeNull();
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(fetched.mock.calls[0]?.[1]?.redirect).toBe("manual");
  });
});
