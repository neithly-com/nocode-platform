import { afterEach, describe, expect, it, vi } from "vitest";

import { InvalidRequest } from "#src/names";
import { PackagesService } from "#src/packages/packages.service";

const service = (registry = "https://registry.npmjs.org") =>
  new PackagesService({ NPM_REGISTRY: registry } as never);

afterEach(() => vi.unstubAllGlobals());

describe("the downloads of each day (docs/test-plan: npm packages)", () => {
  it("reads the last month of the public service, one entry per day", async () => {
    const fetched = vi.fn(async (_url: string) =>
      Response.json({
        downloads: [
          { day: "2026-12-01", downloads: 10 },
          { day: "2026-12-02", downloads: 12 },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetched);
    expect(await service().dailyDownloads("@nestjs/core")).toEqual([
      { day: "2026-12-01", downloads: 10 },
      { day: "2026-12-02", downloads: 12 },
    ]);
    expect(fetched.mock.calls[0]?.[0]).toBe(
      "https://api.npmjs.org/downloads/range/last-month/@nestjs%2Fcore",
    );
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
      const fetched = vi.fn(async (_url: string) =>
        Response.json({ downloads: [{ day: "2026-12-01", downloads: 1 }] }),
      );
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
