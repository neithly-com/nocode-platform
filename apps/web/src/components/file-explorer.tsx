import { ContextMenu } from "@base-ui/react/context-menu";
import { repositoryPathSchema } from "@repo/schemas";
import { useQueries, useQuery } from "@tanstack/react-query";
import {
  AppWindow,
  Blocks,
  BookOpen,
  Boxes,
  ChevronRight,
  CircleX,
  CodeXml,
  Cog,
  Container,
  Copy,
  Database,
  File,
  FileBraces,
  FileCode,
  FileCog,
  FileLock,
  FilePlus,
  FileSpreadsheet,
  FileText,
  FlaskConical,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Globe,
  Image,
  KeyRound,
  LayoutGrid,
  Link2,
  Lock,
  type LucideIcon,
  Package,
  Palette,
  PencilLine,
  Route,
  Scale,
  Server,
  SquareFunction,
  SquareTerminal,
  Table,
  Trash2,
  Workflow,
  Wrench,
  Zap,
} from "lucide-react";
import {
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { getReadRepositoryTreeQueryOptions } from "#src/api/generated/api";
import type { Project, RepositoryTree } from "#src/api/generated/api.schemas";
import { DeleteFileDialog } from "#src/components/delete-file-dialog";
import type { DeletionPlan } from "#src/components/deletion-plan";
import { MoveFileDialog } from "#src/components/move-file-dialog";
import { sourceOf } from "#src/components/new-element";
import { repositoryRefusal } from "#src/components/repository-settings";
import { CutText } from "#src/components/ui/cut-text";
import { Input } from "#src/components/ui/input";
import { menuItem } from "#src/components/ui/menu";
import { Separator } from "#src/components/ui/separator";
import type { CodeTarget } from "#src/components/use-code-commands";
import { i18n } from "#src/i18n/i18n";
import { wordsOf } from "#src/i18n/words";
import { statusOf } from "#src/lib/api-error";
import { fileName, folderOf, isSecondary, readOnlyReason } from "#src/lib/editor/files";
import { usePreference } from "#src/lib/preferences";
import { useCanWrite } from "#src/lib/rights";
import { useToast } from "#src/lib/toasts";
import { copyAndAnnounce } from "#src/lib/ui/clipboard";
import { usePressToDrag } from "#src/lib/ui/press-to-drag";
import { cn } from "#src/lib/utils";

type TreeEntry = RepositoryTree["entries"][number];

/** What a draft does to a file, and whether it needs a merge or holds conflicts. */
export interface DraftMark {
  kind: "added" | "modified" | "deleted";
  attention: boolean;
}

const LETTERS = { added: "A", modified: "M", deleted: "D" } as const;
const WORDS = wordsOf(["added", "modified", "deleted"], (kind) =>
  i18n.t(`editor:explorer.kinds.${kind}`),
);

/**
 * A line of the tree: an entry, what stands for the content of a folder not read yet, or the field
 * that names a new file in a folder, or a file renamed in place of its row, with the names its
 * folder has.
 */
type Row =
  | { kind: "entry"; entry: TreeEntry; level: number; setSize: number; position: number }
  | { kind: "loading" | "failed"; folder: string; level: number }
  | {
      kind: "new";
      /** What the field names: a file, or a folder. */
      what: "file" | "folder";
      folder: string;
      level: number;
      taken: ReadonlyMap<string, TreeEntry["type"]>;
    }
  | {
      kind: "rename";
      entry: TreeEntry;
      level: number;
      taken: ReadonlyMap<string, TreeEntry["type"]>;
    };

/**
 * What a file is, by its name, the first that matches: the elements of the tool by their suffix
 * (ADR 0020) and the NestJS files, as the explorer of the mockup draws them (V3-explorateur), then
 * the tests, the files a tool knows by name, and the rest by their extension.
 */
const KINDS: [name: RegExp, icon: LucideIcon][] = [
  [/.workflow.ts$/, Workflow],
  [/.function.ts$/, SquareFunction],
  [/.event.ts$/, Zap],
  [/.table.ts$/, Table],
  [/.module.ts$/, Blocks],
  [/.controller.ts$/, Route],
  [/.service.ts$/, Cog],
  [/.(test|spec).[cm]?[jt]sx?$/, FlaskConical],
  [/^package.json$/, Package],
  [/^(pnpm-lock.yaml|package-lock.json|yarn.lock|bun.lockb?)$/, FileLock],
  [/^(Dockerfile.*|.dockerignore|(docker-)?compose(..+)?.ya?ml)$/, Container],
  [/^.env/, KeyRound],
  [/^.git(ignore|attributes|modules)$/, GitBranch],
  [/^(README|CHANGELOG)(..+)?$/i, BookOpen],
  [/^(LICEN[CS]E|COPYING)(..+)?$/i, Scale],
  [
    /^(tsconfig.*.json|.+.config.[cm]?[jt]s|turbo.jsonc?|nest-cli.json|pnpm-workspace.yaml|lefthook.ya?ml|.[a-z]+rc(.[a-z]+)?|.editorconfig)$/,
    FileCog,
  ],
  [/.[cm]?[jt]sx?$/, FileCode],
  [/.jsonc?$/, FileBraces],
  [/.(md|mdx|txt)$/, FileText],
  [/.(ya?ml|toml|ini)$/, FileCog],
  [/.sql$/, Database],
  [/.(css|scss)$/, Palette],
  [/.(png|jpe?g|gif|webp|avif|ico|svg)$/, Image],
  [/.(html?|xml)$/, CodeXml],
  [/.(sh|ps1|bat|cmd)$/, SquareTerminal],
  [/.(csv|tsv)$/, FileSpreadsheet],
];

/** The icon of a file by its name, as the explorer draws it. */
export function fileIconOf(name: string) {
  return KINDS.find(([pattern]) => pattern.test(name))?.[1] ?? File;
}

/** The folders at the root that hold one thing, by name (lot 6 of the big test). */
const FOLDERS_AT_ROOT = new Map<string, LucideIcon>([
  ["apps", LayoutGrid],
  ["packages", Boxes],
  ["tooling", Wrench],
  ["docker", Container],
  ["scripts", SquareTerminal],
  ["docs", BookOpen],
]);

/** An application of the project, which its folder `apps/<slug>` draws by its type. */
export interface ExplorerApplication {
  slug: string;
  name: string;
  type: string;
}

/**
 * The icon of a folder by what it holds: an application by its type, the folders of the monorepo
 * at its root, a database package; any other, open or closed.
 */
function folderIconOf(
  path: string,
  expanded: boolean,
  applications: readonly ExplorerApplication[],
) {
  const parts = path.split("/");
  if (parts.length === 2 && parts[0] === "apps") {
    const application = applications.find((candidate) => candidate.slug === parts[1]);
    if (application) return application.type === "web" ? AppWindow : Server;
  }
  const known = parts.length === 1 ? FOLDERS_AT_ROOT.get(path) : undefined;
  if (known) return known;
  if (parts.at(-1) === "db") return Database;
  return expanded ? FolderOpen : Folder;
}

function iconOf(entry: TreeEntry, expanded: boolean, applications: readonly ExplorerApplication[]) {
  if (entry.type === "folder") return folderIconOf(entry.path, expanded, applications);
  if (entry.type === "symlink") return Link2;
  if (entry.type === "submodule") return Package;
  return fileIconOf(entry.name);
}

/**
 * What is wrong with the name of a new file in a folder, if anything, checked as it is typed: a
 * path the API would refuse, or a name its folder has. A name with « / » makes its folders, which
 * may be there already; what is in them is not read here, and the API says it.
 */
function nameProblem(folder: string, name: string, taken: ReadonlyMap<string, TreeEntry["type"]>) {
  if (name === "") return undefined;
  if (!repositoryPathSchema.safeParse(folder === "" ? name : `${folder}/${name}`).success) {
    return i18n.t("editor:explorer.badName");
  }
  const first = name.split("/")[0]!;
  const there = taken.get(first);
  if (there === undefined || (there === "folder" && first !== name)) return undefined;
  if (there === "folder") return i18n.t("editor:explorer.folderExists");
  return first === name
    ? i18n.t("editor:explorer.fileExists")
    : i18n.t("editor:explorer.nameTaken", { name: first });
}

/** The icon of the file, or the folder, a new name makes, as its row will draw it. */
function iconOfName(name: string, what: "file" | "folder") {
  const Icon = what === "folder" ? Folder : name === "" ? File : fileIconOf(fileName(name));
  return <Icon aria-hidden className="mt-1 size-4 shrink-0 text-muted-foreground" />;
}

/**
 * The field that names a file in its folder of the tree (F-deplacer): a new one, a new folder, or a
 * file renamed, its name selected but for its extension. Enter creates or renames it, Escape gives it up, and
 * so does leaving it empty, or as it was. Its keys are its own, never the tree's.
 */
function NameField({
  folder,
  level,
  taken,
  input,
  what = "file",
  renaming,
  onSubmit,
  onCancel,
}: {
  folder: string;
  level: number;
  taken: ReadonlyMap<string, TreeEntry["type"]>;
  input: RefObject<HTMLInputElement | null>;
  /** What a new name makes. */
  what?: "file" | "folder";
  /** The file renamed; none for a new file. */
  renaming?: TreeEntry | undefined;
  /** Creates or renames the file, by its path: the field goes once it is, or says why not. */
  onSubmit: (path: string) => Promise<void>;
  /** Gives the field up; the focus goes back to the tree when the keyboard asked it. */
  onCancel: (refocus: boolean) => void;
}) {
  const { t } = useTranslation("editor");
  const [name, setName] = useState(renaming?.name ?? "");
  const [sending, setSending] = useState(false);
  const [refused, setRefused] = useState<string>();
  const id = useId();
  const naming = renaming ? "rename" : what;
  const trimmed = name.trim();
  const unchanged = trimmed === "" || trimmed === renaming?.name;
  const shown = nameProblem(folder, trimmed, taken) ?? refused;
  useEffect(() => {
    const field = input.current;
    field?.focus();
    // Renamed, a file keeps its extension, as one types its name over the rest.
    if (field && renaming) {
      const dot = renaming.name.lastIndexOf(".");
      field.setSelectionRange(0, dot > 0 ? dot : renaming.name.length);
    }
  }, [input, renaming]);
  const create = () => {
    if (sending) return;
    if (renaming && trimmed === renaming.name) {
      onCancel(true);
      return;
    }
    if (unchanged || shown !== undefined) return;
    setSending(true);
    onSubmit(folder === "" ? trimmed : `${folder}/${trimmed}`).catch((error: unknown) => {
      setRefused(t(`explorer.naming.${naming}.refused`, { reason: repositoryRefusal(error) }));
      setSending(false);
    });
  };
  return (
    <div
      style={{ paddingLeft: `${(level - 1) * 0.875 + 0.5}rem` }}
      className="flex items-start gap-1.5 py-1 pr-2"
    >
      <ChevronRight aria-hidden className="invisible mt-1 size-3.5 shrink-0" />
      {iconOfName(trimmed, renaming ? "file" : what)}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <Input
          ref={input}
          value={name}
          readOnly={sending}
          aria-label={
            renaming
              ? t("explorer.newNameOf", { name: renaming.name })
              : t(what === "folder" ? "explorer.folderNameIn" : "explorer.fileNameIn", {
                  folder: folder === "" ? t("explorer.root") : folder,
                })
          }
          aria-invalid={shown !== undefined || undefined}
          aria-describedby={`${id}-note`}
          autoComplete="off"
          spellCheck={false}
          className="h-6 px-1.5"
          onChange={(event) => {
            setName(event.target.value);
            setRefused(undefined);
          }}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Enter") {
              event.preventDefault();
              create();
            } else if (event.key === "Escape" && !sending) {
              event.preventDefault();
              onCancel(true);
            }
          }}
          onBlur={() => {
            if (unchanged && !sending) onCancel(false);
          }}
          // The browser's own menu, to paste a name: never that of the explorer.
          onContextMenu={(event) => event.stopPropagation()}
        />
        <p
          id={`${id}-note`}
          className={cn("text-xs", shown ? "text-destructive" : "text-muted-foreground")}
        >
          {shown ?? t(`explorer.naming.${naming}.${sending ? "sending" : "hint"}`)}
        </p>
      </div>
    </div>
  );
}

