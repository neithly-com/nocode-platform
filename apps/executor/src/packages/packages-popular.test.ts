import { describe, expect, it, vi } from "vitest";

import { PackagesService } from "#src/packages/packages.service";
import type { PopularHit } from "#src/packages/registry";

const hit = (name: string): PopularHit => ({
  name,
  version: "1.0.0",
  description: null,
  publishedAt: null,
  weeklyDownloads: 1,
});

function service(lists: Record<string, PopularHit[]>) {
  const instance = new PackagesService({ NPM_REGISTRY: "https://registry.npmjs.org" } as never);
  const popular = vi.fn(async (framework: string) => lists[framework] ?? []);
  (instance as unknown as { registry: { popular: typeof popular } }).registry = { popular };
  return { instance, popular };
}

describe("the popular packages (docs/test-plan: npm packages)", () => {
  it("takes the lists in turn, keeps npm's order and a package of two lists once", async () => {
    const { instance } = service({
      nestjs: [hit("a"), hit("b"), hit("shared")],
      react: [hit("x"), hit("shared"), hit("y")],
    });
    const names = (await instance.popular(["nestjs", "react"])).map((found) => found.name);
    expect(names).toEqual(["a", "x", "b", "shared", "y"]);
  });

  it("asks npm once an hour for a framework, not at every call", async () => {
    vi.useFakeTimers();
    try {
      const { instance, popular } = service({ nestjs: [hit("a")] });
      await instance.popular(["nestjs"]);
      await instance.popular(["nestjs"]);
      expect(popular).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(3_600_001);
      await instance.popular(["nestjs"]);
      expect(popular).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the logo of a package (docs/test-plan: npm packages)", () => {
  function withLogo(registry: { repositoryOf: (name: string) => Promise<string | null> }) {
    const instance = new PackagesService({ NPM_REGISTRY: "https://registry.npmjs.org" } as never);
    const holder = instance as unknown as { registry: unknown; logos: unknown };
    holder.registry = registry;
    holder.logos = { of: async (address: string | null) => (address ? "data:image/png;x" : null) };
    return instance;
  }

  it("is the logo of the repository the package declares", async () => {
    const instance = withLogo({ repositoryOf: async () => "https://github.com/nestjs/config" });
    expect(await instance.logo("@nestjs/config")).toBe("data:image/png;x");
  });

  it("is null, not an error, when the registry cannot say", async () => {
    const instance = withLogo({
      repositoryOf: async () => {
        throw new Error("down");
      },
    });
    expect(await instance.logo("necord")).toBeNull();
  });
});
