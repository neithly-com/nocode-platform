import { createHash } from "node:crypto";

import { dataUrlOf, getFrom, PictureKeep } from "#src/packages/remote-image";

/**
 * The picture of a collaborator of a package (26 Dec, #1891). npm gives a name and an address and
 * no picture, so the picture is the one Gravatar holds for that address, as npm's own pages show it.
 * The address never leaves the server: only its SHA-256 goes to Gravatar, which is asked here and
 * never by the browser, and the console gets a small `data:` URL, or null (it draws the initials).
 * An address with no picture is a 404 (`d=404`), not a drawing of Gravatar's own.
 */
const GRAVATAR = "https://gravatar.com";
const SECURE = "https://secure.gravatar.com";

type Fetch = typeof fetch;

export class Avatars {
  private readonly kept = new PictureKeep();

  constructor(private readonly fetchImpl: Fetch = fetch) {}

  /** The `data:` URL of the picture of an e-mail address, or null. */
  async of(email: string | null) {
    const address = email?.trim().toLowerCase();
    if (!address || !address.includes("@")) return null;
    const hash = createHash("sha256").update(address).digest("hex");
    return this.kept.of(hash, async () => {
      const picture = await getFrom(
        this.fetchImpl,
        `${GRAVATAR}/avatar/${hash}?s=64&d=404`,
        "image/png,image/jpeg",
        [SECURE, GRAVATAR],
      );
      return picture ? dataUrlOf(picture) : null;
    });
  }
}