const ITEM = cn(
  menuItem,
  "data-disabled:opacity-50 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground",
);

function MenuItem({
  icon,
  label,
  shortcut,
  disabled = false,
  describedBy,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  /** The key that does it in the tree, shown beside it, not in its name. */
  shortcut?: string;
  disabled?: boolean;
  /** The id of what says why it is disabled. */
  describedBy?: string | undefined;
  onClick: () => void;
}) {
  return (
    <ContextMenu.Item
      className={ITEM}
      disabled={disabled}
      aria-describedby={disabled ? describedBy : undefined}
      aria-keyshortcuts={shortcut}
      onClick={onClick}
    >
      {icon}
      <span className="flex-1">{label}</span>
      {shortcut && (
        <kbd aria-hidden className="font-sans text-xs text-muted-foreground">
          {shortcut}
        </kbd>
      )}
    </ContextMenu.Item>
  );
}

/** What a move changed besides the file: the imports it named again, and whether all were. */
export interface MoveOutcome {
  /** The imports named again, in how many files, the file moved among them. */
  imports: number;
  files: number;
  /** Every file that could import it was searched: none was left out. */
  complete: boolean;
}

/** A move the explorer made, to undo, or why one, or its undoing, was refused. */
type MoveNotice =
  | { branch: string; from: string; to: string; undoing: boolean; outcome?: MoveOutcome }
  | { branch: string; failed: string };

