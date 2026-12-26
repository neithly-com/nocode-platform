import { lockBreaks } from "@repo/extensions/dependencies";
import { type Lock, readLock } from "@repo/extensions/lock";

/**
 * What the dialog can offer for each requirement a missing extension breaks: put back the
 * extension the source branch removed since the last commit in common, when it gives what is
 * lacking. Removing the one that needs it is offered whatever the case.
 */
export function lockFixes(merged: Lock, ancestor: string, theirs: string) {
  const was = readLock(ancestor === "" ? undefined : ancestor).extensions;
  const source = readLock(theirs === "" ? undefined : theirs).extensions;
  const removed = Object.entries(was).filter(([key]) => !(key in source));
  return lockBreaks(merged).map(({ broken, lacks }) => {
    const given = removed.find(([key, locked]) =>
      "extension" in lacks
        ? key === lacks.extension.replace("/", "--")
        : (locked.provides ?? []).includes(lacks.capability),
    );
    const slugOf = (id: string) => id.split("/").pop() ?? id;
    return {
      broken: { key: broken, name: broken.replace("--", "/") },
      lacks: "extension" in lacks ? lacks.extension : lacks.capability,
      keep: given
        ? {
            id: given[1].id,
            slug: slugOf(given[1].id),
            name: given[1].id,
            apps: given[1].apps,
          }
        : null,
    };
  });
}
