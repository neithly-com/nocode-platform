import { describe, expect, it } from "vitest";

import { targetsText } from "#src/components/extensions/extension-names";

describe("the kinds of application an extension is made for", () => {
  it("are written as their names are", () => {
    expect(targetsText(["nestjs"])).toBe("NestJS");
    expect(targetsText(["nestjs", "react"])).toBe("NestJS, React");
  });
});