/** What a move did to the imports, in a sentence or two; nothing when it changed none. */
function importsSentence({ imports, files, complete }: MoveOutcome) {
  const rewritten =
    imports === 0
      ? ""
      : ` ${i18n.t("editor:explorer.imports", {
          count: imports,
          files: i18n.t("editor:files.count", { count: files }),
        })}`;
  const left = complete ? "" : ` ${i18n.t("editor:explorer.partial")}`;
  return rewritten + left;
}

/** What a move did, in a sentence: a file renamed, moved to a folder, or both. */
function movedSentence(from: string, to: string) {
  if (folderOf(from) === folderOf(to))
    return i18n.t("editor:explorer.renamed", { file: fileName(from), to: fileName(to) });
  if (fileName(from) === fileName(to)) {
    const folder = folderOf(to);
    return i18n.t("editor:explorer.movedIn", {
      file: fileName(from),
      folder: folder === "" ? i18n.t("editor:explorer.root") : folder,
    });
  }
  return i18n.t("editor:explorer.movedTo", { file: fileName(from), path: to });
}

/**
 * The files of a branch, as a tree that reads each folder once it is opened. The keyboard moves
 * in it as in any tree: up and down, right to open or go in, left to close or go up, Enter to open
 * a file. A file with a draft carries its letter (A, M, D); a file written by a tool, a lock. The
 * secondary files are greyed, hidden or shown as the others, as the viewer set it. A right click,
 * or the menu key, opens the menu of a row (F-deplacer): a new workflow, file or folder in its folder, a
 * folder made a module, its path copied, a file renamed (F2 too), moved or deleted; under the rows, those of the root. A file
 * dragged onto a folder, or under the rows, moves there; a notice says each move, and the imports
 * it named again, with « Annuler ».
 */
