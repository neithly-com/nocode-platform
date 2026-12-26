import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The licences of the libraries `files` come from: name, version and text of each. */
export function licencesOf(files: Iterable<string>) {
  const folders = new Set<string>();
  for (const file of files) {
    const found = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\/.+\.[cm]?js$/.exec(
      file.replaceAll("\\", "/"),
    );
    if (found) folders.add(found[1]!);
  }
  if (folders.size === 0) throw new Error("No library found among the modules of the command");
  const sections = [...folders].map((folder) => {
    const { name, version, license } = JSON.parse(
      readFileSync(join(folder, "package.json"), "utf8"),
    ) as { name: string; version: string; license?: string };
    const file = readdirSync(folder).find((each) => /^licen[cs]e/i.test(each));
    // Never left out in silence: a licence that cannot be given with its code is looked into.
    if (file === undefined) throw new Error(`${name} has no licence file in its package`);
    return `## ${name} ${version} (${license})\n\n${readFileSync(join(folder, file), "utf8").trim()}\n`;
  });
  return ["# Third-party licences\n", ...new Set(sections.sort())].join("\n");
}
