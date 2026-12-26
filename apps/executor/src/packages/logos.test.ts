import { afterEach, describe, expect, it, vi } from "vitest";

import { githubRepositoryOf, Logos } from "#src/packages/logos";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

type Answer = Response | Error;

/** A GitHub that answers by address, and records what it was asked. */
function github(answers: Record<string, Answer>) {
  const asked: string[] = [];
  const fetchImpl = vi.fn(async (url: string) => {
    const text = url;
    asked.push(text);
    const found = Object.entries(answers).find(([start]) => text.startsWith(start));
    if (!found) return new Response("", { status: 404 });
    if (found[1] instanceof Error) throw found[1];
    return found[1].clone();
  });
  return { logos: new Logos(fetchImpl as unknown as typeof fetch), asked, fetchImpl };
}

const repoAnswer = (avatar: unknown) =>
  new Response(JSON.stringify({ owner: { avatar_url: avatar } }), { status: 200 });
const AVATAR = "https://avatars.githubusercontent.com/u/28507035?v=4";

afterEach(() => vi.useRealTimers());

describe("the logo of a package (docs/test-plan: npm packages, dependency down and security)", () => {
  it("reads the owner and repository of a GitHub address, and nothing else", () => {
    expect(githubRepositoryOf("https://github.com/nestjs/config")).toEqual({
      owner: "nestjs",
      repo: "config",
    });
    expect(
      githubRepositoryOf("https://github.com/facebook/react/tree/main/packages/react"),
    ).toEqual({ owner: "facebook", repo: "react" });
    expect(githubRepositoryOf("https://gitlab.com/a/b")).toBeNull();
    expect(githubRepositoryOf("https://github.com.evil.test/a/b")).toBeNull();
    expect(githubRepositoryOf("https://github.com/only-owner")).toBeNull();
    // Dots alone would climb out of /repos/ in the request.
    expect(githubRepositoryOf("https://github.com/../emojis")).toBeNull();
    expect(githubRepositoryOf("https://github.com/a/..")).toBeNull();
    expect(githubRepositoryOf("https://github.com/./b")).toBeNull();
    expect(githubRepositoryOf(null)).toBeNull();
  });

  it("gives the avatar of the owner of the repository as a data URL", async () => {
    const { logos, asked } = github({
      "https://api.github.com/repos/nestjs/config": repoAnswer(AVATAR),
      "https://avatars.githubusercontent.com/u/28507035": new Response(PNG, { status: 200 }),
    });
    const logo = await logos.of("https://github.com/nestjs/config");
    expect(logo).toBe(`data:image/png;base64,${Buffer.from(PNG).toString("base64")}`);
    // The avatar is asked by the id of the account, small, never by the name (a name can give a
    // placeholder for an organisation).
    expect(asked).toEqual([
      "https://api.github.com/repos/nestjs/config",
      "https://avatars.githubusercontent.com/u/28507035?s=64",
    ]);
  });

  it("has no logo for a package without a GitHub repository, and asks no one", async () => {
    const { logos, fetchImpl } = github({});
    expect(await logos.of("https://example.com/a/b")).toBeNull();
    expect(await logos.of(null)).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("asks one avatar of GitHub only: no other host, no other form of address", async () => {
    for (const avatar of [
      "https://evil.test/u/1",
      "https://avatars.githubusercontent.com.evil.test/u/1",
      "http://avatars.githubusercontent.com/u/1",
      "https://avatars.githubusercontent.com/../etc?x=1",
      "https://avatars.githubusercontent.com/nestjs",
      42,
    ]) {
      const { logos, asked } = github({ "https://api.github.com/repos/a/b": repoAnswer(avatar) });
      expect(await logos.of("https://github.com/a/b")).toBeNull();
      expect(asked).toEqual(["https://api.github.com/repos/a/b"]);
    }
  });

  it("gives nothing that is not a small PNG or JPEG", async () => {
    const answers = (picture: Response) => ({
      "https://api.github.com/repos/a/b": repoAnswer(AVATAR),
      "https://avatars.githubusercontent.com/u/": picture,
    });
    const html = new Response("<svg onload=alert(1)>", { status: 200 });
    expect(await github(answers(html)).logos.of("https://github.com/a/b")).toBeNull();
    const big = new Response(new Uint8Array(70 * 1024).fill(0x89), { status: 200 });
    expect(await github(answers(big)).logos.of("https://github.com/a/b")).toBeNull();
    const jpeg = new Response(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]), { status: 200 });
    expect(await github(answers(jpeg)).logos.of("https://github.com/a/b")).toMatch(
      /^data:image\/jpeg;base64,/,
    );
  });

  it("is a missing logo, never an error, when GitHub is down, busy or redirects", async () => {
    for (const first of [
      new Error("ECONNREFUSED"),
      new Response("", { status: 403 }),
      new Response("", { status: 302, headers: { location: "http://169.254.169.254/" } }),
    ]) {
      const { logos } = github({ "https://api.github.com/repos/a/b": first });
      expect(await logos.of("https://github.com/a/b")).toBeNull();
    }
  });

  it("asks once for rows that share a repository, keeps a logo a day and a miss an hour", async () => {
    vi.useFakeTimers();
    const hit = github({
      "https://api.github.com/repos/a/b": repoAnswer(AVATAR),
      "https://avatars.githubusercontent.com/u/": new Response(PNG, { status: 200 }),
    });
    await Promise.all([
      hit.logos.of("https://github.com/a/b"),
      hit.logos.of("https://github.com/A/B"),
    ]);
    expect(hit.fetchImpl).toHaveBeenCalledTimes(2);
    await hit.logos.of("https://github.com/a/b");
    vi.advanceTimersByTime(23 * 3_600_000);
    await hit.logos.of("https://github.com/a/b");
    expect(hit.fetchImpl).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(2 * 3_600_000);
    await hit.logos.of("https://github.com/a/b");
    expect(hit.fetchImpl).toHaveBeenCalledTimes(4);

    const miss = github({ "https://api.github.com/repos/a/b": new Response("", { status: 403 }) });
    await miss.logos.of("https://github.com/a/b");
    await miss.logos.of("https://github.com/a/b");
    expect(miss.fetchImpl).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(3_600_001);
    await miss.logos.of("https://github.com/a/b");
    expect(miss.fetchImpl).toHaveBeenCalledTimes(2);
  });
});