export function FileExplorer({
  projectId,
  environments,
  branch,
  applications = [],
  selected,
  marks,
  errors,
  expanded,
  readOnly = false,
  newFile,
  onToggle,
  onOpen,
  onPlace,
  onCreateFile,
  onCreateFolder,
  onNewWorkflow,
  onNewRoute,
  onNewFunction,
  onNewEvent,
  onNewTable,
  onMakeModule,
  onDeleteFile,
  onMoveFile,
}: {
  projectId: string;
  /** Those of the project: a file deleted may hold the code of their runs. */
  environments: Project["environments"];
  branch: string;
  /** The applications of the project, whose folders show their type. */
  applications?: readonly ExplorerApplication[];
  /** The file open in the editor. */
  selected: string | undefined;
  /** The drafts of the branch, by path. */
  marks: ReadonlyMap<string, DraftMark>;
  /** The errors TypeScript found in each file opened, by path: a file with none is not in it. */
  errors?: ReadonlyMap<string, number> | undefined;
  expanded: ReadonlySet<string>;
  /** Nothing is created on the branch: it is protected, or its drafts are not read yet. */
  readOnly?: boolean;
  /** A file to name in a folder, asked from outside the tree, which opens it: a new one each time. */
  newFile?: { folder: string } | undefined;
  onToggle: (folder: string, open: boolean) => void;
  /** Opens a file, by its path; at a place of it, if given. */
  onOpen: (path: string, at?: CodeTarget) => void;
  /** The folder of the row the keyboard or the pointer went to: where a new element goes. */
  onPlace?: (folder: string) => void;
  /** Creates an empty file, by its path: settles once its draft is saved, or is refused. */
  onCreateFile?: (path: string) => Promise<void>;
  /** Creates a folder, by its path: settles once what holds it is saved, or is refused. */
  onCreateFolder?: (path: string) => Promise<void>;
  /** Opens the dialog of a new workflow, in a folder. */
  onNewWorkflow?: (folder: string) => void;
  /** Opens the dialog of a new route, in a folder. */
  onNewRoute?: (folder: string) => void;
  /** Opens the dialog of a new function, in a folder. */
  onNewFunction?: (folder: string) => void;
  /** Opens the dialog of a new event, in a folder. */
  onNewEvent?: (folder: string) => void;
  /** Opens the dialog of a new table: it goes in the tables of the project, wherever asked. */
  onNewTable?: (folder: string) => void;
  /** Opens the dialog that makes a folder of an application a NestJS module. */
  onMakeModule?: (folder: string) => void;
  /**
   * Deletes a file, by its path, with what its deletion takes out of the files that listed it:
   * settles once it is deleted, or is refused.
   */
  onDeleteFile?: (files: string[], plan: DeletionPlan) => Promise<void>;
  /**
   * Moves a file, from its path to another: settles once it is moved, with the imports it named
   * again, or is refused.
   */
  onMoveFile?: (from: string, to: string) => Promise<MoveOutcome | void>;
}) {
  const { t } = useTranslation("editor");
  const secondaryFiles = usePreference((preferences) => preferences.secondaryFiles);
  // Hidden, a secondary file still shows when it is open or has a draft, and so do its folders:
  // what the viewer works on never goes out of the tree.
  const kept = (path: string) =>
    [selected, ...marks.keys()].some(
      (held) => held !== undefined && (held === path || held.startsWith(`${path}/`)),
    );
  const folders = ["", ...expanded];
  const queries = useQueries({
    queries: folders.map((path) =>
      getReadRepositoryTreeQueryOptions(
        projectId,
        { branch, path },
        { query: { staleTime: 30_000 } },
      ),
    ),
  });
  const byFolder = new Map(folders.map((path, index) => [path, queries[index]!]));
  // The folder where a new file is named, on its branch: another branch has its own tree.
  const [naming, setNaming] = useState<{
    branch: string;
    folder: string;
    what: "file" | "folder";
  }>();
  const namingIn = naming?.branch === branch ? naming.folder : undefined;
  // The file renamed in its row, on its branch.
  const [renaming, setRenaming] = useState<{ branch: string; path: string }>();
  const renamingPath = renaming?.branch === branch ? renaming.path : undefined;
  const [named, setNamed] = useState(newFile);
  if (newFile !== named) {
    setNamed(newFile);
    if (newFile) {
      setRenaming(undefined);
      setNaming({ branch, folder: newFile.folder, what: "file" });
    }
  }

  const rows: Row[] = [];
  const walk = (folder: string, level: number) => {
    const query = byFolder.get(folder);
    const prefix = folder === "" ? "" : `${folder}/`;
    // A folder only drafts make is not on the branch (404): what they add shows in it all the same.
    const draftsOnly =
      query?.data === undefined &&
      statusOf(query?.error) === 404 &&
      [...marks].some(([path, mark]) => mark.kind === "added" && path.startsWith(prefix));
    if (!query?.data && !draftsOnly) {
      rows.push({ kind: query?.isError ? "failed" : "loading", folder, level });
      return;
    }
    // A file a draft creates is not on the branch yet: it shows in its folder all the same, and so
    // do the folders on its path.
    const read = query?.data?.entries ?? [];
    const known = new Set(read.map((entry) => entry.path));
    const added = new Map<string, TreeEntry>();
    for (const [path, mark] of marks) {
      if (mark.kind !== "added" || !path.startsWith(prefix)) continue;
      const rest = path.slice(prefix.length);
      const slash = rest.indexOf("/");
      const child = slash === -1 ? path : prefix + rest.slice(0, slash);
      if (known.has(child) || added.has(child)) continue;
      added.set(
        child,
        slash === -1
          ? { name: rest, path, type: "file", size: null }
          : { name: rest.slice(0, slash), path: child, type: "folder", size: null },
      );
    }
    // In the order of the executor: folders first, then files, by name.
    const all =
      added.size === 0
        ? read
        : [...read, ...added.values()].toSorted(
            (a, b) =>
              Number(b.type === "folder") - Number(a.type === "folder") ||
              a.name.localeCompare(b.name),
          );
    const entries = all.filter(
      (entry) => kept(entry.path) || secondaryFiles !== "hidden" || !isSecondary(entry.path),
    );
    // The field of a new file, first in its folder; a hidden file keeps its name all the same.
    if (naming && namingIn === folder) {
      const taken = new Map(all.map((entry) => [entry.name, entry.type] as const));
      rows.push({ kind: "new", what: naming.what, folder, level, taken });
    }
    entries.forEach((entry, index) => {
      if (entry.path === renamingPath) {
        const taken = new Map(
          all.flatMap((other) => (other === entry ? [] : [[other.name, other.type] as const])),
        );
        rows.push({ kind: "rename", entry, level, taken });
        return;
      }
      rows.push({ kind: "entry", entry, level, setSize: entries.length, position: index + 1 });
      if (entry.type === "folder" && expanded.has(entry.path)) walk(entry.path, level + 1);
    });
  };
  walk("", 1);
  const entries = rows.flatMap((row) => (row.kind === "entry" ? [row] : []));
  // The folders in the tree, those drafts make too: where a file can be moved.
  const knownFolders = entries
    .flatMap((row) => (row.entry.type === "folder" ? [row.entry.path] : []))
    .toSorted();

  const [focused, setFocused] = useState<string>();
  const tree = useRef<HTMLDivElement>(null);
  // The row that takes the Tab: the one the keyboard was on, the open file, or the first.
  const current =
    entries.find((row) => row.entry.path === focused)?.entry.path ??
    entries.find((row) => row.entry.path === selected)?.entry.path ??
    entries[0]?.entry.path;

  const rowOf = (path: string) =>
    tree.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`) ?? undefined;

  const focus = (path: string) => {
    setFocused(path);
    tree.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`)?.focus();
  };

  // The open file in sight once its folders are read: once per file of a branch, not each time
  // a folder opens, which would undo the scrolling of the viewer.
  const scrolledTo = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (selected === undefined) return;
    const key = `${branch}\u0000${selected}`;
    if (scrolledTo.current === key) return;
    const row = tree.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(selected)}"]`);
    if (!row) return;
    scrolledTo.current = key;
    row.scrollIntoView({ block: "nearest" });
  }, [branch, selected, rows.length]);

  const activate = (entry: TreeEntry) => {
    if (entry.type === "folder") onToggle(entry.path, !expanded.has(entry.path));
    else if (entry.type !== "submodule") onOpen(entry.path);
  };

  // The row the menu opened on; none under the rows, where the menu is that of the root.
  const [menuOn, setMenuOn] = useState<TreeEntry>();
  const menuFolder =
    menuOn === undefined ? "" : menuOn.type === "folder" ? menuOn.path : folderOf(menuOn.path);
  // A workflow, a function or an event lives in the source of an application: offered in the
  // package of the database, it had no place there (test of 2026-12-13, J41). A table goes in
  // that package from anywhere.
  const inSource = sourceOf(menuFolder) !== undefined;
  // A table is declared in the code: drizzle-kit writes the folders of the migrations.
  const inMigrations = /(^|\/)migrations(\/|$)/.test(menuFolder);
  // A reader is offered what reads alone; on a protected branch, the rest stays, greyed.
  const canWrite = useCanWrite();
  // What to delete, once « Supprimer » asked, with the drafts as they were then: kept while its
  // dialog closes, when those deleted or given up would change what the dialog says.
  const [deleting, setDeleting] = useState<{
    path: string;
    folder: boolean;
    drafts: ReadonlyMap<string, DraftMark>;
    open: boolean;
  }>();
  // What the menu can delete: a folder, or a file, not one a tool writes, nor one deleted already.
  const deletable =
    menuOn?.type === "folder" ||
    (menuOn?.type === "file" &&
      readOnlyReason(menuOn.path) === undefined &&
      marks.get(menuOn.path)?.kind !== "deleted");
  // The folder the menu opened on, read when it is not open yet: as one, the same request. A
  // closed folder that had its module was offered « En faire un module… » (test of 2026-12-13,
  // J27); a folder only drafts make is not on the branch (404), its drafts are all it holds.
  const menuTree = useQuery(
    getReadRepositoryTreeQueryOptions(
      projectId,
      { branch, path: menuOn?.type === "folder" ? menuOn.path : "" },
      { query: { enabled: menuOn?.type === "folder", staleTime: 30_000 } },
    ),
  );
  const menuFolderRead = menuTree.data !== undefined || statusOf(menuTree.error) === 404;
  // A folder that is a module already: the menu does not offer to make it one.
  const isModule =
    menuOn?.type === "folder" &&
    [
      ...(menuTree.data?.entries ?? []).map((entry) => entry.path),
      ...[...marks].flatMap(([path, mark]) => (mark.kind === "added" ? [path] : [])),
    ].some(
      (path) =>
        folderOf(path) === menuOn.path &&
        path.endsWith(".module.ts") &&
        marks.get(path)?.kind !== "deleted",
    );
  // What can be made a module: a folder under the source of an application, read, with no module.
  const modulable =
    !readOnly &&
    onMakeModule !== undefined &&
    menuOn?.type === "folder" &&
    /^apps\/[^/]+\/src\/./.test(menuOn.path) &&
    menuFolderRead &&
    !isModule;
  // What can be renamed or moved: the same, on a branch that takes drafts.
  const movable = (entry: TreeEntry | undefined): entry is TreeEntry =>
    !readOnly &&
    onMoveFile !== undefined &&
    entry?.type === "file" &&
    readOnlyReason(entry.path) === undefined &&
    marks.get(entry.path)?.kind !== "deleted";
  // Why the entry is not renamed, moved or deleted: greyed without a word, they left one to guess
  // (test of 2026-12-15). On a branch that takes no drafts, the editor says it above.
  const whyId = useId();
  const why =
    readOnly || menuOn === undefined
      ? undefined
      : menuOn.type === "folder"
        ? t("explorer.whyFolder")
        : menuOn.type === "file" && marks.get(menuOn.path)?.kind === "deleted"
          ? t("explorer.whyDeleted")
          : menuOn.type === "file"
            ? readOnlyReason(menuOn.path)
            : undefined;
  const describedBy = why === undefined ? undefined : whyId;
  // A file to move, once « Déplacer vers… » asked: kept while its dialog closes.
  const [moving, setMoving] = useState<{ path: string; open: boolean }>();
  // Where the file of the dialog went: its row takes the focus as the dialog closes, which may be
  // after the row showed and took it already.
  const movedTo = useRef<string>(undefined);
  // The file dragged from its row, and the folder it would go to, the root being "".
  const [dragging, setDragging] = useState<string>();
  // One press at a time in the tree: its start says whether the drag of its row may begin.
  const press = usePressToDrag();
  const [dropOn, setDropOn] = useState<string>();
  const [notice, setNotice] = useState<MoveNotice>();
  const shownNotice = notice?.branch === branch ? notice : undefined;
  // A move said as a toast, with « Annuler », closed by hand or by time (#471).
  useToast(
    "file-move",
    shownNotice && {
      text:
        "failed" in shownNotice
          ? shownNotice.failed
          : movedSentence(shownNotice.from, shownNotice.to) +
            (shownNotice.outcome ? importsSentence(shownNotice.outcome) : ""),
      tone: "failed" in shownNotice ? "error" : "info",
      ...(!("failed" in shownNotice) && {
        action: {
          label: shownNotice.undoing ? t("explorer.undoing") : t("explorer.undo"),
          disabled: shownNotice.undoing,
          onClick: () => void undoMove(shownNotice),
        },
      }),
      closeLabel: t("explorer.closeNotice"),
      onClose: () => setNotice(undefined),
    },
  );
  // What an item of the menu opened, which takes the focus once it closes.
  const opened = useRef<"field" | "dialog">(undefined);
  const field = useRef<HTMLInputElement>(null);
  // The file just created, moved, or moved back: its row takes the focus once it shows.
  const created = useRef<string>(undefined);
  const shown = entries.map((row) => row.entry.path).join("\n");
  useEffect(() => {
    if (created.current === undefined) return;
    const row = tree.current?.querySelector<HTMLElement>(
      `[data-path="${CSS.escape(created.current)}"]`,
    );
    if (!row) return;
    created.current = undefined;
    row.focus();
  }, [shown, notice]);

  const startNaming = (folder: string, what: "file" | "folder" = "file") => {
    if (folder !== "" && !expanded.has(folder)) onToggle(folder, true);
    setRenaming(undefined);
    setNaming({ branch, folder, what });
  };
  const stopNaming = (refocus: boolean) => {
    const folder = namingIn;
    setNaming(undefined);
    if (!refocus) return;
    if (folder) focus(folder);
    else tree.current?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]')?.focus();
  };
  const createFile = async (path: string) => {
    await (naming?.what === "folder" ? onCreateFolder : onCreateFile)?.(path);
    created.current = path;
    setNaming(undefined);
  };

  const startRenaming = (path: string) => {
    setNaming(undefined);
    setRenaming({ branch, path });
  };
  const stopRenaming = (refocus: boolean) => {
    const path = renamingPath;
    setRenaming(undefined);
    // Its row is back once the field goes.
    if (refocus && path) {
      setFocused(path);
      created.current = path;
    }
  };
  // A move, by the field, the dialog or a drop: the notice says it, to undo it.
  const moveFile = async (from: string, to: string) => {
    const outcome = await onMoveFile?.(from, to);
    created.current = to;
    setNotice({ branch, from, to, undoing: false, ...(outcome ? { outcome } : {}) });
  };
  const renameFile = async (to: string) => {
    if (renamingPath === undefined) return;
    await moveFile(renamingPath, to);
    setRenaming(undefined);
  };
  // « Annuler »: the same move the other way, which gives the file back its draft as it was.
  const undoMove = async (moved: { from: string; to: string }) => {
    setNotice({ branch, ...moved, undoing: true });
    try {
      await onMoveFile?.(moved.to, moved.from);
      created.current = moved.from;
      setNotice(undefined);
    } catch (error) {
      setNotice({
        branch,
        failed: t("explorer.undoRefused", { reason: repositoryRefusal(error) }),
      });
    }
  };
  /**
   * Where a file dropped on an element of the tree goes: the folder of its row, that of a file's
   * row, the root under the rows; none where the file is already.
   */
  const dropFolder = (target: EventTarget) => {
    if (dragging === undefined) return undefined;
    const row = target instanceof Element ? target.closest<HTMLElement>("[data-path]") : null;
    const entry = entries.find((candidate) => candidate.entry.path === row?.dataset.path)?.entry;
    const folder =
      entry === undefined ? "" : entry.type === "folder" ? entry.path : folderOf(entry.path);
    return folder === folderOf(dragging) ? undefined : folder;
  };
  /**
   * A file of the tree dragged over it: a folder takes it, a file's folder, or the root. On
   * `dragenter` too: a browser refuses a drop when the event just before it was not cancelled, and
   * that is a `dragenter` each time the pointer comes on another row, or the tree moves one under
   * it.
   */
  const take = (event: DragEvent) => {
    const folder = dropFolder(event.target);
    setDropOn(folder);
    if (folder === undefined) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = entries.findIndex((row) => row.entry.path === current);
    const row = entries[index];
    if (!row) return;
    const { entry } = row;
    const isOpen = entry.type === "folder" && expanded.has(entry.path);
    let next: string | undefined;
    switch (event.key) {
      case "ArrowDown":
        next = entries[index + 1]?.entry.path;
        break;
      case "ArrowUp":
        next = entries[index - 1]?.entry.path;
        break;
      case "Home":
        next = entries[0]?.entry.path;
        break;
      case "End":
        next = entries.at(-1)?.entry.path;
        break;
      case "ArrowRight":
        if (entry.type !== "folder") return;
        if (!isOpen) onToggle(entry.path, true);
        else if (entries[index + 1]?.level === row.level + 1) next = entries[index + 1]!.entry.path;
        break;
      case "ArrowLeft": {
        if (isOpen) {
          onToggle(entry.path, false);
          break;
        }
        const parent = entry.path.slice(0, Math.max(0, entry.path.lastIndexOf("/")));
        if (parent !== "") next = parent;
        break;
      }
      case "Enter":
      case " ":
        activate(entry);
        break;
      case "F2":
        if (!movable(entry)) return;
        startRenaming(entry.path);
        break;
      default:
        return;
    }
    event.preventDefault();
    if (next !== undefined) focus(next);
  };

  const treeView = (
    // The tree takes the keys of its rows: each row is a treeitem, focused in turn (roving).
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- the tree role is on it
    <div
      ref={tree}
      role="tree"
      aria-label={t("explorer.filesOf", { branch })}
      onKeyDown={onKeyDown}
      onDragEnter={take}
      onDragOver={take}
      onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node && tree.current?.contains(event.relatedTarget))) {
          setDropOn(undefined);
        }
      }}
      onDrop={(event) => {
        const from = dragging;
        const folder = dropFolder(event.target);
        setDragging(undefined);
        setDropOn(undefined);
        if (from === undefined || folder === undefined) return;
        event.preventDefault();
        moveFile(from, folder === "" ? fileName(from) : `${folder}/${fileName(from)}`).catch(
          (error: unknown) =>
            setNotice({ branch, failed: t("move.refused", { reason: repositoryRefusal(error) }) }),
        );
      }}
      // All the height of the pane: a right click under the rows is one on the root, and a file
      // dropped there goes to the root.
      className={cn(
        "flex min-h-full flex-col py-1 text-sm",
        dropOn === "" && "bg-row-hover ring-2 ring-primary/60 ring-inset",
      )}
    >
      {rows.map((row) => {
        const indent = { paddingLeft: `${(row.level - 1) * 0.875 + 0.5}rem` };
        if (row.kind === "new") {
          return (
            <NameField
              key={`new:${row.what}:${row.folder}`}
              what={row.what}
              folder={row.folder}
              level={row.level}
              taken={row.taken}
              input={field}
              onSubmit={createFile}
              onCancel={stopNaming}
            />
          );
        }
        if (row.kind === "rename") {
          return (
            <NameField
              key={`rename:${row.entry.path}`}
              folder={folderOf(row.entry.path)}
              level={row.level}
              taken={row.taken}
              input={field}
              renaming={row.entry}
              onSubmit={renameFile}
              onCancel={stopRenaming}
            />
          );
        }
        if (row.kind !== "entry") {
          return (
            <div
              key={`${row.kind}:${row.folder}`}
              style={indent}
              className={cn(
                "py-1 pr-2 text-xs",
                row.kind === "failed" ? "text-destructive" : "text-muted-foreground",
              )}
            >
              {row.kind === "failed"
                ? t("explorer.folderUnread")
                : row.folder === ""
                  ? t("explorer.readingFiles")
                  : t("explorer.readingFolder")}
            </div>
          );
        }
        const { entry } = row;
        const isFolder = entry.type === "folder";
        const isOpen = isFolder && expanded.has(entry.path);
        const Icon = iconOf(entry, isOpen, applications);
        const mark = marks.get(entry.path);
        const errorCount = isFolder ? 0 : (errors?.get(entry.path) ?? 0);
        const locked = !isFolder && readOnlyReason(entry.path) !== undefined;
        const submodule = entry.type === "submodule";
        const secondary = secondaryFiles !== "normal" && isSecondary(entry.path);
        const draggable = movable(entry);
        return (
          <CutText
            as="div"
            key={entry.path}
            title={submodule ? t("explorer.submodule") : entry.path}
            role="treeitem"
            data-path={entry.path}
            aria-level={row.level}
            aria-setsize={row.setSize}
            aria-posinset={row.position}
            aria-expanded={isFolder ? isOpen : undefined}
            aria-selected={entry.path === selected}
            aria-disabled={submodule || undefined}
            // Its name and its marks, said whole: a row's text alone leaves the marks out.
            aria-label={[
              entry.name,
              locked && t("explorer.readOnly"),
              mark && WORDS[mark.kind],
              mark?.attention && t("drafts.stale"),
              errorCount > 0 && t("explorer.errors", { count: errorCount }),
              submodule && t("explorer.submoduleMark"),
            ]
              .filter(Boolean)
              .join(", ")}
            // Greyed, it says so to a screen reader too, apart from its name.
            aria-description={secondary ? t("explorer.secondary") : undefined}
            tabIndex={entry.path === current ? 0 : -1}
            style={indent}
            draggable={draggable || undefined}
            onPointerDown={draggable ? press.onPointerDown : undefined}
            onDragStart={
              draggable
                ? (event) => {
                    if (!press.allows(event)) return;
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", entry.path);
                    setDragging(entry.path);
                  }
                : undefined
            }
            onDragEnd={() => {
              setDragging(undefined);
              setDropOn(undefined);
            }}
            onClick={() => {
              setFocused(entry.path);
              activate(entry);
            }}
            onFocus={() => {
              setFocused(entry.path);
              onPlace?.(isFolder ? entry.path : folderOf(entry.path));
            }}
            className={cn(
              "flex cursor-default items-center gap-1.5 py-1 pr-2 outline-none select-none hover:bg-row-hover focus-visible:bg-row-focus focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset pointer-coarse:min-h-11",
              entry.path === selected && "bg-selected font-medium",
              isFolder && dropOn === entry.path && "bg-row-hover ring-2 ring-primary/60 ring-inset",
              dragging === entry.path && "opacity-60",
              (submodule || (secondary && entry.path !== selected)) && "text-muted-foreground",
            )}
          >
            <ChevronRight
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground transition-transform duration-base",
                !isFolder && "invisible",
                isOpen && "rotate-90",
              )}
            />
            <Icon
              aria-hidden
              className={cn(
                "size-4 shrink-0",
                entry.path === selected ? "text-primary" : "text-muted-foreground",
              )}
            />
            <span className="min-w-0 flex-1 truncate">{entry.name}</span>
            {locked && <Lock aria-hidden className="size-3 shrink-0 text-muted-foreground" />}
            {errorCount > 0 && (
              <span
                aria-hidden
                className="flex shrink-0 items-center gap-0.5 font-mono text-xs text-destructive"
              >
                <CircleX className="size-3" />
                {errorCount}
              </span>
            )}
            {mark && (
              <span
                aria-hidden
                className={cn(
                  "shrink-0 font-mono text-xs",
                  mark.attention ? "text-destructive" : "text-status-waiting",
                )}
              >
                {LETTERS[mark.kind]}
                {mark.attention && "!"}
              </span>
            )}
          </CutText>
        );
      })}
    </div>
  );

  return (
    <>
      <ContextMenu.Root
        onOpenChange={(open, details) => {
          if (!open) return;
          // The row the right click or the menu key was on; none under the rows.
          const target = details.event.target;
          const row = target instanceof Element ? target.closest<HTMLElement>("[data-path]") : null;
          setMenuOn(entries.find((candidate) => candidate.entry.path === row?.dataset.path)?.entry);
        }}
      >
        <ContextMenu.Trigger render={treeView} />
        <ContextMenu.Portal>
          <ContextMenu.Positioner collisionPadding={8} className="z-50">
            <ContextMenu.Popup
              aria-label={t("explorer.actionsOn", { name: menuOn?.name ?? t("explorer.root") })}
              className="max-w-[calc(100vw-1rem)] min-w-56 origin-(--transform-origin) motion-popup rounded-lg border bg-popover p-1 text-sm text-popover-foreground shadow-xl outline-none"
              // Closed, the focus goes to what an item opened: the field of a new file, the dialog
              // of a new workflow, which takes it itself; else where it was.
              finalFocus={() => {
                const next = opened.current;
                opened.current = undefined;
                if (next === "dialog") return false;
                if (next === "field") return field.current ?? false;
                return true;
              }}
            >
              {canWrite && inSource && (
                <>
                  <MenuItem
                    icon={<Workflow aria-hidden />}
                    label={t("explorer.newWorkflow")}
                    disabled={readOnly || !onNewWorkflow}
                    onClick={() => {
                      opened.current = "dialog";
                      onNewWorkflow?.(menuFolder);
                    }}
                  />
                  <MenuItem
                    icon={<Globe aria-hidden />}
                    label={t("explorer.newRoute")}
                    disabled={readOnly || !onNewRoute}
                    onClick={() => {
                      opened.current = "dialog";
                      onNewRoute?.(menuFolder);
                    }}
                  />
                  <MenuItem
                    icon={<SquareFunction aria-hidden />}
                    label={t("explorer.newFunction")}
                    disabled={readOnly || !onNewFunction}
                    onClick={() => {
                      opened.current = "dialog";
                      onNewFunction?.(menuFolder);
                    }}
                  />
                  <MenuItem
                    icon={<Zap aria-hidden />}
                    label={t("explorer.newEvent")}
                    disabled={readOnly || !onNewEvent}
                    onClick={() => {
                      opened.current = "dialog";
                      onNewEvent?.(menuFolder);
                    }}
                  />
                </>
              )}
              {canWrite && !inMigrations && (
                <MenuItem
                  icon={<Table aria-hidden />}
                  label={t("explorer.newTable")}
                  disabled={readOnly || !onNewTable}
                  onClick={() => {
                    opened.current = "dialog";
                    onNewTable?.(menuFolder);
                  }}
                />
              )}
              {canWrite && (
                <>
                  <MenuItem
                    icon={<FilePlus aria-hidden />}
                    label={t("explorer.newFile")}
                    disabled={readOnly || !onCreateFile}
                    onClick={() => {
                      opened.current = "field";
                      startNaming(menuFolder);
                    }}
                  />
                  <MenuItem
                    icon={<FolderPlus aria-hidden />}
                    label={t("explorer.newFolder")}
                    disabled={readOnly || !onCreateFolder}
                    onClick={() => {
                      opened.current = "field";
                      startNaming(menuFolder, "folder");
                    }}
                  />
                  {!isModule && (
                    <MenuItem
                      icon={<Blocks aria-hidden />}
                      label={t("explorer.makeModule")}
                      disabled={!modulable}
                      onClick={() => {
                        if (menuOn?.type !== "folder") return;
                        opened.current = "dialog";
                        onMakeModule?.(menuOn.path);
                      }}
                    />
                  )}
                  <Separator className="my-1" />
                  <MenuItem
                    icon={<PencilLine aria-hidden />}
                    label={t("explorer.rename")}
                    shortcut="F2"
                    disabled={!movable(menuOn)}
                    describedBy={describedBy}
                    onClick={() => {
                      if (!menuOn) return;
                      opened.current = "field";
                      startRenaming(menuOn.path);
                    }}
                  />
                  <MenuItem
                    icon={<FolderInput aria-hidden />}
                    label={t("move.to")}
                    disabled={!movable(menuOn)}
                    describedBy={describedBy}
                    onClick={() => {
                      if (!menuOn) return;
                      opened.current = "dialog";
                      movedTo.current = undefined;
                      setMoving({ path: menuOn.path, open: true });
                    }}
                  />
                </>
              )}
              <MenuItem
                icon={<Copy aria-hidden />}
                label={t("explorer.copyPath")}
                disabled={menuOn === undefined}
                onClick={() => {
                  if (menuOn) void copyAndAnnounce(menuOn.path, t("explorer.pathCopied"));
                }}
              />
              {canWrite && (
                <>
                  <Separator className="my-1" />
                  <MenuItem
                    icon={<Trash2 aria-hidden />}
                    label={t("explorer.delete")}
                    disabled={readOnly || !onDeleteFile || !deletable}
                    describedBy={describedBy}
                    onClick={() => {
                      if (!menuOn) return;
                      opened.current = "dialog";
                      setDeleting({
                        path: menuOn.path,
                        folder: menuOn.type === "folder",
                        drafts: marks,
                        open: true,
                      });
                    }}
                  />
                </>
              )}
              {why !== undefined && (
                <p id={whyId} className="max-w-60 px-2 py-1 text-xs text-muted-foreground">
                  {why}
                </p>
              )}
            </ContextMenu.Popup>
          </ContextMenu.Positioner>
        </ContextMenu.Portal>
      </ContextMenu.Root>
      {deleting && onDeleteFile && (
        <DeleteFileDialog
          projectId={projectId}
          environments={environments}
          applications={applications}
          path={deleting.path}
          folder={deleting.folder}
          branch={branch}
          drafts={deleting.drafts}
          open={deleting.open}
          onOpenChange={(open) => setDeleting({ ...deleting, open })}
          onDelete={onDeleteFile}
          onShow={(file, line) => {
            setDeleting({ ...deleting, open: false });
            onOpen(file, { line, character: 0 });
          }}
          // Its row, still there with its letter; a file only a draft added, gone, its folder. A
          // line shown takes the focus once its file is in the editor.
          finalFocus={() =>
            tree.current?.querySelector<HTMLElement>(
              `[data-path="${CSS.escape(deleting.path)}"]`,
            ) ??
            tree.current?.querySelector<HTMLElement>(
              `[data-path="${CSS.escape(folderOf(deleting.path))}"]`,
            ) ??
            tree.current?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]') ??
            true
          }
        />
      )}
      {moving && onMoveFile && (
        <MoveFileDialog
          path={moving.path}
          branch={branch}
          folders={knownFolders}
          open={moving.open}
          onOpenChange={(open) => setMoving({ ...moving, open })}
          onMove={async (to) => {
            await moveFile(moving.path, to);
            movedTo.current = to;
          }}
          // The row of the file moved, once it shows; until then, its old one, deleted.
          finalFocus={() =>
            (movedTo.current === undefined ? undefined : rowOf(movedTo.current)) ??
            rowOf(moving.path) ??
            tree.current?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]') ??
            true
          }
        />
      )}
    </>
  );
}
