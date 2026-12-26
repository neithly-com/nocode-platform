import { z } from "zod";

import { error } from "../route/error";
import { nothing } from "./nothing";
import { service } from "./service";

const path = z
  .string()
  .max(500)
  .refine(
    (each) =>
      // Nor `.`, `/` and `\` as an address writes them: who keeps the files may make one of the path.
      // oxlint-disable-next-line no-control-regex -- what a path may not hold
      !/[\\\u0000-\u001f]|%(?:2e|2f|5c)/i.test(each) &&
      each.split("/").every((part) => part !== "" && part !== "." && part !== ".."),
    { message: "a path such as receipts/42.pdf, with no .. in it" },
  );

/** Any bytes, a `Buffer` or what a stream gives: `z.instanceof` would refuse to type the latter. */
const bytes = z.custom<Uint8Array>((each) => each instanceof Uint8Array, "bytes");

const SECONDS = { m: 60, h: 3600, d: 86_400 } as const;
const WEEK = 7 * SECONDS.d;

/** How long a link works: `30m`, `1h`, `7d` at most. */
export type Expiry = `${number}${keyof typeof SECONDS}`;

function secondsOf(expires: Expiry) {
  const read = /^([1-9]\d*)([mhd])$/.exec(expires);
  const seconds = read ? Number(read[1]) * SECONDS[read[2] as keyof typeof SECONDS] : 0;
  if (seconds === 0 || seconds > WEEK) {
    throw new RangeError(`${expires} is not how long a link works: write it as 30m, 1h or 7d`);
  }
  return seconds;
}

const store = service(
  "Files",
  {
    save: { input: { path, content: bytes }, output: nothing },
    /** Its bytes, `null` when there is no such file. */
    read: { input: { path }, output: bytes.nullable() },
    /** An address anyone can open for that time. */
    link: {
      input: { path, seconds: z.int().positive() },
      output: z.url({ protocol: /^https?$/ }),
    },
    /** Done as well when there is no such file. */
    remove: { input: { path }, output: nothing },
  },
  { nobody: "No one keeps files in this project" },
);

/** The files whose path, as whoever keeps them sees it, starts with `folder`. */
function filesIn(folder: string) {
  // Checked as it is written, so that `../other` never leaves that folder.
  const at = (given: string) => {
    const read = path.safeParse(given);
    if (!read.success) {
      throw new Error(`${JSON.stringify(given)} is not ${read.error.issues[0]!.message}`);
    }
    return `${folder}${given}`;
  };
  return {
    /** Writes a file, over the one that has this path if there is one. */
    save: async (given: string, content: Uint8Array | string) =>
      store.save({
        path: at(given),
        // A copy: whoever keeps it is not handed memory its caller may change meanwhile.
        content:
          typeof content === "string" ? new TextEncoder().encode(content) : new Uint8Array(content),
      }),
    /** The bytes of a file: a 404 error, `file_missing`, when there is none. */
    read: async (given: string) => {
      const content = await store.read({ path: at(given) });
      if (content === null) throw error(404, "No such file", { code: "file_missing" });
      return content;
    },
    /** An address that opens the file for a time, an hour if nothing is said. */
    link: async (given: string, { expires = "1h" }: { expires?: Expiry } = {}) =>
      store.link({ path: at(given), seconds: secondsOf(expires) }),
    /** Removes a file; nothing to say when it was not there. */
    remove: async (given: string) => store.remove({ path: at(given) }),
    answer: store.answer,
    get available() {
      return store.available;
    },
  };
}

/**
 * Keeps files with whoever the project chose: `await files.save("receipts/42.pdf", pdf)`, then
 * `files.read`, `files.link`, `files.remove`. Installed, an extension has `filesOf` in place of this
 * one, so that it sees its own files only.
 */
export const files = filesIn("");

/**
 * The files of one extension, by its key. The tool writes it in the code it installs, where the
 * author wrote `files`: two extensions that save `logo.png` never write over each other.
 */
export const filesOf = (extension: string) => filesIn(`${extension}/`);
