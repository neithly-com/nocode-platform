import { Menu } from "@base-ui/react/menu";
import { Tabs } from "@base-ui/react/tabs";
import { servesAdmin } from "@repo/schemas";
import { useQueryClient } from "@tanstack/react-query";
import {
  ChevronsDownUp,
  FilePlus,
  GitCommitHorizontal,
  Globe,
  Plus,
  SquareFunction,
  Table,
  Workflow,
  Zap,
} from "lucide-react";
import {
  lazy,
  type ReactNode,
  type RefObject,
  Suspense,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import {
  getListDraftsQueryKey,
  getReadDraftQueryKey,
  moveDraft,
  saveDrafts,
  useListDrafts,
  useReadRepositoryFiles,
} from "#src/api/generated/api";
import type { Project, Repository } from "#src/api/generated/api.schemas";
import { ActivityMenu } from "#src/components/activity-menu";
import { BranchMenu } from "#src/components/branch-menu";
import { ChangesDialog } from "#src/components/changes-dialog";
import {
  ChecksStatus,
  DevStatus,
  LockfileStatus,
  MigrationsStatus,
} from "#src/components/checks-status";
import { DeleteFileDialog } from "#src/components/delete-file-dialog";
import { deleteAsDrafts, type DeletionPlan, deletionPlan } from "#src/components/deletion-plan";
import { NewPageDialog } from "#src/components/documentation/new-page-dialog";
import { filesWithDrafts } from "#src/components/documentation/pages";
import { EditorHome } from "#src/components/editor-home";
import { ElementsExplorer } from "#src/components/elements-explorer";
import { type DraftMark, FileExplorer, type MoveOutcome } from "#src/components/file-explorer";
import { FilePane } from "#src/components/file-pane";
import { FormError } from "#src/components/form";
import { useIndexWithDrafts } from "#src/components/index-with-drafts";
import { QueryState } from "#src/components/load-state";
import {
  importersOf,
  importRewrites,
  ownRewrite,
  registrationRewrites,
} from "#src/components/move-imports";
import { NewEventDialog } from "#src/components/new-event-dialog";
import { NewFunctionDialog } from "#src/components/new-function-dialog";
import { NewModuleDialog } from "#src/components/new-module-dialog";
import { NewRouteInFolderDialog } from "#src/components/new-route-in-folder";
import { NewTableDialog } from "#src/components/new-table-dialog";
import { NewWorkflowDialog } from "#src/components/new-workflow-dialog";
import { InstalledBlock } from "#src/components/packages/installed-block";
import { type PackageChoice, PackagesPanel } from "#src/components/packages/packages-panel";
import { useInstalled } from "#src/components/packages/use-installed";
import type { CodeError, OpenProblems } from "#src/components/problems/listed";
import { ProblemsMenu } from "#src/components/problems/problems-menu";
import { repositoryRefusal } from "#src/components/repository-settings";
import { SearchPanel, type SearchRequest } from "#src/components/search-panel";
import { TestMode } from "#src/components/test-mode/test-mode";
import { TestsStatus } from "#src/components/tests-status";
import { Button } from "#src/components/ui/button";
import { DrawerEdge, useDrawerWidth } from "#src/components/ui/drawer-edge";
import { IconButton } from "#src/components/ui/icon-button";
import { MenuPopup, MenuRoot, menuItem } from "#src/components/ui/menu";
import { TabList } from "#src/components/ui/page-tabs";
import type { CodeTarget } from "#src/components/use-code-commands";
import { useInstallRunning } from "#src/components/use-install-running";
import {
  appFolderOf,
  GUEST_LANGUAGE_IDS,
  LANGUAGE_IDS,
  useDraftsInServer,
  useLanguageServer,
  useRetryTypeChecks,
  useReconnectWhenInstalled,
} from "#src/components/use-language-server";
import { WritersOnly } from "#src/components/writers-only";
import { anyDraftUnsaved, draftQueue, subscribeDraftsUnsaved } from "#src/lib/editor/draft-queue";
import { folderOf, foldersAbove, languageOf } from "#src/lib/editor/files";
import { useHoldUnload } from "#src/lib/editor/hold-unload";
import { countable, installDue, silenced } from "#src/lib/editor/install-due";
import { undoesCreation } from "#src/lib/editor/undoes-creation";
import { rememberFile, usePreference } from "#src/lib/preferences";
import { useCanWrite } from "#src/lib/rights";
import { KEYMAP, useShortcut } from "#src/lib/ui/keymap";
import { cn } from "#src/lib/utils";

/** What the lower part of the explorer shows: the tree of the files, or the search in them. */
/**
 * The pane of the file open, which tells once it is gone: its unmount queues the save of what it
 * typed and still waits, which whoever waits for it can then drop.
 */
function PaneLife({
  waiting,
  children,
}: {
  /** Whoever waits for it to be gone. */
  waiting: RefObject<(() => void)[]>;
  children: ReactNode;
}) {
  useEffect(
    () => () => {
      for (const resolve of waiting.current.splice(0)) resolve();
    },
    [waiting],
  );
  return children;
}

/**
 * The page of a package comes after the editor: its code (the readme drawn as npm draws it, the
 * version list) is 154 KB compressed, which the editor does not need until a package is opened. It
 * is fetched as the Packages side opens, so that it is there by the time one is chosen.
 */
const loadPackagePage = () => import("#src/components/packages/package-page");
const PackagePage = lazy(() =>
  loadPackagePage().then((module) => ({ default: module.PackagePage })),
);

/** The narrowest the explorer gets: its own width at the least, 14 rem. */
const EXPLORER_MIN = 224;

type Side = "files" | "search" | "packages";
const SIDES = ["files", "search", "packages"] as const satisfies Side[];

/** The text selected in the code, if it is one line a search takes; undefined otherwise. */
function selectedInCode() {
  const selection = window.getSelection();
  const node = selection?.anchorNode;
  const element = node instanceof Element ? node : node?.parentElement;
  if (!selection || !element?.closest(".cm-editor")) return undefined;
  const text = selection.toString();
  return text !== "" && !text.includes("\n") && text.length <= 200 ? text : undefined;
}

/**
 * The editor of a branch: the tree of its files beside the file open, its drafts marked, and the
 * Changements dialog that commits them.
 */
/** The icon of each thing the + menu makes: those of the folder menu of the explorer. */
const CREATE_ICONS = {
  workflow: <Workflow aria-hidden />,
  route: <Globe aria-hidden />,
  function: <SquareFunction aria-hidden />,
  event: <Zap aria-hidden />,
  table: <Table aria-hidden />,
} as const;

export function EditorWorkspace({
  project,
  repository,
  branch,
  path,
  at,
  test: asked = false,
  migration = false,
  onOpen,
  onClose,
  onArrived,
  onMigration,
  onBranch,
  statusSlot,
}: {
  project: Project;
  repository: Repository;
  branch: string;
  path: string | undefined;
  /** Where the caret goes in the file open. */
  at?: CodeTarget | undefined;
  /** The test mode in place of the file open (ADR 0020). */
  test?: boolean;
  /** The latest migration of the branch, to open under its badge. */
  migration?: boolean;
  onOpen: (path: string, at?: CodeTarget) => void;
  /** Closes the file open: the home of the editor shows. */
  onClose: () => void;
  /** The caret went to `at`. */
  onArrived?: () => void;
  /** The migration asked was opened. */
  onMigration?: () => void;
  onBranch: (branch: string) => void;
  /**
   * Where the header of the page shows the state of the branch, beside that of the project: its
   * checks and its migration (the owner's ask of 2026-12-09, the explorer kept to its files).
   */
  statusSlot?: HTMLElement | null | undefined;
}) {
  const { t } = useTranslation(["editor", "common", "packages"]);
  const drafts = useListDrafts(project.id, { branch }, { query: { staleTime: 10_000 } });
  const canWrite = useCanWrite();
  // The test mode runs and sends: a reader who follows a link to it gets the file.
  const test = asked && canWrite;
  const queryClient = useQueryClient();
  // A file left while its save is on its way, waits or is to be tried again: its pane is gone,
  // but closing the page would still lose it.
  useHoldUnload(useSyncExternalStore(subscribeDraftsUnsaved, anyDraftUnsaved));
  // `apps` open from the start: the applications are what one comes to the editor for.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(["apps", ...(path ? foldersAbove(path) : [])]),
  );
  const [changes, setChanges] = useState(false);
  /** A kept version of a workflow « Retirer » asks to delete (ADR 0022), kept while it closes. */
  const [retiring, setRetiring] = useState<{ path: string; open: boolean }>();
  // The dialog of a new element open, if one is.
  const [creating, setCreating] = useState<
    "workflow" | "route" | "function" | "event" | "table" | "module"
  >();
  // The folder of the row last gone to in the tree: where a new element goes, before that of
  // the file open.
  const [place, setPlace] = useState<string>();
  // Opened from the home before any folder of the tree is gone to: the element goes in the code
  // of the first API of the project, not at the root of the repository, which takes none (the
  // dialog said so before anything was typed).
  const [fromHome, setFromHome] = useState(false);
  const firstApi = project.applications.find(
    (application) => servesAdmin(application) && application.missingSince === null,
  );
  const createFromHome = (kind: "workflow" | "function" | "event" | "table") => {
    setFromHome(true);
    setCreating(kind);
  };
  // Each draft of the open file given up in Changements: the pane shows the file as read again.
  const [discards, setDiscards] = useState(0);
  // The errors TypeScript found in each file opened, by branch and path: the explorer marks them
  // and Changements names them before a commit (J35). A file not opened since is not known.
  const [errorsBy, setErrorsBy] = useState<ReadonlyMap<string, CodeError[]>>(new Map());
  // The problems of the file open, as its pane has them.
  const [openProblems, setOpenProblems] = useState<OpenProblems>();
  const takeProblems = (file: string, next: OpenProblems | undefined) =>
    setOpenProblems((current) => next ?? (current?.path === file ? undefined : current));
  const countErrors = (file: string, found: CodeError[]) =>
    setErrorsBy((current) => {
      const key = `${branch}\u0000${file}`;
      if (JSON.stringify(current.get(key) ?? []) === JSON.stringify(found)) return current;
      const next = new Map(current);
      if (found.length === 0) next.delete(key);
      else next.set(key, found);
      return next;
    });
  const [side, setSide] = useState<Side>("files");
  // The package whose page shows where the code is (ADR 0089); a file opened replaces it.
  const [pkg, setPkg] = useState<PackageChoice>();
  const installedPackages = useInstalled(project.id, branch, { enabled: side === "packages" });
  useEffect(() => {
    if (side === "packages") void loadPackagePage();
  }, [side]);
  // The test mode starts on the workflow of the file open, an event from its schema (J40).
  const testIndex = useIndexWithDrafts(project.id, branch, { enabled: test });
  const testElements = testIndex.data?.elements ?? [];
  const openedWorkflow = testElements.find(
    (element) => element.kind === "workflow" && element.path === path,
  );
  const testSource = {
    file: path,
    opened: openedWorkflow?.kind === "workflow" ? openedWorkflow.slug : undefined,
    eventFields: new Map(
      testElements.flatMap((element) =>
        element.kind === "event" && element.name !== undefined && element.schema !== undefined
          ? [[element.name, element.schema.fields] as const]
          : [],
      ),
    ),
  };
  // The width given to the explorer, kept in this browser as the drawers' are (F-deplacer).
  const explorerWidth = useDrawerWidth("explorer");
  const [searchRequest, setSearchRequest] = useState<SearchRequest>();
  const [newFile, setNewFile] = useState<{ folder: string }>();
  // « Nouvelle page » of the documentation (#566), from the home of the editor.
  const [newPage, setNewPage] = useState(false);
  const branchFiles = useReadRepositoryFiles(
    project.id,
    { branch },
    { query: { enabled: newPage } },
  );
  // Ctrl Maj E: the tree takes the focus once it shows.
  const [treeRequest, setTreeRequest] = useState(0);
  const filesPanel = useRef<HTMLDivElement>(null);
  useShortcut(KEYMAP.searchFiles, () => {
    const text = selectedInCode();
    setSide("search");
    setSearchRequest((current) => ({ id: (current?.id ?? 0) + 1, text }));
  });
  useShortcut(KEYMAP.explorer, () => {
    setSide("files");
    setTreeRequest((count) => count + 1);
  });
  useEffect(() => {
    if (treeRequest === 0) return;
    filesPanel.current?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]')?.focus();
  }, [treeRequest]);
  // From the first file of code opened: one TypeScript for the files of the branch.
  const languageServer = useLanguageServer(
    project.id,
    branch,
    (path !== undefined && LANGUAGE_IDS[languageOf(path)] !== undefined) ||
      // Changements asks it about the files of the commit, none opened as it may be.
      (changes &&
        (drafts.data?.drafts.some((draft) => LANGUAGE_IDS[languageOf(draft.path)] !== undefined) ??
          false)),
    undefined,
    undefined,
    // A package change not committed is installed in the folder of the drafts, which TypeScript
    // reads then (ADR 0089).
    drafts.data?.drafts.some((draft) => draft.path === "pnpm-lock.yaml") ?? false,
  );
  useDraftsInServer(languageServer.client, project.id, branch, drafts.data, {
    shown: openProblems?.coded ? path : undefined,
    status: languageServer.status,
    onErrors: countErrors,
  });
  // « Cannot find module » while an install is due is no mistake of the code (H1): not counted, while
  // the server waits for it, or a draft changes the packages.
  const installRunning = useInstallRunning(project.id, branch);
  const moduleDue = installDue(languageServer.status, drafts.data?.drafts ?? [], installRunning);
  const draftList = drafts.data?.drafts ?? [];
  const silentFor = (file: string) =>
    silenced(file, languageServer.status, draftList, installRunning);
  const codeErrors = new Map(
    [...errorsBy].flatMap(([key, found]) => {
      if (!key.startsWith(`${branch}\u0000`)) return [];
      if (silentFor(key.slice(branch.length + 1))) return [];
      const counted = countable(found, moduleDue);
      return counted.length === 0 ? [] : [[key.slice(branch.length + 1), counted] as const];
    }),
  );
  const errors = new Map([...codeErrors].map(([file, found]) => [file, found.length]));
  // From the first file of a guest's application opened (Python, ADR 0032): the language server
  // its kind brings, in its folder, kept until a file of another such application is opened.
  const guestFile =
    path !== undefined && GUEST_LANGUAGE_IDS[languageOf(path)] !== undefined
      ? appFolderOf(path)
      : undefined;
  const [guestApp, setGuestApp] = useState(guestFile);
  if (guestFile !== undefined && guestFile !== guestApp) setGuestApp(guestFile);
  const guestServer = useLanguageServer(project.id, branch, guestApp !== undefined, guestApp);
  // The project's linter, from the first file of code opened: its errors are drawn with the type
  // errors. A branch that has not installed it (no checks yet) simply shows none; nor does an
  // editor whose option « Show the linter's errors » is off (Project settings › Editor).
  const lint = usePreference((preferences) => preferences.codeLint);
  const lintServer = useLanguageServer(
    project.id,
    branch,
    lint && path !== undefined && LANGUAGE_IDS[languageOf(path)] !== undefined,
    undefined,
    "lint",
  );
  useRetryTypeChecks(languageServer, changes);
  useReconnectWhenInstalled(
    project.id,
    branch,
    [languageServer, guestServer, lintServer],
    drafts.data?.head,
  );

  // The folders of a file opened, open in the tree: once per file, so that one can close them.
  const [openedFor, setOpenedFor] = useState(path);
  if (path !== openedFor) {
    setOpenedFor(path);
    // A file opened from elsewhere (a search, a link): its folder is the place again.
    setPlace(undefined);
    if (path) {
      const missing = foldersAbove(path).filter((folder) => !expanded.has(folder));
      if (missing.length > 0) setExpanded(new Set([...expanded, ...missing]));
    }
  }

  // The home lists the files opened last in the project.
  useEffect(() => {
    if (path) rememberFile(project.id, path);
  }, [project.id, path]);

  const list = drafts.data?.drafts ?? [];
  const marks = new Map<string, DraftMark>(
    list.map((draft) => [
      draft.path,
      { kind: draft.kind, attention: draft.stale || draft.conflicted },
    ]),
  );
  // The drafts as they stand, and the head under them: the search is done again when they change.
  const stamp = drafts.data
    ? [drafts.data.head, ...list.map((draft) => `${draft.path}@${draft.updatedAt}`)].join("|")
    : "";
  const workspace = repository.workspace!;
  // A protected environment's branch: read only, as git hosts make it.
  const protectedBy = project.environments.find(
    (environment) => environment.protected && environment.branch === branch,
  );
  // A file opens once the drafts are read, as what is typed before would be saved over its draft:
  // until then, the pane says why it waits, and the explorer need not.
  const draftsFailed = drafts.isError
    ? t("drafts.unread", { reason: repositoryRefusal(drafts.error) })
    : undefined;
  const paneSaysIt = Boolean(path) && !test && drafts.data === undefined;
  const creationRefused = drafts.data === undefined || protectedBy !== undefined || !canWrite;
  // Dev, when it runs this branch: each commit deploys it.
  const devHere = project.environments.find(
    (environment) => environment.deployedByTool && (environment.branch ?? "dev") === branch,
  );

  // An empty file, as a draft that creates it from the head the drafts were read at: the API
  // refuses it if the branch, or a draft, has it since.
  const addEmptyFile = async (file: string) => {
    if (!drafts.data) throw new Error("The drafts of the branch are not read");
    const saved = await saveDrafts(project.id, {
      branch,
      drafts: [{ path: file, content: "", base: drafts.data.head, baseSha: null }],
    });
    for (const draft of saved.drafts) {
      queryClient.setQueryData(
        getReadDraftQueryKey(project.id, { branch, path: draft.path }),
        draft,
      );
    }
    await queryClient.invalidateQueries({
      queryKey: getListDraftsQueryKey(project.id, { branch }),
    });
  };
  // A new file opens, as a new workflow does.
  const createFile = async (file: string) => {
    await addEmptyFile(file);
    onOpen(file);
  };
  // A new folder (F-deplacer): git keeps no empty folder, so an empty `.gitkeep` holds it, a draft
  // as a new file is; the folder opens in the tree, where the drafts make it.
  const createFolder = async (folder: string) => {
    const keep = `${folder}/.gitkeep`;
    await addEmptyFile(keep);
    setExpanded((current) => new Set([...current, ...foldersAbove(keep)]));
  };
  // Whoever waits for the pane of the file open to be gone.
  const paneGone = useRef<(() => void)[]>([]);
  const paneShown = !test && path !== undefined && drafts.data !== undefined;

  // A file deleted from the explorer: a draft that deletes it from the branch as it is now, or,
  // a file that only a draft adds, that draft given up; with it, the files that listed it, as the
  // plan of its deletion wrote them without it (the owner's ask of 2026-12-09), all or none. Open,
  // the file closes first, and waits for its pane to be gone: what it typed and still waits is
  // queued then, and goes with the file, rather than writing it again after the deletion. A file
  // open among those that listed it closes too, and opens again with its new text: closed, it
  // saves what was typed in it last, so the files that listed it are read again. A file open that
  // the deletion empties, deleted with it, closes and stays closed.
  // A folder goes the same way, with all its files: the one open among them closes.
  const deleteFiles = async (files: string[], shown: DeletionPlan) => {
    const closePane = async () => {
      const gone = new Promise<void>((resolve) => paneGone.current.push(resolve));
      onClose();
      await gone;
    };
    const rewritten = shown.rewrites.map((rewrite) => rewrite.path);
    const listerShown =
      paneShown && path !== undefined && rewritten.includes(path) ? path : undefined;
    const emptiedShown =
      paneShown && path !== undefined && shown.deletes.some((deleted) => deleted.path === path);
    const ownShown = paneShown && path !== undefined && files.includes(path) ? path : undefined;
    if (ownShown !== undefined || listerShown !== undefined || emptiedShown) {
      await closePane();
    }
    try {
      const plan =
        listerShown === undefined ? shown : await deletionPlan(project.id, branch, files);
      await draftQueue(project.id, branch, ownShown ?? files[0]!).giveUp(() =>
        deleteAsDrafts(queryClient, project.id, branch, files, plan),
      );
    } catch (error) {
      if (listerShown !== undefined) onOpen(listerShown);
      throw error;
    } finally {
      await queryClient.invalidateQueries({
        queryKey: getListDraftsQueryKey(project.id, { branch }),
      });
    }
    if (listerShown !== undefined) onOpen(listerShown);
  };

  // A new file's draft given up, from the pane or from Changements: what creating it wrote in
  // other files (its import and route in a controller, its place in a module, its export in the
  // schema) goes with it, as a deletion from the explorer does it, and nothing else of those files
  // (the owner's test of 2026-12-23: a workflow given up left its import and broke the build).
  // Undefined for any other draft, which is given up as it is.
  const giveUpNew = (file: string) =>
    drafts.data && undoesCreation(drafts.data.drafts, file)
      ? async () => deleteFiles([file], await deletionPlan(project.id, branch, [file]))
      : undefined;

  // A file moved or renamed from the explorer (F-deplacer): its text, with what its pane still had
  // to save, goes to a draft at its new path, and a draft deletes it at the old one. Open, the file
  // closes first, as for a deletion, and opens again at its new path, or at its old one if the
  // move is refused. The imports that name it are named again at its new place, and its own from
  // there, saved with it: the file open among those that import it closes and opens again too.
  const moveFile = async (from: string, to: string): Promise<MoveOutcome> => {
    const move = { from, to };
    const closePane = async () => {
      const gone = new Promise<void>((resolve) => paneGone.current.push(resolve));
      onClose();
      await gone;
    };
    const wasShown = from === path && paneShown;
    if (wasShown) await closePane();
    const importers = await importersOf(project.id, branch, move);
    const importerShown =
      !wasShown && paneShown && path !== undefined && importers.paths.includes(path)
        ? path
        : undefined;
    if (importerShown !== undefined) await closePane();
    let imports = 0;
    let files = 0;
    try {
      const imported = await importRewrites(project.id, branch, importers.paths, move);
      const theirs = {
        imports: imported.imports,
        rewrites: await registrationRewrites(
          project.id,
          branch,
          move,
          importers.paths,
          imported.rewrites,
        ),
      };
      const ran = await draftQueue(project.id, branch, from).move(async () => {
        const own = await ownRewrite(project.id, branch, move);
        const moved = await moveDraft(project.id, {
          branch,
          from,
          to,
          ...(own === undefined ? {} : { content: own.content }),
          ...(theirs.rewrites.length === 0 ? {} : { rewrites: theirs.rewrites }),
        });
        imports = theirs.imports + (own?.imports ?? 0);
        files = moved.rewritten.length + (own === undefined ? 0 : 1);
        for (const [file, draft] of [
          [from, moved.from],
          [to, moved.to],
          ...moved.rewritten.map((rewritten) => [rewritten.path, rewritten.draft] as const),
        ] as const) {
          const key = getReadDraftQueryKey(project.id, { branch, path: file });
          if (draft) queryClient.setQueryData(key, draft);
          else queryClient.removeQueries({ queryKey: key });
        }
      });
      if (!ran) throw new Error("A later write of the draft took the place of the move");
    } catch (error) {
      if (wasShown) onOpen(from);
      if (importerShown !== undefined) onOpen(importerShown);
      throw error;
    } finally {
      await queryClient.invalidateQueries({
        queryKey: getListDraftsQueryKey(project.id, { branch }),
      });
    }
    // Its new folder open in the tree, where its row shows.
    setExpanded((current) => new Set([...current, ...foldersAbove(to)]));
    if (wasShown) onOpen(to);
    if (importerShown !== undefined) onOpen(importerShown);
    return { imports, files, complete: importers.complete };
  };

  return (
    <div
      data-fills-screen
      className="grid h-[calc(100dvh-var(--header-h))] grid-cols-[minmax(14rem,18rem)_minmax(0,1fr)] border-t"
      style={
        explorerWidth.width === undefined
          ? undefined
          : { gridTemplateColumns: `${explorerWidth.width}px minmax(0, 1fr)` }
      }
    >
      {statusSlot &&
        createPortal(
          <div
            role="group"
            aria-label={t("workspace.stateOf", { branch })}
            // Two badges of their own beside that of the activity push the breadcrumb out of
            // a narrow bar: they then keep their icon, their name still said. Three or more do
            // so up to a wider screen, in French above all.
            className="flex shrink-0 items-center gap-2 pointer-coarse:gap-3 max-xl:[&:has(>button:not([data-activity])~button:not([data-activity]))>button:not([data-activity])>span]:sr-only max-[110rem]:[&:has(>button:not([data-activity])~button:not([data-activity])~button:not([data-activity]))>button:not([data-activity])>span]:sr-only"
          >
            <ProblemsMenu
              projectId={project.id}
              branch={branch}
              path={path}
              open={openProblems}
              codeErrors={codeErrors}
              onOpen={onOpen}
              environments={project.environments}
              readOnly={creationRefused}
            />
            <ActivityMenu>
              <ChecksStatus projectId={project.id} branch={branch} />
              <TestsStatus projectId={project.id} branch={branch} />
              <LockfileStatus projectId={project.id} branch={branch} />
              <MigrationsStatus
                projectId={project.id}
                branch={branch}
                dev={devHere}
                asked={migration}
                onAsked={onMigration}
                onOpen={onOpen}
              />
              {devHere && <DevStatus project={project} environment={devHere} />}
            </ActivityMenu>
          </div>,
          statusSlot,
        )}
      <nav aria-label={t("workspace.explorer")} className="relative flex min-h-0 flex-col border-r">
        <DrawerEdge
          label={t("workspace.explorerWidth")}
          size={explorerWidth}
          side="right"
          min={EXPLORER_MIN}
        />
        <div className="flex flex-col gap-2 border-b p-2">
          <div className="flex flex-col gap-1">
            {/* For the eye: the button says it, with the branch. */}
            <span aria-hidden className="text-xs font-medium text-muted-foreground">
              {t("common:fields.branch")}
            </span>
            <BranchMenu
              project={project}
              repository={repository}
              workspace={workspace}
              branch={branch}
              onBranch={onBranch}
            />
          </div>
          {protectedBy && canWrite && (
            <p className="text-xs">{t("workspace.readOnly", { environment: protectedBy.name })}</p>
          )}
          <WritersOnly>
            <Button
              variant="outline"
              size="sm"
              disabled={list.length === 0 || protectedBy !== undefined}
              onClick={() => setChanges(true)}
            >
              <GitCommitHorizontal aria-hidden /> {t("workspace.changes", { count: list.length })}
            </Button>
          </WritersOnly>
          {drafts.isError && !paneSaysIt && <FormError message={draftsFailed} size="xs" />}
        </div>
        <Tabs.Root
          value={side}
          onValueChange={(next) => setSide(next as Side)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <TabList
            tight
            label={t("workspace.panes")}
            tabs={SIDES.map((value) => ({ value, label: t(`workspace.sides.${value}`) }))}
            className="shrink-0 px-0"
          />
          {/* A row of their own: three buttons beside the three tabs squeezed them (24 Dec). */}
          {side === "files" && (
            <div className="flex h-8 shrink-0 items-center justify-end gap-1 border-b px-1">
              <IconButton
                label={t("workspace.collapseAll")}
                disabled={expanded.size === 0}
                onClick={() => setExpanded(new Set())}
              >
                <ChevronsDownUp aria-hidden />
              </IconButton>
              {canWrite && (
                <IconButton
                  label={t("create.file")}
                  disabled={creationRefused}
                  onClick={() => {
                    const folder = place ?? (path ? folderOf(path) : "");
                    const above = folder === "" ? [] : [...foldersAbove(folder), folder];
                    setExpanded((current) => new Set([...current, ...above]));
                    setNewFile({ folder });
                  }}
                >
                  <FilePlus aria-hidden />
                </IconButton>
              )}
              {/* Every kind of element, where it was a workflow only (ED-5). */}
              <WritersOnly>
                <MenuRoot>
                  <Menu.Trigger
                    render={<IconButton label={t("create.menu")} disabled={creationRefused} />}
                  >
                    <Plus aria-hidden />
                  </Menu.Trigger>
                  <MenuPopup align="end" sideOffset={4} className="min-w-48">
                    {(["workflow", "route", "function", "event", "table"] as const).map((kind) => (
                      <Menu.Item
                        key={kind}
                        className={cn(menuItem, "[&>svg]:size-4 [&>svg]:text-muted-foreground")}
                        onClick={() => setCreating(kind)}
                      >
                        {CREATE_ICONS[kind]}
                        {t(`create.${kind}`)}
                      </Menu.Item>
                    ))}
                  </MenuPopup>
                </MenuRoot>
              </WritersOnly>
            </div>
          )}
          {/* Both stay mounted: the tree keeps its place, the search its text and its lines. */}
          <Tabs.Panel
            ref={filesPanel}
            value="files"
            keepMounted
            tabIndex={-1}
            className="min-h-0 flex-1 overflow-auto outline-none"
          >
            <FileExplorer
              projectId={project.id}
              environments={project.environments}
              branch={branch}
              applications={project.applications}
              selected={path}
              marks={marks}
              errors={errors}
              expanded={expanded}
              onToggle={(folder, open) =>
                setExpanded((current) => {
                  const next = new Set(current);
                  if (open) next.add(folder);
                  else next.delete(folder);
                  return next;
                })
              }
              readOnly={creationRefused}
              newFile={newFile}
              onOpen={onOpen}
              onPlace={setPlace}
              onCreateFile={createFile}
              onCreateFolder={createFolder}
              onDeleteFile={deleteFiles}
              onMoveFile={moveFile}
              onNewWorkflow={(folder) => {
                setPlace(folder);
                setCreating("workflow");
              }}
              onNewRoute={(folder) => {
                setPlace(folder);
                setCreating("route");
              }}
              onNewFunction={(folder) => {
                setPlace(folder);
                setCreating("function");
              }}
              onNewEvent={(folder) => {
                setPlace(folder);
                setCreating("event");
              }}
              onNewTable={(folder) => {
                setPlace(folder);
                setCreating("table");
              }}
              onMakeModule={(folder) => {
                setPlace(folder);
                setCreating("module");
              }}
            />
          </Tabs.Panel>
          <Tabs.Panel
            value="search"
            keepMounted
            tabIndex={-1}
            className="flex min-h-0 flex-1 flex-col outline-none"
          >
            <SearchPanel
              projectId={project.id}
              branch={branch}
              stamp={stamp}
              request={searchRequest}
              onOpen={onOpen}
            />
          </Tabs.Panel>
          <Tabs.Panel
            value="packages"
            tabIndex={-1}
            className="flex min-h-0 flex-1 flex-col outline-none"
          >
            <PackagesPanel
              projectId={project.id}
              branch={branch}
              project={project}
              chosen={pkg}
              onChoose={setPkg}
            />
          </Tabs.Panel>
        </Tabs.Root>
        {/* The elements are of the files: Search takes the whole height. */}
        {side === "files" && (
          <ElementsExplorer
            projectId={project.id}
            branch={branch}
            selected={path}
            onOpen={(file) => onOpen(file)}
          />
        )}
        {side === "packages" && (
          <InstalledBlock projectId={project.id} branch={branch} chosen={pkg} onChoose={setPkg} />
        )}
      </nav>
      <section
        aria-label={test ? t("test.title") : t("common:nav.editor")}
        className="flex min-h-0 min-w-0 flex-col"
      >
        {test ? (
          <TestMode project={project} source={testSource} />
        ) : pkg && side === "packages" ? (
          <Suspense fallback={null}>
            <PackagePage
              key={`${branch}\u0000${pkg.name}\u0000${pkg.version ?? ""}`}
              projectId={project.id}
              branch={branch}
              choice={pkg}
              installed={installedPackages.targets}
              blocked={
                !canWrite
                  ? t("packages:page.install.readers")
                  : protectedBy
                    ? t("packages:page.install.protectedBranch")
                    : undefined
              }
              onClose={() => setPkg(undefined)}
              from={pkg.back?.name}
              onBack={() => setPkg(pkg.back)}
              onOpenPackage={(name) => setPkg({ name, back: pkg })}
            />
          </Suspense>
        ) : path && drafts.data ? (
          <PaneLife key={JSON.stringify([branch, path])} waiting={paneGone}>
            <FilePane
              key={`${branch}\u0000${path}`}
              project={project}
              branch={branch}
              path={path}
              summary={drafts.data.drafts.find((draft) => draft.path === path)}
              discarded={discards}
              onGiveUpNew={giveUpNew(path)}
              readOnlyBranch={
                !canWrite
                  ? t("workspace.reader")
                  : protectedBy
                    ? t("workspace.protectedBranch")
                    : undefined
              }
              languageServer={
                guestFile === undefined
                  ? { ...languageServer, lint: lintServer.client }
                  : guestServer
              }
              at={at}
              onArrived={onArrived}
              onOpen={onOpen}
              onNewWorkflow={() => setCreating("workflow")}
              onErrors={countErrors}
              installDue={moduleDue}
              silent={path !== undefined && silentFor(path)}
              onProblems={takeProblems}
            />
          </PaneLife>
        ) : path ? (
          <div className="p-6">
            <QueryState query={drafts} loading={t("drafts.reading")} error={draftsFailed}>
              {() => null}
            </QueryState>
          </div>
        ) : (
          // Only its content scrolls: the grid is as tall as the screen, so what it holds must
          // not push the page (test of 2026-12-21).
          <div data-scroll="" className="min-h-0 flex-1 overflow-auto">
            <EditorHome
              project={project}
              workspace={workspace}
              branch={branch}
              drafts={drafts.data?.drafts}
              draftsFailed={draftsFailed}
              protectedBy={protectedBy?.name}
              creationRefused={creationRefused}
              onBranch={onBranch}
              onChanges={() => setChanges(true)}
              onNewWorkflow={() => createFromHome("workflow")}
              onNewFunction={() => createFromHome("function")}
              onNewEvent={() => createFromHome("event")}
              onNewTable={() => createFromHome("table")}
              onNewPage={() => setNewPage(true)}
              onRetire={(file) => setRetiring({ path: file, open: true })}
            />
          </div>
        )}
      </section>
      {drafts.data && (
        <NewPageDialog
          projectId={project.id}
          branch={branch}
          drafts={drafts.data}
          taken={filesWithDrafts(branchFiles.data?.paths ?? [], drafts.data.drafts)}
          open={newPage}
          onOpenChange={setNewPage}
          onCreated={(page) => {
            setNewPage(false);
            onOpen(page);
          }}
        />
      )}
      {retiring && (
        <DeleteFileDialog
          projectId={project.id}
          environments={project.environments}
          applications={project.applications}
          path={retiring.path}
          branch={branch}
          drafts={marks}
          open={retiring.open}
          onOpenChange={(open) => setRetiring({ ...retiring, open })}
          onDelete={deleteFiles}
          onShow={(file, line) => {
            setRetiring({ ...retiring, open: false });
            onOpen(file, { line, character: 0 });
          }}
        />
      )}
      {drafts.data && (
        <ChangesDialog
          project={project}
          branch={branch}
          drafts={drafts.data}
          open={changes}
          onOpenChange={setChanges}
          onOpenFile={(file, at) => {
            setChanges(false);
            onOpen(file, at);
          }}
          giveUpNew={giveUpNew}
          onDiscarded={(file) => {
            if (file === path) setDiscards((count) => count + 1);
          }}
          languageServer={languageServer.client}
          typeStatus={languageServer.client ? languageServer.status : undefined}
          onRetryTypeChecks={(again) => languageServer.reconnect(again)}
          moduleDue={moduleDue}
        />
      )}
      {drafts.data && (
        <NewRouteInFolderDialog
          project={project}
          branch={branch}
          folder={place ?? (path ? folderOf(path) : firstApi ? `apps/${firstApi.slug}/src` : "")}
          drafts={drafts.data}
          open={creating === "route"}
          onOpenChange={(open) => setCreating(open ? "route" : undefined)}
          onCreated={(file) => {
            setCreating(undefined);
            onOpen(file);
          }}
        />
      )}
      {drafts.data &&
        (
          [
            ["workflow", NewWorkflowDialog],
            ["function", NewFunctionDialog],
            ["event", NewEventDialog],
            ["table", NewTableDialog],
            ["module", NewModuleDialog],
          ] as const
        ).map(([kind, NewDialog]) => (
          <NewDialog
            key={kind}
            projectId={project.id}
            branch={branch}
            folder={
              place ??
              (path ? folderOf(path) : fromHome && firstApi ? `apps/${firstApi.slug}/src` : "")
            }
            drafts={drafts.data}
            open={creating === kind}
            onOpenChange={(open) => {
              setCreating(open ? kind : undefined);
              if (!open) setFromHome(false);
            }}
            onCreated={(file) => {
              setCreating(undefined);
              setFromHome(false);
              onOpen(file);
            }}
          />
        ))}
    </div>
  );
}
