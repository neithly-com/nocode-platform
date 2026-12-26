import { contextOf } from "@neithly-com/sdk/testing";
import { expect, it } from "vitest";

import countWords from "./count-words.node";
import makeAddress from "./make-address.node";

const context = contextOf({ slug: "my-extension", settings: { longest: 12 } }, {});

it("makes an address of letters, digits and dashes, no longer than the setting", async () => {
  expect(await makeAddress.run({ title: "Déjà vu !" }, context)).toEqual({ slug: "deja-vu" });
  expect(await makeAddress.run({ title: "Hello again world" }, context)).toEqual({
    slug: "hello-again",
  });
});

it("counts the words, and rounds the minutes up", async () => {
  const input = countWords.input.parse({ text: " one two\nthree " });
  expect(await countWords.run(input, context)).toEqual({ words: 3, minutes: 1 });
});
