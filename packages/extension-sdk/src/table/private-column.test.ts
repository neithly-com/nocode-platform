import { describe, expect, it } from "vitest";

import { privateColumn } from "./define-table";

describe("privateColumn", () => {
  it("marks the config of the builder it is given, and gives it back", () => {
    const builder = { config: { name: "password_hash" } };

    expect(privateColumn(builder)).toBe(builder);
    expect(builder.config).toEqual({ name: "password_hash", private: true });
  });

  it("refuses what is not a column builder", () => {
    expect(() => privateColumn({})).toThrow("privateColumn takes a column");
  });
});
