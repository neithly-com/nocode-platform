import { describe, expect, it } from "vitest";

import { apiAddress } from "#src/lib/api-address";

describe("apiAddress", () => {
  it("puts a route of the API under the prefix the API is served at", () => {
    expect(apiAddress("/extensions/basic-auth/images/icon?v=1.1.0")).toBe(
      "/api/extensions/basic-auth/images/icon?v=1.1.0",
    );
  });

  it("leaves an address with a host as it is", () => {
    expect(apiAddress("https://raw.githubusercontent.com/o/r/c/icon.png")).toBe(
      "https://raw.githubusercontent.com/o/r/c/icon.png",
    );
    expect(apiAddress("//cdn.example/icon.png")).toBe("//cdn.example/icon.png");
  });
});
