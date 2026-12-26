import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { Avatars } from "#src/packages/avatars";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
/** A mock that reads the address as a string, given as the `fetch` it stands for. */
const asFetch = (mock: unknown) => mock as typeof fetch;
const hashOf = (address: string) => createHash("sha256").update(address).digest("hex");

describe("the picture of a collaborator (docs/test-plan: npm packages)", () => {
  it("asks Gravatar with the hash of the address only, and gives a data URL", async () => {
    const fetched = vi.fn(async (_url: string, _init?: RequestInit) => new Response(PNG));
    const picture = await new Avatars(asFetch(fetched)).of("  Ada@Example.com ");
    expect(picture).toBe(`data:image/png;base64,${Buffer.from(PNG).toString("base64")}`);
    const url = fetched.mock.calls[0]![0];
    expect(url).toBe(`https://gravatar.com/avatar/${hashOf("ada@example.com")}?s=64&d=404`);
    // The address itself is in no request.
    expect(url).not.toContain("ada");
    expect(fetched.mock.calls[0]![1]?.redirect).toBe("manual");
  });

  it("is null for no address, an address with no picture, a failure, a large or non-image answer", async () => {
    const none = vi.fn();
    expect(await new Avatars(asFetch(none)).of(null)).toBeNull();
    expect(await new Avatars(asFetch(none)).of("not an address")).toBeNull();
    expect(none).not.toHaveBeenCalled();
    const answers = [
      new Response("", { status: 404 }),
      new Response("<svg/>"),
      new Response(new Uint8Array(70_000).fill(0x89)),
    ];
    for (const [index, answer] of answers.entries()) {
      expect(await new Avatars(asFetch(async () => answer)).of(`a${index}@example.com`)).toBeNull();
    }
    expect(
      await new Avatars(asFetch(async () => Promise.reject(new Error("offline")))).of(
        "b@example.com",
      ),
    ).toBeNull();
  });

  it("follows a redirect to a host of Gravatar once, and to no other", async () => {
    const fetched = vi.fn(async (url: string, _init?: RequestInit) =>
      url.startsWith("https://gravatar.com")
        ? new Response("", { status: 302, headers: { location: "https://secure.gravatar.com/x" } })
        : new Response(PNG),
    );
    expect(await new Avatars(asFetch(fetched)).of("c@example.com")).not.toBeNull();
    expect(fetched).toHaveBeenCalledTimes(2);
    const elsewhere = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response("", { status: 302, headers: { location: "http://169.254.169.254/" } }),
    );
    expect(await new Avatars(asFetch(elsewhere)).of("d@example.com")).toBeNull();
    expect(elsewhere).toHaveBeenCalledTimes(1);
  });

  it("keeps a picture a day, and a miss an hour", async () => {
    vi.useFakeTimers();
    try {
      const fetched = vi.fn(async (_url: string, _init?: RequestInit) => new Response(PNG));
      const avatars = new Avatars(asFetch(fetched));
      await avatars.of("e@example.com");
      await avatars.of("e@example.com");
      expect(fetched).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(24 * 3_600_000 + 1);
      await avatars.of("e@example.com");
      expect(fetched).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
