import { describe, expect, it } from "vitest";

import { imageProblems, readImage, servableImage, svgProblem } from "./images";

const bytes = (text: string) => new TextEncoder().encode(text);
const svg = (inside = "", attributes = 'viewBox="0 0 64 64"') =>
  `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${inside}<rect width="64" height="64"/></svg>`;

/** A PNG header of a given size: signature, IHDR length and name, width, height. */
const png = (width: number, height: number) => {
  const out = new Uint8Array(33);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(out.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return out;
};
const jpeg = (width: number, height: number) => {
  const out = new Uint8Array(20);
  out.set([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8]);
  const view = new DataView(out.buffer);
  view.setUint16(13, height);
  view.setUint16(15, width);
  return out;
};
const webp = (width: number, height: number) => {
  const out = new Uint8Array(30);
  out.set(bytes("RIFF"), 0);
  out.set(bytes("WEBP"), 8);
  out.set(bytes("VP8X"), 12);
  const set = (at: number, value: number) => {
    out[at] = value & 255;
    out[at + 1] = (value >> 8) & 255;
    out[at + 2] = (value >> 16) & 255;
  };
  set(24, width - 1);
  set(27, height - 1);
  return out;
};

describe("reading the images of an extension (R: icons and banners)", () => {
  it("tells the format and the size by the first bytes, not by the name", () => {
    expect(readImage(png(256, 256))).toMatchObject({
      format: "png",
      width: 256,
      height: 256,
    });
    expect(readImage(jpeg(1280, 320))).toMatchObject({
      format: "jpeg",
      width: 1280,
      height: 320,
    });
    expect(readImage(webp(1280, 320))).toMatchObject({
      format: "webp",
      width: 1280,
      height: 320,
    });
    expect(readImage(bytes(svg()))).toMatchObject({
      format: "svg",
      width: 64,
      height: 64,
    });
    expect(readImage(bytes("GIF89a......................."))).toBeUndefined();
    expect(readImage(bytes("<html><svg viewBox='0 0 1 1'></svg></html>"))).toBeUndefined();
  });

  it("takes the size of a SVG from its viewBox, else from its width and height", () => {
    expect(readImage(bytes(svg("", 'width="48" height="48"')))).toMatchObject({
      width: 48,
    });
    expect(readImage(bytes(svg("", 'width="100%" height="100%"')))?.width).toBeUndefined();
  });

  it("accepts an icon that is a square SVG or a 256 px PNG, and nothing else", () => {
    expect(imageProblems("i.svg", "icon", readImage(bytes(svg())))).toEqual([]);
    expect(imageProblems("i.png", "icon", readImage(png(256, 256)))).toEqual([]);
    expect(imageProblems("i.png", "icon", readImage(png(128, 128)))).toEqual([
      "i.png: the icon is 128 × 128, and should be 256 × 256",
    ]);
    expect(imageProblems("i.jpg", "icon", readImage(jpeg(256, 256)))).toEqual([
      "i.jpg: the icon is a JPEG, and should be SVG or PNG",
    ]);
    expect(
      imageProblems("i.svg", "icon", readImage(bytes(svg("", 'viewBox="0 0 64 32"')))),
    ).toEqual(["i.svg: the icon is 64 × 32, and should be square"]);
    expect(imageProblems("i.svg", "icon", readImage(bytes(svg("", ""))))).toEqual([
      "i.svg: the icon needs a viewBox, or a width and a height",
    ]);
  });

  it("accepts a banner of 1280 × 320 in PNG, JPEG or WebP, and not a SVG", () => {
    for (const image of [png(1280, 320), jpeg(1280, 320), webp(1280, 320)]) {
      expect(imageProblems("b", "banner", readImage(image))).toEqual([]);
    }
    expect(
      imageProblems("b.svg", "banner", readImage(bytes(svg("", 'viewBox="0 0 1280 320"')))),
    ).toEqual(["b.svg: the banner is a SVG, and should be PNG, JPEG or WebP"]);
    expect(imageProblems("b.png", "banner", readImage(png(1600, 320)))).toEqual([
      "b.png: the banner is 1600 × 320, and should be 1280 × 320",
    ]);
  });

  it("refuses an icon over 100 KB and a banner over 500 KB, at the bounds", () => {
    const heavy = (
      size: number,
      make: (w: number, h: number) => Uint8Array,
      w: number,
      h: number,
    ) => {
      const out = new Uint8Array(size);
      out.set(make(w, h));
      return out;
    };
    expect(imageProblems("i", "icon", readImage(heavy(100 * 1024, png, 256, 256)))).toEqual([]);
    expect(imageProblems("i", "icon", readImage(heavy(100 * 1024 + 1, png, 256, 256)))).toEqual([
      "i: the icon weighs 101 KB, and should be at most 100 KB",
    ]);
    expect(imageProblems("b", "banner", readImage(heavy(500 * 1024, jpeg, 1280, 320)))).toEqual([]);
    expect(imageProblems("b", "banner", readImage(heavy(500 * 1024 + 1, jpeg, 1280, 320)))).toEqual(
      ["b: the banner weighs 501 KB, and should be at most 500 KB"],
    );
  });
});

describe("the SVG of an author nobody knows (security)", () => {
  const refused: [string, string][] = [
    ["a script", "<script>alert(1)</script>"],
    ["a script in capitals", "<SCRIPT >alert(1)</SCRIPT>"],
    ["a foreignObject", "<foreignObject><div/></foreignObject>"],
    ["an iframe", "<iframe src='x'/>"],
    ["an event handler", '<rect onload="x()"/>'],
    ["an event handler after a newline", '<rect\nonclick = "x()"/>'],
    ["a script link", '<a href="javascript:alert(1)"><rect/></a>'],
    ["a link to another site", '<image href="https://evil.example/x.png"/>'],
    ["a link to another site after a new line", '<image href="\nhttps://evil.example/x.png"/>'],
    ["a link to another site with no quote", "<image href=https://evil.example/x.png/>"],
    ["an image-set", '<style>rect{background:image-set("https://evil.example/x.png" 1x)}</style>'],
    ["a link to another site, with xlink", '<use xlink:href="//evil.example/x.svg#a"/>'],
    ["a style that loads", "<style>rect{fill:url(https://evil.example/x)}</style>"],
    ["an import", "<style>@import 'https://evil.example/x.css';</style>"],
    ["an entity", '<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]>'],
    ["an animated link", '<a><animate attributeName="href" values="javascript:x"/></a>'],
    ["a data image that is a document", '<image href="data:text/html;base64,PHNjcmlwdD4="/>'],
  ];
  it.each(refused)("refuses %s", (_name, inside) => {
    expect(svgProblem(svg(inside))).toBeDefined();
    expect(readImage(bytes(svg(inside)))?.unsafe).toBeDefined();
    expect(servableImage(bytes(svg(inside)), "icon")).toBeUndefined();
  });

  it("keeps plain drawing: gradients by #id and embedded PNG", () => {
    const drawing = svg(
      '<defs><linearGradient id="g"/></defs><rect fill="url(#g)"/><use href="#g"/><image href="data:image/png;base64,iVBORw0KGgo="/>',
    );
    expect(svgProblem(drawing)).toBeUndefined();
    expect(servableImage(bytes(drawing), "icon")).toEqual({
      type: "image/svg+xml",
    });
  });

  it("says the file and why, as `extension check` prints it", () => {
    const manifest = { icon: "assets/icon.svg" };
    const info = readImage(bytes(svg("<script/>")));
    expect(imageProblems(manifest.icon, "icon", info)).toEqual([
      "assets/icon.svg: the icon is refused, it holds a <script> element",
    ]);
  });
});
