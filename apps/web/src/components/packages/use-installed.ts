import { useQueries } from "@tanstack/react-query";
import { useQuery } from "@tanstack/react-query";

import {
  getReadDraftQueryOptions,
  getReadRepositoryFileQueryOptions,
  getReadRepositoryFilesQueryOptions,
  useListDrafts,
} from "#src/api/generated/api";
import {
  catalogOf,
  type Dependency,
  dependenciesOf,
  identityOf,
  lockOf,
  manifestsOf,
  type Origin,
  resolveDependency,
  targetOf,
} from "#src/components/packages/manifests";

const WORKSPACE_FILE = "pnpm-workspace.yaml";
const LOCK_FILE = "pnpm-lock.yaml";

/** A dependency with the version it stands on and where that comes from. */
export interface InstalledDependency extends Dependency {
  version: string;
  origin: Origin;
  /** The name in the registry when the manifest names it by an alias (`npm:typescript@^7`). */
  registryName?: string;
  /** The specification when the package is not from the registry (a folder, a link, git). */
  source?: string;
}

export interface InstalledTarget {
  /** `.` for the root, else `apps/<name>` or `packages/<name>`. */
  target: string;
  dependencies: InstalledDependency[];
}

/**
 * What each manifest of a branch holds, with its draft over it: a package added and not committed
 * is listed (ADR 0089). The same reads as the files of the editor, so that they are shared with it.
 * `enabled: false` reads nothing but that list: the manifests, the catalog and the lockfile (251 KB
 * with 32 packages) are read once the Packages side is open, not when the editor opens.
 */
export function useInstalled(
  projectId: string,
  branch: string,
  options: { enabled?: boolean } = {},
) {
  const enabled = options.enabled ?? true;
  const files = useQuery(getReadRepositoryFilesQueryOptions(projectId, { branch }));
  const drafts = useListDrafts(projectId, { branch }, { query: { staleTime: 10_000 } });
  const drafted = new Set(
    (drafts.data?.drafts ?? []).filter((draft) => draft.kind !== "deleted").map((d) => d.path),
  );
  const everything = [...(files.data?.paths ?? []), ...drafted];
  const manifests = manifestsOf(everything);
  // The catalog is read with the manifests: a `catalog:` range means nothing without it.
  const paths = [
    ...manifests,
    ...[WORKSPACE_FILE, LOCK_FILE].filter((file) => everything.includes(file)),
  ];
  const reads = useQueries({
    queries: paths.map((path) =>
      drafted.has(path)
        ? getReadDraftQueryOptions(projectId, { branch, path }, { query: { enabled } })
        : getReadRepositoryFileQueryOptions(
            projectId,
            { branch, path },
            { query: { staleTime: 30_000, enabled } },
          ),
    ),
  }) as { data?: { content: string | null }; isPending: boolean; isError: boolean }[];
  const loading = files.isPending || drafts.isPending || reads.some((read) => read.isPending);
  const failed = files.isError || drafts.isError || reads.some((read) => read.isError);
  const textOf = (index: number) => reads[index]?.data?.content ?? "";
  const read = (file: string) => (paths.includes(file) ? textOf(paths.indexOf(file)) : "");
  const catalog = catalogOf(read(WORKSPACE_FILE));
  const lock = lockOf(read(LOCK_FILE));
  const workspace = new Map(
    manifests.flatMap((_, index) => {
      const identity = identityOf(textOf(index));
      return identity ? [[identity.name, identity.version] as const] : [];
    }),
  );
  const targets: InstalledTarget[] = manifests.map((path, index) => ({
    target: targetOf(path),
    dependencies: dependenciesOf(textOf(index)).map((dependency) => ({
      ...dependency,
      ...resolveDependency(dependency, path, catalog, workspace, lock),
    })),
  }));
  return { targets, loading, failed };
}
