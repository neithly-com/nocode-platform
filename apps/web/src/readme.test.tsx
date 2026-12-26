import "./styles.css";
import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { githubRepository, Readme, resolved } from "#src/components/readme";
import drizzle from "#src/components/readme-samples/drizzle-orm.md?raw";
import necord from "#src/components/readme-samples/necord.md?raw";
import oxfmt from "#src/components/readme-samples/oxfmt.md?raw";
import react from "#src/components/readme-samples/react.md?raw";
import zod from "#src/components/readme-samples/zod.md?raw";

import caddyfile from "../Caddyfile?raw";

const REPOSITORY = { owner: "acme", name: "tool" };

/** What a readme draws in the page: the element that holds it. */
async function drawn(source: string, repository = REPOSITORY) {
  const screen = await render(<Readme source={source} repository={repository} />);
  return screen.container.querySelector(".readme") as HTMLElement;
}

describe("the readme of a package", () => {
  it("draws the HTML and the references of a real readme, not their text (oxfmt)", async () => {
    const readme = await drawn(oxfmt);
    // What the page showed as plain text before.
    expect(readme.textContent).not.toContain('<p align="center">');
    expect(readme.textContent).not.toContain("<picture>");
    expect(readme.textContent).not.toContain("[license-badge]:");
    expect(readme.textContent).not.toContain("![MIT licensed]");
    // The logo, centred, and the badges by reference: images that link somewhere.
    expect(readme.querySelector('img[alt="Oxc logo"]')).not.toBeNull();
    const badge = readme.querySelector('img[alt="MIT licensed"]') as HTMLImageElement;
    expect(badge.src).toContain("img.shields.io/badge/license-MIT-blue.svg");
    expect(badge.closest("a")?.href).toBe("https://github.com/oxc-project/oxc/blob/main/LICENSE");
    expect(readme.querySelector("[align=center]")).not.toBeNull();
  });

  it("draws the other real readmes with their tables, code and lists (zod, react, drizzle-orm, necord)", async () => {
    for (const source of [zod, react, drizzle, necord]) {
      const readme = await drawn(source);
      // Outside the code, where a tag is what the readme shows.
      const prose = readme.cloneNode(true) as HTMLElement;
      prose.querySelectorAll("pre, code").forEach((code) => code.remove());
      expect(prose.textContent).not.toMatch(/<\/?(p|div|img|a|picture|br)\b/);
      expect(prose.textContent).not.toMatch(/^\[[^\]]+\]: https?:\/\//m);
      expect(readme.querySelectorAll("a").length).toBeGreaterThan(2);
    }
    const code = (await drawn(zod)).querySelector("pre code");
    expect(code).not.toBeNull();
  });

  it("colours code by its language, and draws tables and task lists", async () => {
    const readme = await drawn(
      [
        "```ts",
        "const total: number = 1; // one",
        "```",
        "",
        "| a | b |",
        "| - | - |",
        "| 1 | 2 |",
        "",
        "- [x] done",
        "- [ ] to do",
      ].join("\n"),
    );
    expect(readme.querySelector("pre code .hljs-keyword")).not.toBeNull();
    expect(readme.querySelector("pre code .hljs-comment")).not.toBeNull();
    expect(readme.querySelectorAll("table th")).toHaveLength(2);
    const boxes = [...readme.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
    expect(boxes.map((box) => [box.checked, box.disabled])).toEqual([
      [true, true],
      [false, true],
    ]);
  });

  it("follows the theme of the tool for <picture>, not the system's", async () => {
    const source = [
      "<picture>",
      '<source media="(prefers-color-scheme: dark)" srcset="https://x.test/dark.svg">',
      '<source media="(prefers-color-scheme: light)" srcset="https://x.test/light.svg">',
      '<img alt="Logo" src="https://x.test/default.svg">',
      "</picture>",
    ].join("\n");
    document.documentElement.classList.add("dark");
    const readme = await drawn(source);
    const logo = () => readme.querySelector("img") as HTMLImageElement;
    expect(logo().src).toBe("https://x.test/dark.svg");
    document.documentElement.classList.remove("dark");
    await expect.poll(() => logo().src).toBe("https://x.test/light.svg");
    document.documentElement.classList.add("dark");
  });

  it("resolves the relative paths against the repository, and loads images without a Referer", async () => {
    const readme = await drawn(
      '![logo](./docs/logo.png)\n\n[guide](docs/guide.md)\n\n<img src="a.png" alt="a">',
    );
    const [logo, a] = [...readme.querySelectorAll("img")];
    expect(logo!.src).toBe("https://raw.githubusercontent.com/acme/tool/HEAD/docs/logo.png");
    expect(a!.src).toBe("https://raw.githubusercontent.com/acme/tool/HEAD/a.png");
    for (const image of [logo!, a!]) {
      expect(image.referrerPolicy).toBe("no-referrer");
      expect(image.loading).toBe("lazy");
    }
    const link = readme.querySelector("a") as HTMLAnchorElement;
    expect(link.href).toBe("https://github.com/acme/tool/blob/HEAD/docs/guide.md");
    expect(link.rel).toContain("noopener");
    expect(link.target).toBe("_blank");
  });

  it("draws nothing that runs: no script, style, frame, form, handler, or address that is not http(s)", async () => {
    const readme = await drawn(
      [
        "<script>window.hacked = 1</script>",
        '<img src="https://x.test/a.png" onerror="window.hacked = 2" onload="window.hacked = 3" alt="a">',
        '<iframe src="https://evil.test"></iframe>',
        "<style>body { display: none }</style>",
        '<form action="https://evil.test"><input name="pw"><button>Go</button></form>',
        '<a href="javascript:window.hacked = 4" onclick="window.hacked = 5">js</a>',
        '<a href="data:text/html,<script>1</script>">data</a>',
        '<img src="data:image/svg+xml,<svg onload=alert(1)>" alt="d">',
        '<img src="http://insecure.test/a.png" alt="plain http">',
        '<svg onload="window.hacked = 6"><circle r="1"></circle></svg>',
        '<object data="https://evil.test"></object><embed src="https://evil.test">',
        '<div id="root" style="position: fixed" class="x">id</div>',
        '<meta http-equiv="refresh" content="0;url=https://evil.test"><base href="https://evil.test/">',
        "[md](javascript:window.hacked=7) ![md](javascript:1)",
      ].join("\n\n"),
    );
    expect((window as { hacked?: number }).hacked).toBeUndefined();
    expect(
      readme.querySelector("script, iframe, style, form, svg, object, embed, meta, base"),
    ).toBeNull();
    for (const element of readme.querySelectorAll("*")) {
      expect(element.getAttributeNames().filter((name) => name.startsWith("on"))).toEqual([]);
      expect(element.getAttribute("style")).toBeNull();
    }
    const links = [...readme.querySelectorAll("a")].map((link) => link.getAttribute("href"));
    expect(links.every((href) => href === null || /^https?:|^mailto:/.test(href))).toBe(true);
    for (const image of readme.querySelectorAll("img")) {
      expect(image.src.startsWith("https://")).toBe(true);
    }
    expect(document.getElementById("root")).toBeNull();
  });

  it("never shows an image at its natural size while it loads: it holds no room, and has the size the readme asks for from the start", async () => {
    const readme = await drawn(
      '<img src="https://invalid.invalid/banner.png" alt="Banner" width="600" height="120">',
    );
    const image = readme.querySelector("img");
    // Read at once, before the request has failed: still loading.
    expect(image?.getAttribute("width")).toBe("600");
    expect(image?.getAttribute("height")).toBe("120");
    expect(image?.className).toContain("absolute");
    expect(image?.className).toContain("opacity-0");
  });

  it("leaves no gap for an image that does not load: its text instead, and nothing for an image with none", async () => {
    const readme = await drawn(
      '<img src="https://invalid.invalid/a.png" alt="Build status" width="200" height="60">\n\n<img src="https://invalid.invalid/b.png">',
    );
    await expect.poll(() => readme.querySelector("img")).toBeNull();
    expect(readme.textContent).toContain("Build status");
    expect(readme.querySelector("span")?.textContent).toBe("Build status");
  });

  it("is not stopped by the policy the console is served with: it limits frames, never images", () => {
    const policies = [...caddyfile.matchAll(/Content-Security-Policy\s+"([^"]*)"/g)].map(
      (m) => m[1]!,
    );
    expect(policies.length).toBeGreaterThan(0);
    for (const policy of policies) {
      expect(policy).not.toMatch(/default-src|img-src/);
    }
  });

  it("takes the whole width of its page instead of leaving a gap on the right", async () => {
    const screen = await render(
      <div style={{ width: 1100 }}>
        <Readme source={"A paragraph.\n\nAnother one."} repository={REPOSITORY} />
      </div>,
    );
    const readme = screen.container.querySelector(".readme") as HTMLElement;
    expect(readme.getBoundingClientRect().width).toBeGreaterThan(1000);
  });

  it("reads the repository of a package, and resolves nothing it cannot place", () => {
    expect(githubRepository("git+https://github.com/oxc-project/oxc.git")).toEqual({
      owner: "oxc-project",
      name: "oxc",
    });
    expect(githubRepository("git@github.com:a/b.git")).toEqual({ owner: "a", name: "b" });
    expect(githubRepository("https://gitlab.com/a/b")).toBeUndefined();
    expect(githubRepository(null)).toBeUndefined();
    expect(resolved("a.png", "raw", undefined)).toBeUndefined();
    expect(resolved("//evil.test/a.png", "raw", REPOSITORY)).toBeUndefined();
    expect(resolved("#install", "blob", REPOSITORY)).toBeUndefined();
    expect(resolved("http://x.test/a", "blob", REPOSITORY)).toBe("http://x.test/a");
  });
});
