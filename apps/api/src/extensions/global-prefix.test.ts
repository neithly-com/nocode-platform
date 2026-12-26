import { describe, expect, it } from "vitest";

import { globalPrefixOf } from "./global-prefix";

describe("the prefix a project gives to its routes", () => {
  it.each([
    ['app.setGlobalPrefix("api");', "/api"],
    ["app.setGlobalPrefix('/api/v1/');", "/api/v1"],
    ["app.setGlobalPrefix( `v2`, { exclude: ['health'] });", "/v2"],
  ])("reads %s", (text, expected) => {
    expect(globalPrefixOf(text)).toBe(expected);
  });

  it.each(["", "app.listen(3000);", "app.setGlobalPrefix(prefix);", 'app.setGlobalPrefix("");'])(
    "reads none in %j",
    (text) => {
      expect(globalPrefixOf(text)).toBeUndefined();
    },
  );
});
