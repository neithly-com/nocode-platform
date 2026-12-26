import { StreamableFile } from "@nestjs/common";
import { describe, expect, it } from "vitest";

import { ExtensionsController } from "#src/extensions/extensions.controller";
import type { ExtensionsService } from "#src/extensions/extensions.service";

describe("the image of an extension, which its author wrote", () => {
  it("is served with its own type, no sniffing and a policy that runs nothing", async () => {
    const data = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"/>');
    const extensions = { image: async () => ({ data, type: "image/svg+xml" }) };
    const controller = new ExtensionsController(
      {} as never,
      extensions as unknown as ExtensionsService,
      {} as never,
      {} as never,
      {} as never,
    );
    const headers: Record<string, string> = {};
    const answer = await controller.readExtensionImage(
      { extensionId: "alice--hello", kind: "icon" },
      { setHeader: (name, value) => (headers[name] = value) },
    );
    expect(answer).toBeInstanceOf(StreamableFile);
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    // Opened on its own address, a SVG would run its scripts without this.
    expect(headers["Content-Security-Policy"]).toBe("default-src 'none'; sandbox");
    expect(headers["Cache-Control"]).toBe("private, max-age=3600");
  });
});
