import {
  EXTENSIONS_FILE,
  type IndexedElement,
  kindOfPath,
  readFile,
  usesWithDrafts,
  withDrafts,
} from "@repo/element-index";
import { type UseQueryResult, useQueries } from "@tanstack/react-query";
import { useMemo } from "react";

import {
  getReadDraftQueryOptions,
  useListDrafts,
  useReadElementIndex,
} from "#src/api/generated/api";
import type { Draft, ElementIndex, ElementIndexElementsItem } from "#src/api/generated/api.schemas";

/** The index of a branch, its elements those of its drafts where they have one. */
export type IndexWithDrafts = Omit<ElementIndex, "elements"> & {
  elements: (ElementIndexElementsItem | IndexedElement)[];
};

/** Each draft read, or undefined while it is not: the same array while none changes. */
export const drafted = (results: UseQueryResult<Draft, unknown>[]) =>
  results.map((result) => result.data);

/**
 * The index of a branch with its drafts over it (V3-ajouter-etape): what a creation saved as
 * drafts (a table, an event, a function and its module), or a file changed and not committed, is
 * known as the branch will know it once committed. Only the drafts of element files, of modules and
 * of the lists of extensions are read: the others declare nothing. A draft not read yet leaves its file as the branch has it.
 * Nothing is read while it is not `enabled`: a dialog that is closed.
 */
export function useIndexWithDrafts(
  projectId: string,
  branch: string,
  { enabled = true }: { enabled?: boolean } = {},
) {
  const index = useReadElementIndex(
    projectId,
    { branch },
    { query: { enabled, staleTime: 30_000 } },
  );
  const drafts = useListDrafts(projectId, { branch }, { query: { enabled, staleTime: 10_000 } });
  const declaring = useMemo(
    () =>
      (drafts.data?.drafts ?? []).filter(
        ({ path }) => kindOfPath(path) !== undefined || EXTENSIONS_FILE.test(path),
      ),
    [drafts.data],
  );
  const read = useQueries({
    queries: declaring
      .filter((draft) => draft.kind !== "deleted" && draft.encoding === "utf-8")
      .map((draft) =>
        getReadDraftQueryOptions(
          projectId,
          { branch, path: draft.path },
          // As the pane of the file reads it: what it saves is set in the cache.
          { query: { enabled, staleTime: Number.POSITIVE_INFINITY, retry: false } },
        ),
      ),
    combine: drafted,
  });
  const data = useMemo((): IndexWithDrafts | undefined => {
    if (!index.data) return undefined;
    if (declaring.length === 0) return index.data;
    const files = read.flatMap((draft) =>
      draft && draft.encoding === "utf-8" && draft.content !== null
        ? [readFile(draft.path, draft.content)]
        : [],
    );
    const deleted = [
      ...declaring.flatMap((draft) => (draft.kind === "deleted" ? [draft.path] : [])),
      ...read.flatMap((draft) => (draft && draft.content === null ? [draft.path] : [])),
    ];
    return {
      ...index.data,
      elements: withDrafts(index.data.elements, files, deleted),
      // The permissions a draft of an element file asks for: those of a draft of a controller are not read.
      permissionUses: usesWithDrafts(index.data.permissionUses, files, deleted),
    };
  }, [index.data, declaring, read]);
  return {
    data,
    /** The drafts of the branch, as listed: what a creation starts from. */
    drafts: drafts.data,
  };
}
