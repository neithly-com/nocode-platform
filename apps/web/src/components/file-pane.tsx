import { Tabs } from "@base-ui/react/tabs";
import {
  type ColumnRename,
  constraintsOf,
  declarationGaps,
  editWorkflow,
  fieldKindOf,
  type IndexedTable,
  type IndexedWorkflow,
  KEPT_VERSION,
  keyBefore,
  moveRouteBefore,
  kindOfPath,
  namesAt,
  rowNames,
  type OutlineNode,
  type ScopeName,
  tableOf,
  tableReferenceOf,
  toolNames,
  turnProblems,
  type Problem,
  walkOutline,
} from "@repo/element-index";
import { draftConflicts } from "@repo/schemas";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useRouter } from "@tanstack/react-router";
import {
  CircleX,
  CloudCheck,
  CloudOff,
  Code,
  Columns2,
  Eye,
  FileCode,
  FileExclamationPoint,
  FileX,
  GitMerge,
  List,
  LoaderCircle,
  RefreshCw,
  Search,
  Table,
  Trash2,
  Undo2,
  WandSparkles,
  Workflow,
} from "lucide-react";
import {
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { useTranslation, Trans } from "react-i18next";

import {
  discardDraft,
  getListDraftsQueryKey,
  getReadDraftQueryKey,
  mergeDraft,
  saveDraft,
  useReadDraft,
  useReadRepositoryFile,
  getReadApplicationDocumentationUrl,
} from "#src/api/generated/api";
import type { DraftsDraftsItem, Project } from "#src/api/generated/api.schemas";
import { BinaryFile, DownloadFile } from "#src/components/binary-file";
import { CodeContextMenu } from "#src/components/code-context-menu";
import type { AddRule, EditRule } from "#src/components/code-rules";
import { CsvTable } from "#src/components/csv-table";
import { DeletionWaits } from "#src/components/deletion-plan";
import { ElementHeading, useElementFile, withKnownTrigger } from "#src/components/element-heading";
import { linkTargets } from "#src/components/element-links";
import { EventForm, type LinkedWorkflow } from "#src/components/event-form";
import { KnownNodes, useNodesOf } from "#src/components/extension-nodes/known-nodes";
import type { Constrain } from "#src/components/field-constraints";
import type { AddField, EditField } from "#src/components/field-table";
import type { Cursor, FileEditorHandle } from "#src/components/file-editor";
import { FlowCharts } from "#src/components/flow-charts";
import { GiveUpDraftDialog } from "#src/components/give-up-draft-dialog";
import { useHiddenEffects } from "#src/components/hidden-effects";
import { useIndexWithDrafts } from "#src/components/index-with-drafts";
import { InstallFailure } from "#src/components/install-failure";
import { LoadError, Loading, StateBlock } from "#src/components/load-state";
import { MarkdownPreview, pageLinks } from "#src/components/markdown-preview";
import {
  AddPartMenu,
  type KnownEvent,
  type KnownFunctionStep,
  type KnownWorkflow,
} from "#src/components/organigram/add-part-menu";
import { ChartPane } from "#src/components/organigram/chart-pane";
import { useConstants } from "#src/components/organigram/constants";
import {
  completerIn,
  diagnoserIn,
  useExpressionDocument,
  valueStart,
} from "#src/components/organigram/expression-completion";
import { routesOf } from "#src/components/organigram/http-routes";
import { missingRequired } from "#src/components/organigram/missing-columns";
import { useChosenParts } from "#src/components/organigram/moving/use-chosen-parts";
import { useUndoKeys } from "#src/components/organigram/moving/use-undo-keys";
import { type OpenFor } from "#src/components/organigram/node-menu";
import { nodeId, undoesStep } from "#src/components/organigram/outline-words";
import type {
  KnownApplication,
  KnownTable,
  ValuesContext,
} from "#src/components/organigram/part-values";
import { partHolding, partName } from "#src/components/organigram/problem-mark";
import { RouteAccess } from "#src/components/organigram/route-access";
import { RouteField } from "#src/components/organigram/route-field";
import { StartField } from "#src/components/organigram/start-field";
import { StepDrawer } from "#src/components/organigram/step-drawer";
import { useVisualEdits } from "#src/components/organigram/use-visual-edits";
import { columnValueType, summable } from "#src/components/organigram/value-types";
import {
  showsSource,
  WorkflowDocumentation,
} from "#src/components/organigram/workflow-documentation";
import {
  type MakeWorkflowEdit,
  WorkflowSettings,
} from "#src/components/organigram/workflow-settings";
import { type CodeError, type OpenProblems, problemKey } from "#src/components/problems/listed";
import { riskOf } from "#src/components/problems/runs-at-risk";
import { ReferencesPanel } from "#src/components/references-panel";
import { repositoryRefusal } from "#src/components/repository-settings";
import { SavedElsewhere } from "#src/components/saved-elsewhere";
import { keyOffset, TableForm, type TableFormEdits } from "#src/components/table-form";
import { Time } from "#src/components/time";
import { Button } from "#src/components/ui/button";
import { CutText } from "#src/components/ui/cut-text";
import { IconButton } from "#src/components/ui/icon-button";
import { InlineCode } from "#src/components/ui/inline-code";
import { TabList } from "#src/components/ui/page-tabs";
import { Segmented } from "#src/components/ui/segmented";
import { SplitPane } from "#src/components/ui/split-pane";
import { Status } from "#src/components/ui/status";
import { textLink } from "#src/components/ui/text-link";
import { Tooltip } from "#src/components/ui/tooltip";
import { type CodeTarget, useCodeCommands } from "#src/components/use-code-commands";
import {
  GUEST_LANGUAGE_IDS,
  LANGUAGE_IDS,
  PYTHON_STATUS_TEXT,
  RECONNECTS,
  STATUS_TEXT,
  type useLanguageServer,
} from "#src/components/use-language-server";
import { WritersOnly } from "#src/components/writers-only";
import { answeredProblem } from "#src/lib/api-error";
import { useFrameworkOf } from "#src/lib/applications-read";
import { parseCsv } from "#src/lib/data/csv";
import { wordsOf } from "#src/lib/data/type-words";
import { isIdentifier, positionIn } from "#src/lib/editor/code-locations";
import { draftQueue } from "#src/lib/editor/draft-queue";
import {
  type FileLanguage,
  fileName,
  formatOf,
  folderOf,
  isMarkdown,
  LANGUAGE_NAMES,
  languageOf,
  lineEndings,
  migrationNote,
  readOnlyReason,
} from "#src/lib/editor/files";
import { useHoldUnload } from "#src/lib/editor/hold-unload";
import { countable } from "#src/lib/editor/install-due";
import type { LanguageServerClient } from "#src/lib/editor/language-server";
import { mergeAncestor } from "#src/lib/editor/merge-ancestor";
import { partAtLine } from "#src/lib/editor/part-at";
import { movedKey } from "#src/lib/key-places";
import { projectEditorLink, versionsHelpLink } from "#src/lib/links";
import { setPreferences, usePreference } from "#src/lib/preferences";
import { useCanWrite } from "#src/lib/rights";
import { useNow } from "#src/lib/time";
import { hideToast, showToast, useToast } from "#src/lib/toasts";
import { copyText } from "#src/lib/ui/clipboard";
import { handOffFocus } from "#src/lib/ui/focus";
import { KEYMAP, useShortcut } from "#src/lib/ui/keymap";
import { partsOf, saidText } from "#src/lib/ui/said";
import { TAB_ID } from "#src/lib/ui/tab-id";
import { cn } from "#src/lib/utils";

// The editor comes with the first file opened, in a chunk of its own.
const FileEditor = lazy(() => import("#src/components/file-editor"));

/** How long typing pauses before the draft is saved. */
const SAVE_DELAY_MS = 600;

/** A notice above the tabs: one that warns, or one that informs. */
/**
 * How long a draft another tab typed in reads as being edited there: past it, that tab is taken to
 * be done, or gone.
 */
const EDITED_LATELY_MS = 5 * 60_000;

function Notice({ info = false, children }: { info?: boolean; children: ReactNode }) {
  return (
    <div
      className={cn(
        "border-b px-4 py-1.5 text-sm",
        info ? "bg-muted/50" : "border-status-waiting/40 bg-status-waiting/10",
      )}
    >
      {children}
    </div>
  );
}

/** Whole seconds until `at`, one at least: under a second left, it says 1 s until the try. */
const secondsUntil = (at: number) => Math.max(1, Math.ceil((at - Date.now()) / 1000));

/** The seconds before a save the tool did not answer is tried again, counted down. */
function RetryCountdown({ at }: { at: number }) {
  const { t } = useTranslation("editor");
  // Keyed by `at` where it is drawn: a new try starts a countdown afresh.
  const [seconds, setSeconds] = useState(() => secondsUntil(at));
  useEffect(() => {
    const timer = setInterval(() => setSeconds(secondsUntil(at)), 250);
    return () => clearInterval(timer);
  }, [at]);
  return (
    <span className="shrink-0 text-xs whitespace-nowrap text-status-waiting">
      · {t("save.retryIn", { seconds })}
    </span>
  );
}

type LanguageServer = ReturnType<typeof useLanguageServer> & {
  /** The linter of the project, for the files of the branch's own code. */
  lint?: LanguageServerClient | null;
};

/** What a workflow shows: its steps, its settings or its documentation (V2-workflow-reglages). */
type WorkflowTab = "steps" | "settings" | "documentation";
const WORKFLOW_TABS = ["steps", "settings", "documentation"] as const satisfies WorkflowTab[];

/**
 * The tab of its workflow each entry of the history left: Back, after « Modifier … » (the event
 * that starts it) in its settings, lands on them again. For the life of the page, as the entries
 * it follows.
 */
const tabsLeft = new Map<string, WorkflowTab>();

/**
 * The panel of the steps, for a file that is no workflow: the code alone, not a panel of tabs
 * there are none of. Its props, and none for a workflow.
 */
const NOT_A_PANEL = { role: undefined, tabIndex: undefined, "aria-labelledby": undefined };

const notOn404 = (count: number, error: Error & { status?: number }) =>
  error.status !== undefined && error.status < 500 ? false : count < 3;

/** A field that writes what is typed in it once it is left: not the code (nor its search). */
const isField = (
  node: Element | null,
): node is HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement =>
  (node instanceof HTMLInputElement ||
    node instanceof HTMLTextAreaElement ||
    node instanceof HTMLSelectElement) &&
  node.closest(".cm-editor") === null;

/**
 * A file of the branch in the editor, and its draft: what is typed is saved as a draft a moment
 * later, and on leaving the file, one save after the other (`draftQueue`); a draft the branch went
 * past is merged on demand.
 */
export function FilePane({
  project,
  branch,
  path,
  summary,
  discarded = 0,
  onGiveUpNew,
  readOnlyBranch,
  languageServer,
  at,
  onArrived,
  onOpen,
  onNewWorkflow,
  onErrors,
  installDue = false,
  silent = false,
  onProblems,
}: {
  project: Project;
  branch: string;
  path: string;
  /** Its draft, as the list of the drafts of the branch gives it; undefined without one. */
  summary: DraftsDraftsItem | undefined;
  /** How many times the Changements dialog gave its draft up: each time, it shows the file as read. */
  discarded?: number;
  /**
   * Gives up the draft of a new file with what its creation wrote in other files; undefined for
   * any other draft, which is given up as it is.
   */
  onGiveUpNew?: (() => Promise<void>) | undefined;
  /** Why the branch opens read only: protected. */
  readOnlyBranch?: string | undefined;
  /** The language server of the branch, for a file of code. */
  languageServer?: LanguageServer | undefined;
  /** Where the caret goes once the file is open: a definition, a reference in another file. */
  at?: CodeTarget | undefined;
  /** The caret went to `at`: the address forgets it. */
  onArrived?: (() => void) | undefined;
  /** Opens another file of the branch: the event that starts a workflow, a definition. */
  onOpen?: ((path: string, at?: CodeTarget) => void) | undefined;
  /** Opens the creation of a workflow, for the route that needs one. */
  onNewWorkflow?: (() => void) | undefined;
  /** How many errors TypeScript finds in the file, each time it says them again (J35). */
  onErrors?: ((path: string, errors: CodeError[]) => void) | undefined;
  /** An install is due: a module not found is not counted in the status bar (H1). */
  installDue?: boolean | undefined;
  /** No error of this file is counted nor drawn: no install, no configuration TypeScript reads (H1). */
  silent?: boolean | undefined;
  /** The problems of this file, for the list of the top bar; none once the pane is gone. */
  onProblems?: ((path: string, open: OpenProblems | undefined) => void) | undefined;
}) {
  const { t } = useTranslation(["editor", "workflows", "common", "repository"]);
  const queryClient = useQueryClient();
  const titleId = useId();
  const draftKey = useMemo(
    () => getReadDraftQueryKey(project.id, { branch, path }),
    [project.id, branch, path],
  );
  // A draft given up, here or in Changements: gone, though the list may still have it a moment.
  // Its read is not waited for again, so the editor stays, with its caret and its history.
  const canWrite = useCanWrite();
  const [givenUp, setGivenUp] = useState(false);
  if (givenUp && summary === undefined) setGivenUp(false);
  const wantsDraft = summary !== undefined && !givenUp;
  const file = useReadRepositoryFile(
    project.id,
    { branch, path },
    { query: { staleTime: 30_000, retry: notOn404 } },
  );
  const draft = useReadDraft(
    project.id,
    { branch, path },
    {
      query: {
        enabled: wantsDraft,
        staleTime: Number.POSITIVE_INFINITY,
        retry: notOn404,
      },
    },
  );
  // The bytes an image was replaced by, in base64, drawn until the draft that holds them is read.
  const [replaced, setReplaced] = useState<string>();
  // Why a give up failed, or the save a merge makes first; a save that failed says it through the
  // queue.
  const [failure, setFailure] = useState<string>();
  // Why the server did not merge, all that was typed being saved: said until it merges again, or
  // the draft is given up.
  const [mergeFailure, setMergeFailure] = useState<string>();
  const [merging, setMerging] = useState(false);
  const [merged, setMerged] = useState<string>();
  // « Abandonner le brouillon » asked, waiting for its confirmation.
  const [askGiveUp, setAskGiveUp] = useState(false);
  /** What is typed waits to be saved. */
  const [queued, setQueued] = useState(false);
  const [cursor, setCursor] = useState<Cursor>({ line: 1, column: 1 });
  const [errors, setErrors] = useState(0);
  const queue = draftQueue(project.id, branch, path);
  // Opened again while a save of it waits, or is to be tried again: from its text, not from the
  // server's draft, which lacks it and which the next keystroke would save over it.
  const [typed, setTyped] = useState<string | undefined>(queue.unsavedText);
  const save = useSyncExternalStore(queue.subscribe, queue.read);
  // When a save the tool did not answer is tried again: what is typed stays in the page meanwhile.
  const retryAt = save.state === "failed" ? save.retryAt : undefined;
  const unsaved = queued || save.state === "saving" || retryAt !== undefined;
  // A draft the server has, or one on its way to it: not what a commit already took.
  const hasDraft = wantsDraft || unsaved;
  // While the server merges, the code takes no key and no edit: the merge would drop them, or a
  // save of them after it would undo it. Held by the file's queue, not by this pane: the file
  // left and opened again while it merges is locked too.
  const mergeLocked = useSyncExternalStore(queue.subscribe, queue.merging);
  // « Fusion… » from the click on, and in a pane opened again while it merges.
  const mergeShown = merging || mergeLocked;
  const handle = useRef<FileEditorHandle | null>(null);
  // Whether the editor is made: its chunk comes with the first file opened.
  const [editorReady, setEditorReady] = useState(false);
  // The steps, the settings and the documentation: where a field the merge leaves can be.
  const panels = useRef<HTMLDivElement>(null);
  // The notice of a stale draft goes (merged, or a save failed), maybe with the focus on its button:
  // the tab in sight takes it, or the code of a file that is no workflow.
  const handBack = useCallback(
    (element: HTMLElement | null) => () => {
      if (element) {
        handOffFocus(element, () =>
          panels.current?.querySelector<HTMLElement>(
            '[role="tab"][aria-selected="true"], .cm-content',
          ),
        );
      }
    },
    [],
  );
  const language = languageOf(path);
  const languageId = LANGUAGE_IDS[language] ?? GUEST_LANGUAGE_IDS[language];
  const readOnly = readOnlyBranch ?? readOnlyReason(path);
  /**
   * Nothing is written in the code, the settings or the documentation now: read only, or a merge
   * on its way. The steps tell the two apart (`readOnly`, `locked`): read only, they show less;
   * while a merge runs, their fields stay, disabled, with what is typed in them.
   */
  const locked = readOnly !== undefined || mergeLocked;

  const fileError = file.error as (Error & { status?: number }) | null;
  const draftError = draft.error as (Error & { status?: number }) | null;
  const draftData = wantsDraft ? draft.data : undefined;
  // Where the draft starts from: the draft's own base, or the file as read.
  const base =
    draftData !== undefined
      ? { base: draftData.base, baseSha: draftData.baseSha }
      : file.data
        ? { base: file.data.commit, baseSha: file.data.sha }
        : undefined;
  const original = file.data?.encoding === "utf-8" ? (file.data.content ?? "") : undefined;
  // What is typed is the file as read, with no draft and nothing on its way (typed back to it, or
  // committed): the pane shows the file again, the same text in the editor, its history kept, so
  // that the file read again reaches the code.
  if (typed !== undefined && !hasDraft && typed === original) setTyped(undefined);
  const shown = typed ?? (draftData ? draftData.content : original);
  const draftBytes =
    draftData?.encoding === "base64" ? (draftData.content ?? undefined) : undefined;
  if (replaced !== undefined && draftBytes === replaced) setReplaced(undefined);
  // A file the editor does not open: binary on the branch, or a draft of bytes (an image replaced, a
  // binary file moved here).
  const binary =
    file.data?.encoding === "binary" || draftBytes !== undefined || replaced !== undefined;
  // An element file says what it declares, read again from what it shows (ADR 0020); the index of
  // the branch names the event a trigger imports.
  // Drafts included: what a creation just saved is known before its commit.
  const index = useIndexWithDrafts(project.id, branch);
  const read = useElementFile(path, shown);
  // Once per reading: what reads the outline reads it again only when it changes.
  const elementFile = useMemo(
    () =>
      read && {
        ...read,
        elements: read.elements.map((element) => withKnownTrigger(element, index.data)),
      },
    [read, index.data],
  );
  const workflow = elementFile?.elements.find((element) => element.kind === "workflow");
  const hidden = useHiddenEffects(
    project.id,
    branch,
    path,
    elementFile?.text,
    index.drafts?.drafts.map((each) => each.path) ?? [],
  );
  // What only the project can say of this file: before, the home of the editor alone said it, with
  // no file open (test of 2026-12-15, K21). Read again from the text shown for what it declares;
  // the rest as the branch has it, so not while drafts may have mended it.
  const gaps = useMemo(
    () =>
      workflow?.kind === "workflow" && index.data !== undefined ? declarationGaps(workflow) : [],
    [workflow, index.data],
  );
  // Whether two requests at once would both pass, or its runs go one by one by what is no field:
  // the tables and the events as the branch has them.
  const turns = useMemo(
    () =>
      workflow?.kind === "workflow" && index.data !== undefined && !KEPT_VERSION.test(path)
        ? turnProblems(workflow, index.data.elements)
        : [],
    [workflow, index.data, path],
  );
  const ofProject =
    index.drafts?.drafts.length === 0
      ? (index.data?.problems ?? []).filter(
          (problem) =>
            problem.path === path &&
            !/^(?:(?:un)?declared-|read-then-write$|one-at-a-time-)/.test(problem.code) &&
            !elementFile?.problems.some((own) => own.message === problem.message),
        )
      : [];
  // The old code of a workflow, kept for the runs that started on it (K25).
  const keptVersion =
    workflow?.kind === "workflow" && KEPT_VERSION.test(path) ? workflow.version : undefined;
  // An event file with no workflow opens on its form (V3-evenement-table), or on its code.
  const event = workflow
    ? undefined
    : elementFile?.elements.find((element) => element.kind === "event");
  // A table file opens on the form of its tables (J3), or on its code.
  const tablesHere = useMemo(
    () =>
      workflow || event
        ? []
        : (elementFile?.elements ?? []).filter(
            (element): element is IndexedTable => element.kind === "table",
          ),
    [elementFile, workflow, event],
  );
  // A workflow shows its steps, its settings or its documentation (V2-workflow-reglages): those
  // its entry of the history left, the steps at first.
  const entry = useLocation({ select: (location) => location.state.__TSR_key });
  const [tab, setTab] = useState<WorkflowTab>(
    () => (entry === undefined ? undefined : tabsLeft.get(entry)) ?? "steps",
  );
  const showTab = (next: WorkflowTab) => {
    setTab(next);
    if (entry !== undefined) tabsLeft.set(entry, next);
  };
  // A file read without its workflow (all of it taken out, say) shows its code: the workflow
  // written again opens on its steps, not on a tab left before.
  if (elementFile && !workflow && tab !== "steps") setTab("steps");
  const stepsHidden = workflow !== undefined && tab !== "steps";
  const outline = useMemo(
    () =>
      elementFile && workflow ? { text: elementFile.text, nodes: workflow.outline } : undefined,
    [elementFile, workflow],
  );
  // A workflow opens in the view each person chose last: the organigramme by default (ADR 0019).
  const view = usePreference((preferences) => preferences.editorView);
  const organigram = workflow !== undefined && view === "organigram";
  const pile = workflow !== undefined && view === "pile";
  // The methods of a function or of a controller are drawn as a workflow is, read only (#510).
  const flows = workflow || event ? [] : (elementFile?.flows ?? []);
  // What documents a route of a controller: the workflow it runs.
  const allWorkflows = useMemo(
    () =>
      (index.data?.elements ?? []).filter(
        (element): element is IndexedWorkflow => element.kind === "workflow",
      ),
    [index.data],
  );
  const allTables = useMemo(
    () =>
      (index.data?.elements ?? []).filter(
        (element): element is IndexedTable => element.kind === "table",
      ),
    [index.data],
  );
  // The Swagger page of the application of this controller, as Dev serves it.
  const swaggerUrl = useMemo(() => {
    const slug = /^apps\/([^/]+)\//.exec(path)?.[1];
    const application = project.applications.find((each) => each.slug === slug);
    const dev = project.environments.find((environment) => environment.slug === "dev");
    return application && dev
      ? getReadApplicationDocumentationUrl(project.id, dev.id, application.id)
      : undefined;
  }, [path, project]);
  const flowView =
    flows.length > 0 && (view === "organigram" || view === "pile") ? view : undefined;
  const eventView = usePreference((preferences) => preferences.eventView);
  const eventForm = event !== undefined && eventView === "form";
  const tableView = usePreference((preferences) => preferences.tableView);
  const tableForm = tablesHere.length > 0 && tableView === "form";
  // A CSV opens on the table of its rows, or on its source (V3-fichier-ordinaire).
  const csvView = usePreference((preferences) => preferences.csvView);
  const csvTable = language === "csv" && csvView === "table";
  // A Markdown file opens with its preview beside its source, or one of them alone.
  const markdownView = usePreference((preferences) => preferences.markdownView);
  const markdown = isMarkdown(path);
  const markdownOnly = markdown && markdownView === "preview";
  const markdownBeside = markdown && markdownView === "split";
  // The code stays mounted behind the views that read it, with its caret and its history.
  const codeHidden =
    organigram ||
    pile ||
    flowView !== undefined ||
    eventForm ||
    tableForm ||
    csvTable ||
    markdownOnly;
  // The part whose drawer is open, the part being added, and the edits they write (ADR 0019).
  // An event file has no outline: the constraints of its fields are written in the text it was
  // read in, as the edits of a workflow are.
  const formed = event !== undefined || tablesHere.length > 0 || flows.length > 0;
  // The route shown: its parts are the ones the drawer and the moves read, as those of a workflow.
  const [flowAt, setFlowAt] = useState(0);
  const flow = flowView ? flows[Math.min(flowAt, flows.length - 1)] : undefined;
  const edited = useMemo(
    () =>
      outline ??
      (elementFile && formed ? { text: elementFile.text, nodes: flow?.outline ?? [] } : undefined),
    [outline, elementFile, formed, flow],
  );
  const visual = useVisualEdits({
    projectId: project.id,
    branch,
    path,
    outline: edited,
    editor: handle,
    readOnly,
    locked: mergeLocked,
    saveDetached: (text) => queue.save(latest.current.persist(text), text),
    elements: index.data?.elements,
  });
  const { chosen } = visual;
  // What the drawer was last opened for from the menu of a right click; its serial says which one.
  const [openFor, setOpenFor] = useState<{ serial: number; why: OpenFor }>();
  // The columns renamed since the draft was last saved: the next save tells them.
  const renamedColumns = useRef<ColumnRename[]>([]);
  // Go to a definition, find the references, rename, format (F-code-outils, F-raccourcis).
  const commands = useCodeCommands({
    projectId: project.id,
    branch,
    path,
    editor: handle,
    client: languageServer?.client ?? undefined,
    server:
      languageId === undefined ? "none" : languageServer?.status === "ready" ? "ready" : "starting",
    readOnly: readOnly ?? (mergeLocked ? t("file.mergeOn") : undefined),
    formats: language === "typescript" && path.endsWith(".ts"),
    onColumns: (renames) => {
      renamedColumns.current = [...renamedColumns.current, ...renames];
    },
    onOpen: (other, target) => onOpen?.(other, target),
  });
  // What a merge and a command of the code said (#471): toasts, which close by themselves; their
  // region is in the page before any of them. What the formatter said of an edit stays above the
  // tabs: it is a state of the code (written as written), not the end of an action.
  const closeNotice = t("explorer.closeNotice");
  // The link to a line of this file, or to several, copied from a click on a line number or from
  // the menu of the code (R49): its text says which, in a toast.
  const router = useRouter();
  const [linkCopied, setLinkCopied] = useState<string>();
  const copyLineLink = async ({ from, to }: { from: number; to: number }) => {
    const link = router.buildLocation(
      projectEditorLink(project.slug, {
        branch,
        path,
        line: from,
        ...(to > from ? { lineTo: to } : {}),
      }),
    );
    const copied = await copyText(`${window.location.origin}${link.href}`);
    const said = from === to ? "code.linkToLine" : "code.linkToLines";
    setLinkCopied(copied ? t(said, { from, to }) : t("code.linkFailed"));
  };
  useToast(
    "file-line-link",
    linkCopied === undefined
      ? undefined
      : { text: linkCopied, closeLabel: closeNotice, onClose: () => setLinkCopied(undefined) },
  );
  useToast(
    "file-merge-failed",
    mergeFailure === undefined
      ? undefined
      : {
          text: t("file.mergeFailed", { reason: mergeFailure }),
          tone: "error",
          closeLabel: closeNotice,
          onClose: () => setMergeFailure(undefined),
        },
  );
  useToast(
    "file-merged",
    merged === undefined
      ? undefined
      : { text: merged, closeLabel: closeNotice, onClose: () => setMerged(undefined) },
  );
  useToast(
    "file-command",
    commands.notice === undefined
      ? undefined
      : { text: commands.notice, closeLabel: closeNotice, onClose: commands.clearNotice },
  );
  const moves = useChosenParts({
    outline: outline?.nodes ?? flow?.outline,
    chosen,
    onClose: visual.close,
    onEdit: visual.edit,
    onCheck: visual.check,
    closeNotice,
    route: flow?.trigger.type === "http" ? flow.at.from : undefined,
  });
  useUndoKeys(
    codeHidden &&
      !stepsHidden &&
      (workflow !== undefined || flow?.trigger.type === "http") &&
      readOnly === undefined &&
      !mergeLocked,
    () => handle.current?.undo(),
    () => handle.current?.redo(),
  );
  // The copy of the file the drawer asks TypeScript about as an expression is typed (ADR 0019):
  // closed with the drawer, on another part, and on the Code view.
  const expressions = useExpressionDocument(
    languageServer?.client,
    path,
    languageId,
    codeHidden && chosen ? visual.serial : undefined,
  );
  // The pane shows the first workflow of its file: its edits name it by that place.
  const onWorkflowEdit: MakeWorkflowEdit = (edit) => visual.edit({ ...edit, workflow: 0 });
  // The constraints of a field of its schema (G3), by where its zod is in the text it was read in,
  // with those they were composed from: a second bound typed before the first is read again is
  // written over it, not refused (J24).
  const onConstrain: Constrain = (field, constraints) =>
    visual.edit({
      kind: "constraints",
      at: field.at.from,
      code: field.code,
      from: constraintsOf(field),
      constraints,
    });
  // A field of that schema renamed, typed, made a list or optional, taken off, or added: to the
  // first event of the file, or to the input of its first workflow, those the pane shows.
  // Renamed, it is so in the code that reads it too, through TypeScript as a column is.
  // One rename or addition of a field at a time (G18). A rename goes through TypeScript, which changes the
  // file under whatever else is being written: a field added right after a name was typed was
  // refused ("The code changed during the edit"), and so was the name of the first one ("no longer
  // in the code"). So each of them waits its turn, then reads the file as the
  // others left it and finds its place again in it.
  const fieldTurns = useRef<Promise<unknown>>(Promise.resolve());
  const inTurn = <T,>(run: () => Promise<T>): Promise<T> => {
    const turn = fieldTurns.current.then(run);
    fieldTurns.current = turn.then(
      () => undefined,
      () => undefined,
    );
    return turn;
  };
  // What a gesture reads when its turn comes: the latest edit and the file as the pane shows it.
  const fieldNow = useRef({ edit: visual.edit, shown: edited?.text });
  useEffect(() => {
    fieldNow.current = { edit: visual.edit, shown: edited?.text };
  });
  // After a rename, the pane shows the new text a render later: an edit read before that would
  // carry its offsets from a text the editor no longer holds. It waits up to a second (40 × 25 ms):
  // a render takes a few milliseconds, so past that something else is wrong, and the edit goes on
  // and is refused with the usual message rather than hanging. A promise the pane exposes for its
  // shown text would replace this loop.
  const shownSettled = async () => {
    for (let wait = 0; wait < 40 && fieldNow.current.shown !== handle.current?.text(); wait += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  const onField: EditField = (edit) => {
    const text = edited?.text;
    const key =
      edit.kind === "field-name" && text !== undefined ? keyBefore(text, edit.at) : undefined;
    // A name written between quotes reads otherwise: the field alone is renamed.
    const renamed =
      edit.kind === "field-name" && text !== undefined && key && isIdentifier(edit.name)
        ? { edit, text, key }
        : undefined;
    // The other gestures write at once: a type chosen while a rename is under way is asked again
    // by the rename (see `typedMeanwhile`), which keeps the code and the form alike.
    if (!renamed) return visual.edit(edit);
    // What the field table refuses: a name another field has, a schema in code.
    const checked = editWorkflow(path, renamed.text, edit);
    if ("refused" in checked) return Promise.resolve(checked.refused);
    return inTurn(async () => {
      await shownSettled();
      const now = fieldNow.current.shown;
      const changed = now !== undefined && now !== renamed.text;
      // Its key again, by its rank among those of its name, in the file the others left.
      const from = changed
        ? movedKey(renamed.text, now, renamed.key.name, renamed.key.from)
        : renamed.key.from;
      if (from === undefined) return t("code.typedMeanwhile", { name: renamed.key.name });
      const moved = { ...renamed.edit, at: from + (renamed.edit.at - renamed.key.from) };
      // TypeScript does not answer, or does not link the name (a branch with no dependencies):
      // the name changes in this file alone and says so, rather than staying in the form only.
      const inFileOnly = async () => {
        const refused = await fieldNow.current.edit(moved);
        if (refused === undefined) {
          commands.say(
            t("code.fieldNotFollowed", { name: renamed.key.name, next: renamed.edit.name }),
          );
        }
        return refused;
      };
      if (languageServer?.status !== "ready") return inFileOnly();
      return commands.renameAt(from, renamed.key.name, renamed.edit.name, inFileOnly);
    });
  };
  // The tables a column added here can point at: those of the other files of the branch, its
  // drafts read; one of this file would point at itself, which Drizzle types only by hand.
  const relationTargets = useMemo(
    () =>
      (index.data?.elements ?? [])
        .flatMap((element) =>
          element.kind === "table" && element.path !== path ? [tableReferenceOf(element)] : [],
        )
        .filter((reference) => reference !== undefined)
        .toSorted((a, b) => a.name.localeCompare(b.name)),
    [index.data, path],
  );
  // A column of a table of the file added, made optional, taken off, or renamed by TypeScript at
  // its name, which renames the code that reads it too.
  const tableEdits: TableFormEdits = {
    // A column added waits for the renames under way, as a field does (G18): written meanwhile, it
    // was refused ("The code is still changing").
    edit: (edit) =>
      edit.kind === "column-add"
        ? inTurn(async () => {
            await shownSettled();
            return fieldNow.current.edit(edit);
          })
        : visual.edit(edit),
    rename: (column, next) => {
      const text = elementFile?.text ?? "";
      const key = keyOffset(text, column.name, column.at.from);
      if (key === undefined) return Promise.resolve(t("file.columnInCode"));
      return inTurn(async () => {
        await shownSettled();
        const now = fieldNow.current.shown;
        // Its key again, by its rank among those of its name, in the file the others left.
        const from =
          now === undefined || now === text ? key : movedKey(text, now, column.name, key);
        if (from === undefined) return t("code.typedMeanwhile", { name: column.name });
        const at = from + (column.at.from - key);
        // TypeScript does not answer or does not link the name (the branch is not installed, or it
        // is not responding): the name changes in this file, as a field's does, rather than going
        // back to the old one.
        const inFileOnly = () =>
          fieldNow.current.edit({ kind: "column-name", at, name: next }).then((refused) => {
            if (refused === undefined) {
              commands.say(t("code.fieldNotFollowed", { name: column.name, next }));
            }
            return refused;
          });
        if (languageServer?.status === "ready") {
          return commands.renameAt(from, column.name, next, inFileOnly);
        }
        return inFileOnly();
      });
    },
  };
  const onAddField: AddField = (name) =>
    inTurn(async () => {
      await shownSettled();
      return fieldNow.current.edit({
        kind: "field-add",
        to: workflow ? { workflow: 0 } : { event: 0 },
        name,
      });
    });
  // A rule in code of that schema changed or taken off, a field's or one on all its fields, or one
  // added on all of them: a field's own is added from its popover, by where its zod is.
  const onRule: EditRule = (edit) => visual.edit(edit);
  const onAddRule: AddRule = (check, message) =>
    visual.edit({
      kind: "rule-add",
      on: workflow ? { workflow: 0 } : { event: 0 },
      check,
      message,
    });
  // Where the code of its application is: `apps/api/src/`.
  const appSource = /^(apps\/[^/]+\/src\/)/.exec(path)?.[1];
  // The event that starts it, as the index of the branch knows it: the one of its application
  // when two declare its name, else the one of a package. Its fields for the trigger node, and
  // for its settings.
  const started = useMemo(() => {
    const name = workflow?.trigger.type === "event" ? workflow.trigger.event : undefined;
    if (name === undefined) return undefined;
    const named = (index.data?.elements ?? []).flatMap((element) =>
      element.kind === "event" && element.name === name
        ? [{ name, path: element.path, fields: element.fields, schema: element.schema }]
        : [],
    );
    return named.find((event) => appSource && event.path.startsWith(appSource)) ?? named[0];
  }, [workflow, index.data, appSource]);
  const triggerFields = started?.fields;
  // Shown again after the organigramme, the pile or another tab of the workflow (its settings, its
  // documentation), the editor measures its height again: hidden, it kept the lines it drew then,
  // and the code stopped half way down.
  useEffect(() => {
    if (!codeHidden && !stepsHidden) requestAnimationFrame(() => handle.current?.measure());
  }, [codeHidden, stepsHidden]);
  const showCode = (line: number, character?: number) => {
    visual.close();
    setPreferences({ editorView: "code" });
    // The editor stays mounted behind the organigramme: it only has to show, then move.
    requestAnimationFrame(() => handle.current?.goTo(line, character));
  };
  // What « Ouvrir dans le code » of a value calls: the latest, not the one of the render that read
  // the outline.
  const showCodeNow = useRef(showCode);
  useEffect(() => {
    showCodeNow.current = showCode;
  });
  const refusedToast = (refused: string) => {
    const key = `fix:${path}`;
    showToast(key, {
      text: refused,
      tone: "error",
      closeLabel: t("problems.close"),
      onClose: () => hideToast(key),
    });
  };
  // A write that a restart would do twice: the step in a Transaction, which is done whole or not at
  // all. Only for a step the outline knows by its name.
  const wrapStep = (problem: Problem) => {
    if (problem.code !== "db-write-not-transactional" || workflow?.kind !== "workflow") {
      return undefined;
    }
    let at: number | undefined;
    walkOutline(workflow.outline, (node) => {
      if (node.kind === "step" && node.key === problem.values?.step) at ??= node.at.from;
    });
    if (at === undefined) return undefined;
    const part = at;
    return {
      label: t("file.wrapStep"),
      hint: undefined as string | undefined,
      run: () =>
        void visual
          .edit({
            kind: "wrap",
            at: part,
            in: "transaction",
            key: `${String(problem.values?.step)}-transaction`,
          })
          .then((refused) => refused !== undefined && refusedToast(refused)),
    };
  };
  // A route that another takes the requests of: declared before it, since Express takes the first.
  const routeBefore = (problem: { key: string; values?: Record<string, string | number> }) => {
    if (problem.key !== "problem.routeCaptured") return undefined;
    const [route, other] = [String(problem.values?.route), String(problem.values?.other)];
    return {
      label: t("file.routeBefore", { route }),
      hint: undefined as string | undefined,
      run: () => {
        const text = handle.current?.text();
        if (text === undefined) return;
        const moved = moveRouteBefore({ path, text, route, before: other });
        if ("refused" in moved) refusedToast(moved.refused);
        else handle.current?.replace(moved.text);
      },
    };
  };
  // The problems of the file go to the list of the top bar, with what the pane does for each.
  const found = [
    ...[...(elementFile?.problems ?? []), ...hidden].map((problem) => ({
      problem,
      action: wrapStep(problem),
    })),
    ...gaps.map(({ problem, missing }) => ({
      problem,
      // `defineWorkflow` takes no list of events to write it in.
      action:
        missing && workflow?.kind === "workflow" && workflow.form !== "define"
          ? {
              label: t("file.addTo", { field: missing.field }),
              run: () => void visual.edit({ kind: "workflow-declares", workflow: 0, ...missing }),
            }
          : undefined,
    })),
    ...turns.map((problem) => {
      const { protect } = problem;
      if (protect) {
        // The parts from the read to the write in a block that waits for its turn (ADR 0078).
        const run = () => {
          const { at, last, scope, value } = protect;
          void visual
            .edit({
              kind: "wrap",
              at,
              last,
              in: "transaction",
              key: "save",
              lock: { scope, value },
            })
            .then((refused) => {
              if (refused === undefined) return;
              const key = `protect:${path}`;
              const close = () => hideToast(key);
              showToast(key, {
                text: refused,
                tone: "error",
                closeLabel: t("problems.close"),
                onClose: close,
              });
            });
        };
        return {
          problem,
          action: { label: t("file.protect"), hint: t("file.protectHint"), run },
        };
      }
      // Only for a setting that names no field: the others are mended in the code.
      return {
        problem,
        action:
          problem.code === "one-at-a-time-unknown-field"
            ? { label: t("workflows:oneAtATime.open"), run: () => showTab("settings") }
            : undefined,
      };
    }),
    ...ofProject.map((problem) => ({ problem: problem as Problem, action: routeBefore(problem) })),
  ].map(({ problem, action }) => {
    const part = outline && partHolding(outline.nodes, problem.at);
    return {
      at: problem.at,
      part,
      run: action?.run,
      listed: {
        key: problemKey(problem),
        severity: problem.severity,
        said: saidText(problem),
        parts: partsOf(problem),
        risk: riskOf(problem),
        where: part && partName(part),
        line: problem.at?.line,
        ...(action
          ? {
              action: {
                label: action.label,
                hint: "hint" in action ? action.hint : undefined,
                disabled: locked,
              },
            }
          : {}),
      },
    };
  });
  const latestFound = useRef(found);
  const goTo = (key: string) => {
    const one = latestFound.current.find((each) => each.listed.key === key);
    if (!one?.at) return;
    if (!one.part || view === "code") {
      showCode(one.at.line, 0);
      return;
    }
    setTab("steps");
    if (!chosen || nodeId(chosen) !== nodeId(one.part)) visual.choose(one.part);
  };
  const goToLatest = useRef(goTo);
  useEffect(() => {
    latestFound.current = found;
    goToLatest.current = goTo;
  });
  const coded = !codeHidden;
  const ready = editorReady && (workflow === undefined || outline !== undefined);
  const said = JSON.stringify([ready, coded, locked, found.map((one) => one.listed)]);
  const report = useEffectEvent(() => {
    onProblems?.(path, {
      path,
      ready,
      coded,
      locked,
      list: found.map((one) => one.listed),
      go: (key) => goToLatest.current(key),
      run: (key) => latestFound.current.find((each) => each.listed.key === key)?.run?.(),
    });
  });
  const leave = useEffectEvent(() => onProblems?.(path, undefined));
  useEffect(() => {
    report();
  }, [said]);
  useEffect(() => () => leave(), []);
  // The constants the pills of the schemas name (P12 A), and the way to their declaration: here,
  // or in the file they are imported from.
  const constants = useConstants({ projectId: project.id, branch, path, outline });
  const named = useMemo(
    () => ({
      constants,
      open: (constant: { path: string; line: number; character: number }) => {
        const at = { line: constant.line, character: constant.character };
        if (constant.path === path) showCodeNow.current(at.line, at.character);
        else onOpen?.(constant.path, at);
      },
    }),
    [constants, path, onOpen],
  );
  // Opened at a place (a definition, a reference): the code shows, its caret there. Once the text
  // is in the editor, as the file and its draft are read; once per place asked.
  const arriveAt = useEffectEvent(({ line, character, endLine }: CodeTarget) => {
    // After the frame the editor was drawn in, as « Voir dans le code » does.
    requestAnimationFrame(() => {
      if (!workflow) {
        // The form of an event has no place: its code shows. Known by the name of the file, which
        // the arrival does not wait for the file to be read to know.
        if (kindOfPath(path) === "event") setPreferences({ eventView: "code" });
        if (kindOfPath(path) === "table") setPreferences({ tableView: "code" });
        handle.current?.goTo(line, character, endLine);
        return;
      }
      setTab("steps");
      showCode(line, character);
      if (endLine !== undefined) handle.current?.goTo(line, character, endLine);
    });
    onArrived?.();
  });
  const shownToo = shown !== undefined && shown !== null && editorReady;
  const arriveLine = shownToo ? at?.line : undefined;
  const arriveEnd = shownToo ? at?.endLine : undefined;
  const arriveCharacter = shownToo ? (at?.character ?? 0) : undefined;
  useEffect(() => {
    if (arriveLine !== undefined && arriveCharacter !== undefined) {
      arriveAt({
        line: arriveLine,
        character: arriveCharacter,
        ...(arriveEnd === undefined ? {} : { endLine: arriveEnd }),
      });
    }
  }, [arriveLine, arriveCharacter, arriveEnd]);
  /** The part of the workflow the caret is in: what « Ouvrir dans le tiroir » opens. */
  const partAtCaret = () =>
    workflow && handle.current
      ? partAtLine(workflow.outline, handle.current.caretLine())
      : undefined;
  /** The drawer of a part, in the Pile. */
  const openPartOf = (part: OutlineNode) => {
    setPreferences({ editorView: "pile" });
    if (!chosen || nodeId(chosen) !== nodeId(part)) visual.choose(part);
  };
  const openPart = () => {
    const part = partAtCaret();
    if (part) openPartOf(part);
  };
  // The workflows of the branch an event links, for its form.
  const linkedWorkflows = useMemo(
    () =>
      (index.data?.elements ?? []).filter(
        (element): element is Extract<typeof element, { kind: "workflow" }> & LinkedWorkflow =>
          element.kind === "workflow",
      ),
    [index.data],
  );
  // The events of its application it can wait for or emit, as the file would import them: once
  // per index, not at each keystroke.
  const events = useMemo(() => {
    return (index.data?.elements ?? [])
      .flatMap((element): KnownEvent[] =>
        element.kind === "event" &&
        element.name !== undefined &&
        element.declaredAs !== undefined &&
        appSource !== undefined &&
        element.path.startsWith(appSource)
          ? [
              {
                name: element.name,
                local: element.declaredAs,
                from: "#src/" + element.path.slice(appSource.length).replace(/\.ts$/, ""),
                fields: element.fields,
                schema: element.schema,
                path: element.path,
              },
            ]
          : [],
      )
      .toSorted((a, b) => a.name.localeCompare(b.name));
  }, [index.data, appSource]);

  // The workflows a part can launch from here (V3-ajouter-etape, ST-13): the others of the
  // application, however they start, launched directly by their slug. Not one that leads back to
  // this file, at any depth, by what it launches or by the events it emits: their runs would start
  // each other without end.
  const workflows = useMemo(() => {
    const all = (index.data?.elements ?? []).filter(
      (element): element is IndexedWorkflow => element.kind === "workflow",
    );
    const startedBy = (event: string) =>
      all.filter(({ trigger }) => trigger.type === "event" && trigger.event === event);
    const leadsBack = (from: IndexedWorkflow) => {
      const seen = new Set<IndexedWorkflow>();
      const queue = [from];
      for (let next = queue.shift(); next; next = queue.shift()) {
        if (next.path === path) return true;
        if (seen.has(next)) continue;
        seen.add(next);
        for (const name of next.emits) queue.push(...startedBy(name));
        for (const slug of next.launches ?? [])
          queue.push(...all.filter((one) => one.slug === slug));
      }
      return false;
    };
    return all
      .flatMap((workflow): KnownWorkflow[] => {
        const { slug } = workflow;
        if (
          workflow.path === path ||
          slug === undefined ||
          appSource === undefined ||
          !workflow.path.startsWith(appSource) ||
          leadsBack(workflow)
        ) {
          return [];
        }
        return [{ slug }];
      })
      .toSorted((a, b) => a.slug.localeCompare(b.slug));
  }, [index.data, path, appSource]);

  // The steps of the functions a part can call from here (V3-ajouter-etape): those of the
  // application that a module of this workflow provides too, which Nest injects in its class
  // without more. A function of another module would need that module's exports and imports,
  // which the index does not read.
  const functions = useMemo(() => {
    const elements = index.data?.elements ?? [];
    const modules = new Set(
      elements.flatMap((element) =>
        element.kind === "workflow" && element.path === path ? (element.modules ?? []) : [],
      ),
    );
    return elements
      .flatMap((element): KnownFunctionStep[] => {
        if (
          element.kind !== "function" ||
          element.slug === undefined ||
          element.declaredAs === undefined ||
          appSource === undefined ||
          !element.path.startsWith(appSource) ||
          !element.modules?.some((module) => modules.has(module))
        ) {
          return [];
        }
        const { slug, declaredAs } = element;
        const from = "#src/" + element.path.slice(appSource.length).replace(/.ts$/, "");
        // `notify-carrier` is held in `notifyCarrier`.
        const field = slug.replaceAll(/-([a-z0-9])/g, (_, next: string) => next.toUpperCase());
        return element.steps.map((step) => ({
          slug,
          method: step.method,
          local: declaredAs,
          from,
          field,
          path: element.path,
        }));
      })
      .toSorted((a, b) => `${a.slug}.${a.method}`.localeCompare(`${b.slug}.${b.method}`));
  }, [index.data, path, appSource]);

  // The nodes of the modules of the project (ADR 0051): a step runs one through
  // `src/extensions.ts` of the app, which the tool writes when a module is added.
  const nodes = useNodesOf(index.data?.elements, path);

  // The tables a database step can name, as the file would import them: a package's from the
  // package (`@repo/db`, as the reader resolves it), its application's from their file.
  const tables = useMemo(
    () =>
      (index.data?.elements ?? [])
        .flatMap((element): KnownTable[] => {
          if (element.kind !== "table" || element.declaredAs === undefined) return [];
          const inPackage = /^packages\/([^/]+)\//.exec(element.path);
          const from = inPackage
            ? `@repo/${inPackage[1]}`
            : appSource !== undefined && element.path.startsWith(appSource)
              ? "#src/" + element.path.slice(appSource.length).replace(/\.ts$/, "")
              : undefined;
          if (from === undefined) return [];
          const name = element.name ?? element.declaredAs;
          const columns = element.columns.map((column) => column.name);
          const numbers = element.columns.filter(summable).map((column) => column.name);
          return [{ name, local: element.declaredAs, from, columns, numbers, path: element.path }];
        })
        .toSorted((a, b) => a.name.localeCompare(b.name)),
    [index.data, appSource],
  );

  // What the add menu creates when a part needs it (a table, an event, a function): beside the
  // workflow, as the explorer would make it from its folder, its `workflows/` left; and the files
  // the index reads elements of, for the menu to know when what it made is read.
  const indexed = useMemo(
    () => new Set((index.data?.elements ?? []).map((element) => element.path)),
    [index.data],
  );
  const creatingHere = useMemo(
    () =>
      index.drafts && {
        projectId: project.id,
        branch,
        folder: folderOf(path).replace(/\/workflows$/, ""),
        drafts: index.drafts,
      },
    [index.drafts, project.id, branch, path],
  );

  const frameworkOf = useFrameworkOf(project.id);
  // The other APIs of the project, which an HTTP call can name. As text: the list changes only
  // when what it says does.
  const otherApis = JSON.stringify(
    project.applications
      .filter((one) => one.type === "api" && one.slug !== /^apps\/([^/]+)\//.exec(path)?.[1])
      .map((one) => ({
        slug: one.slug,
        name: one.name,
        framework: frameworkOf(one.id),
        routes: routesOf(one.slug, index.data?.elements ?? []),
      })),
  );
  // What the values of a part can refer to: the names of the file where it is, the fields of the
  // input and of the event it emits or waits for (V3-valeur); what TypeScript proposes in an
  // expression, for the text the outline was read in, and where a value is in it.
  // The parts the drawer reads values of: those of the workflow, or of the route shown.
  const valued = useMemo(
    () =>
      outline ??
      (elementFile && flow ? { text: elementFile.text, nodes: flow.outline } : undefined),
    [outline, elementFile, flow],
  );
  const values = useMemo<ValuesContext | undefined>(() => {
    if (!valued) return undefined;
    // By its name, as the index resolved it from its import: two events of the application
    // exported under the same local name are told apart.
    const eventOf = (event?: string) => events.find((known) => known.name === event);
    const fieldsOf = (event?: string) => eventOf(event)?.fields ?? [];
    const elements = index.data?.elements ?? [];
    // What a launched workflow takes: the schema of the event that starts it, else its own.
    const launchedSchema = (slug?: string) => {
      const launched = elements.find(
        (element): element is IndexedWorkflow =>
          element.kind === "workflow" && element.slug === slug,
      );
      if (launched?.trigger.type === "event") return eventOf(launched.trigger.event)?.schema;
      return launched?.input;
    };
    const launchedFields = (slug?: string) =>
      (launchedSchema(slug)?.fields ?? []).filter((field) => field.parent === undefined);
    // Those of the event that starts it, else of the schema of its own a route's workflow has.
    const own = workflow?.kind === "workflow" ? workflow.input : undefined;
    const input = ((started ? started.schema : own)?.fields ?? []).filter(
      (field) => field.parent === undefined,
    );
    const fieldTypes = Object.fromEntries(
      input.flatMap((field) => {
        const kind = fieldKindOf(field);
        return kind
          ? [[field.name, field.array ? t("file.listOf", { type: wordsOf(kind) }) : wordsOf(kind)]]
          : [];
      }),
    );
    const fieldValueTypes = Object.fromEntries(
      input.map((field) => [
        field.name,
        {
          type: field.type,
          array: field.array,
          values: field.values,
          format: field.format,
          optional: field.optional,
        },
      ]),
    );
    // The signed-in user of the route, as the guard of the project gives it (ADR 0069).
    const text = wordsOf("text");
    const userFields = { id: text, name: text, role: "Role" };
    const tools = toolNames(valued.text);
    // An event, a table or a function the file imports has no type written: the selector said
    // nothing of it (TB-10, #462). It says what it is.
    const kinds = new Map(
      elements.flatMap((element) =>
        element.declaredAs === undefined ? [] : [[element.declaredAs, element.kind] as const],
      ),
    );
    const typed = (name: ScopeName): ScopeName => {
      const kind = name.origin === "module" && !name.type ? kinds.get(name.name) : undefined;
      return kind ? { ...name, type: t(`file.elementOf.${kind}`) } : name;
    };
    // A row read has the columns of its table, without TypeScript to say so.
    const rows = rowNames(valued.nodes, valued.text);
    const withColumns = (name: ScopeName) => {
      // A parameter given that row: its type names the step it comes from.
      const method = /^Awaited<ReturnType<\w+\["(\w+)"\]>>$/.exec(name.type ?? "")?.[1];
      // By name among what a step or a loop declares: a variable of a step's method may bear it too.
      const declared = name.origin === "step" || name.origin === "loop";
      const row = method
        ? rows.steps.get(method)
        : declared
          ? rows.names.get(name.name)
          : undefined;
      if (!row || row.many || name.origin === "module") return typed(name);
      const table = tableOf(path, row.database.table, elements);
      if (table?.kind !== "table") return typed(name);
      return {
        ...name,
        row: {
          table: row.database.tableName ?? table.name,
          fields: table.columns.map((column) => column.name),
        },
        fieldTypes: Object.fromEntries(table.columns.map((column) => [column.name, column.type])),
        // What each column holds as Drizzle gives it: a column read by a step is as certain as a
        // field of the input, so one that cannot be given to the field asked is refused (H2).
        fieldValueTypes: Object.fromEntries(
          table.columns.flatMap((column) => {
            const held = columnValueType(column);
            return held ? [[column.name, held]] : [];
          }),
        ),
      };
    };
    return {
      namesAt: (offset, call) =>
        namesAt(valued.text, offset, call)
          .filter((name) => name.origin !== "module" || !tools.has(name.name))
          .map((name) =>
            name.origin === "user"
              ? { ...name, fieldTypes: userFields }
              : // The input as the run takes it, or as a step it was given to takes it (`input: Input`):
                // the same schema, whichever name says it (H2). Only that parameter bears the type `Input`:
                // « New workflow » declares it, and no step or row is typed so.
                name.whole || name.type === "Input"
                ? { ...name, fieldTypes, fieldValueTypes }
                : withColumns(name),
          ),
      inputFields: started ? started.fields : input.map((field) => field.name),
      eventFields: (node) =>
        node.kind === "launch"
          ? launchedFields(node.workflow).map((field) => field.name)
          : node.kind === "emit" || node.kind === "wait"
            ? fieldsOf(node.event)
            : [],
      // A field of its own, not one of an object in it: the drawer gives only those.
      eventField: (node, name) =>
        node.kind === "launch"
          ? launchedFields(node.workflow).find((field) => field.name === name)
          : node.kind === "emit" || node.kind === "wait"
            ? eventOf(node.event)?.schema?.fields.find(
                (field) => field.parent === undefined && field.name === name,
              )
            : undefined,
      workflows,
      events,
      applications: JSON.parse(otherApis) as KnownApplication[],
      // By the import of the file, as the index names the table: none when it does not know it.
      tables,
      tableColumns: (node) => {
        const table =
          node.kind === "step" && node.database
            ? tableOf(path, node.database.table, elements)
            : undefined;
        return table?.kind === "table" ? table.columns.map((column) => column.name) : [];
      },
      tableTypes: (node) => {
        const table =
          node.kind === "step" && node.database
            ? tableOf(path, node.database.table, elements)
            : undefined;
        return table?.kind === "table"
          ? Object.fromEntries(table.columns.map((column) => [column.name, column.type]))
          : {};
      },
      tableFacts: (node) => {
        const table =
          node.kind === "step" && node.database
            ? tableOf(path, node.database.table, elements)
            : undefined;
        return table?.kind === "table"
          ? Object.fromEntries(
              table.columns.map((column) => [
                column.name,
                {
                  required: column.required,
                  filled: column.filled,
                  // No two rows share it: what an insert that updates can find the row by.
                  key:
                    column.unique === true ||
                    column.primaryKey === true ||
                    (table.indexes ?? []).some(
                      ({ kind, columns }) =>
                        kind === "unique" && columns.length === 1 && columns[0] === column.name,
                    ),
                },
              ]),
            )
          : {};
      },
      missingColumns: (node) => {
        if (node.kind !== "step" || !node.database) return [];
        const table = tableOf(path, node.database.table, elements);
        if (table?.kind !== "table") return [];
        const facts = Object.fromEntries(
          table.columns.map((column) => [column.name, { required: column.required }]),
        );
        return missingRequired(
          node.database,
          table.columns.map((column) => column.name),
          facts,
        );
      },
      // What a value of one of them is: a yes or no, one of its values, a moment (P15).
      columnType: (node, name) => {
        const table =
          node.kind === "step" && node.database
            ? tableOf(path, node.database.table, elements)
            : undefined;
        const column =
          table?.kind === "table" ? table.columns.find((each) => each.name === name) : undefined;
        return column && columnValueType(column);
      },
      completeAt: expressions ? completerIn(expressions, path, valued.text) : undefined,
      diagnoseAt: diagnoserIn(expressions, path, valued.text),
      // Found when it is asked for: the writer runs on the file once per click, not per render.
      showAt:
        (...places) =>
        () => {
          const { line, character } = positionIn(
            valued.text,
            valueStart(path, valued.text, places),
          );
          showCodeNow.current(line + 1, character);
        },
    };
  }, [
    valued,
    events,
    workflows,
    started,
    workflow,
    expressions,
    path,
    index.data,
    tables,
    t,
    otherApis,
  ]);

  // What a link of the documentation can name: the workflows, routes and events of the branch.
  const targets = useMemo(() => linkTargets(index.data?.elements ?? []), [index.data]);

  const refreshList = () =>
    void queryClient.invalidateQueries({ queryKey: getListDraftsQueryKey(project.id, { branch }) });

  /** The draft is gone from the server: the file shows as read, in the same editor. */
  const dropDraft = () => {
    setGivenUp(true);
    queue.moveOn(null);
    queryClient.removeQueries({ queryKey: draftKey });
  };

  /**
   * The draft this page's text was typed over, for a save to say it (test of 2026-12-13): the
   * server refuses it when another tab, or someone else, saved the draft since. Left out when
   * not known, or to keep this text over theirs (`over`).
   */
  const previousOf = (over: boolean) =>
    over || queue.basedOn() === undefined ? {} : { previous: queue.basedOn() };

  /** The text it was typed over, for the server to merge a draft saved since (ADR 0034). */
  const ancestorOf = (over: boolean) => {
    const ancestor = queue.ancestorText();
    return over || ancestor === undefined ? {} : { ancestor };
  };

  /**
   * The write of a text, run by the queue: a save as a draft, or the draft given up when the text
   * is the file as read. It reads what is known when it runs, not when it was typed. `over` keeps
   * the text over a draft saved elsewhere since (« Garder mon texte »). `mergedFrom` puts the two
   * together instead (« Fusionner les deux »), from that text.
   */
  const persist =
    (text: string, over = false, mergedFrom?: string) =>
    async () => {
      const now = latest.current;
      if (!now.base) return;
      // A merge is always sent: given up, it would take the draft saved elsewhere with it.
      const unchanged =
        mergedFrom === undefined &&
        now.original !== undefined &&
        text === now.original &&
        now.base.baseSha === now.fileSha;
      if (unchanged) {
        // Whether the list has the draft yet or not: a discard of no draft does no harm.
        await discardDraft(project.id, { branch, path });
        renamedColumns.current = [];
        dropDraft();
      } else {
        const renames = renamedColumns.current;
        const saved = await saveDraft(project.id, {
          branch,
          path,
          content: text,
          base: now.base.base,
          baseSha: now.base.baseSha,
          ...previousOf(over),
          ...(mergedFrom === undefined ? ancestorOf(over) : { ancestor: mergedFrom }),
          savedBy: TAB_ID,
          renames,
        });
        // Those renamed during the save are told by the next one.
        renamedColumns.current = renamedColumns.current.slice(renames.length);
        if (saved.content === text || typeof saved.content !== "string") {
          queue.moveOn(saved.updatedAt, text);
        } else {
          // Merged with a draft saved since (ADR 0034): the text saved is theirs and this one
          // together. Taken in the page when nothing was typed since; else the next save merges
          // again over the same draft, where the changes both sides share do not conflict.
          if (latest.current.typed === text && !queue.hasWaiting()) {
            queue.moveOn(saved.updatedAt, saved.content);
            setTyped(saved.content);
          }
          setMerged(
            draftConflicts(saved.content) ? t("file.savedMergedConflicts") : t("file.savedMerged"),
          );
        }
        queryClient.setQueryData(draftKey, saved);
        setGivenUp(false);
      }
      refreshList();
    };

  // What a write reads when it runs: the latest of each, not the one of the render that set it.
  const latest = useRef({ base, original, fileSha: file.data?.sha ?? null, persist, typed });
  useEffect(() => {
    latest.current = { base, original, fileSha: file.data?.sha ?? null, persist, typed };
  });

  // Typing waits a moment before it is saved; leaving the file saves what waits, through the
  // queue: after the save on its way.
  const pending = useRef<string | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      if (pending.current !== undefined) {
        queue.save(latest.current.persist(pending.current), pending.current);
      }
    },
    [queue],
  );
  // Closing the tab while a save waits, or an edit on its way, asks first.
  useHoldUnload(unsaved || visual.editing);

  // What the pane shows of the server, nothing typed over it: the draft the next text is typed
  // over. Once something is typed, it stays the draft it was typed over, until a save moves it on.
  useEffect(() => {
    if (typed === undefined && !unsaved && !mergeLocked) {
      queue.moveOn(draftData?.updatedAt ?? null, typeof shown === "string" ? shown : undefined);
    }
  });
  // The list says the draft was saved since the one the pane shows (another tab, someone else),
  // nothing typed here: the pane reads it again, as nothing of this page is lost.
  const behind =
    typed === undefined &&
    !unsaved &&
    draftData !== undefined &&
    summary !== undefined &&
    Date.parse(summary.updatedAt) > Date.parse(draftData.updatedAt);
  const refetchDraft = draft.refetch;
  useEffect(() => {
    if (behind) void refetchDraft();
  }, [behind, refetchDraft]);
  // Something is typed here over a draft saved elsewhere since: said, before a save is refused or
  // a commit takes their text and not this one (test of 2026-12-13). The list may lag behind a
  // save of this pane, never ahead of it: only a later draft is someone else's.
  const basedOn = queue.basedOn();
  const savedElsewhere =
    typed !== undefined &&
    !unsaved &&
    !mergeShown &&
    wantsDraft &&
    basedOn !== undefined &&
    (basedOn === null || Date.parse(summary.updatedAt) > Date.parse(basedOn));
  // A save refused for it: the same notice, which says nothing was saved.
  const refusedElsewhere =
    save.state === "failed" && answeredProblem(save.error) === "draft_changed";
  // The soft lock (ADR 0019): the draft was typed in another tab, or by someone else, a moment
  // ago. Said before anything is typed here, as a save would then go over their text; nothing is
  // refused. Once that notice above says more, it alone is shown.
  const now = useNow();
  const editedBy = wantsDraft ? summary.savedBy : null;
  const editedElsewhere =
    editedBy !== null &&
    editedBy !== TAB_ID &&
    !savedElsewhere &&
    !refusedElsewhere &&
    now - Date.parse(summary!.updatedAt) < EDITED_LATELY_MS;

  // The draft given up in Changements: what is typed, and waits, goes with it, and what was said of
  // its saves and its merge.
  const seenDiscards = useRef(discarded);
  useEffect(() => {
    if (seenDiscards.current === discarded) return;
    seenDiscards.current = discarded;
    clearTimeout(timer.current);
    pending.current = undefined;
    setQueued(false);
    setTyped(undefined);
    setReplaced(undefined);
    setMerged(undefined);
    setFailure(undefined);
    setMergeFailure(undefined);
    setGivenUp(true);
    queue.moveOn(null);
    queryClient.removeQueries({ queryKey: draftKey });
  }, [discarded, queryClient, draftKey, queue]);

  const onChange = (text: string) => {
    // What the page shows already: the editor says it again when the text it shows is replaced.
    if (text === shown) return;
    setTyped(text);
    setMerged(undefined);
    setFailure(undefined);
    commands.clearNotice();
    pending.current = text;
    setQueued(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      pending.current = undefined;
      setQueued(false);
      queue.save(persist(text), text);
    }, SAVE_DELAY_MS);
  };

  /** What waits is saved at once; with nothing waiting, a save that failed is tried again. */
  function saveNow() {
    const waiting = pending.current;
    if (waiting === undefined) {
      queue.retryNow();
      return;
    }
    clearTimeout(timer.current);
    pending.current = undefined;
    setQueued(false);
    queue.save(persist(waiting), waiting);
  }

  // Ctrl S saves what waits at once, wherever the focus is in the page: never the browser's « save
  // the page ». With nothing waiting, it tries again at once a save the tool did not answer.
  const formatOnSave = usePreference((preferences) => preferences.formatOnSave);
  useShortcut(KEYMAP.save, () => {
    // Formatted first when the option asks it: the text it gives waits, then goes with the save.
    if (formatOnSave) void commands.formatBeforeSave().then(saveNow);
    else saveNow();
  });

  /** What waits to be saved is dropped: it goes with the draft, or was typed before a merge. */
  const dropWaiting = () => {
    clearTimeout(timer.current);
    pending.current = undefined;
    setQueued(false);
  };

  /**
   * An image replaced by other bytes, in base64: saved as its draft through the queue, as a text
   * is, from where the file was read or its draft started.
   */
  const replaceBytes = (bytes: string) => {
    setFailure(undefined);
    setReplaced(bytes);
    queue.save(async () => {
      const now = latest.current;
      if (!now.base) return;
      const saved = await saveDraft(project.id, {
        branch,
        path,
        content: bytes,
        encoding: "base64",
        base: now.base.base,
        baseSha: now.base.baseSha,
        ...previousOf(false),
      });
      queue.moveOn(saved.updatedAt);
      queryClient.setQueryData(draftKey, saved);
      setGivenUp(false);
      refreshList();
    });
  };

  /**
   * The bytes of a draft kept over what the branch made of the file since: a merge, which for
   * bytes moves the draft's base to the head and keeps them.
   */
  const keepBytes = async () => {
    setFailure(undefined);
    try {
      let result: Awaited<ReturnType<typeof mergeDraft>> | undefined;
      const ran = await queue.merge(async () => {
        result = await mergeDraft(project.id, { branch, path });
      });
      if (!ran || result === undefined) return;
      queue.moveOn(result.draft.updatedAt);
      queryClient.setQueryData(draftKey, result.draft);
      setGivenUp(false);
      refreshList();
    } catch (error) {
      setFailure(repositoryRefusal(error));
    }
  };

  const giveUp = async () => {
    // What waits to be saved goes with the draft.
    dropWaiting();
    setFailure(undefined);
    setMergeFailure(undefined);
    if (onGiveUpNew) {
      try {
        await onGiveUpNew();
      } catch (error) {
        setFailure(error instanceof DeletionWaits ? error.message : repositoryRefusal(error));
      }
      return;
    }
    try {
      // An edit asked on the way to the button (a field left writes what is typed in it), and one
      // a field queued behind an edit on its way, land first, and go with the draft: landed after
      // the discard, their save would bring it back.
      await visual.settled();
      dropWaiting();
      const ran = await queue.giveUp(async () => {
        await discardDraft(project.id, { branch, path });
        dropDraft();
        refreshList();
        // Giving up a deletion gives up what it rewrote too (the schema's export): the panes of
        // those files read their draft again.
        void queryClient.invalidateQueries({
          predicate: ({ queryKey }) =>
            queryKey[0] === getReadDraftQueryKey(project.id)[0] &&
            (queryKey[1] as { branch?: string } | undefined)?.branch === branch,
        });
      });
      if (ran) {
        dropWaiting();
        setTyped(undefined);
        setReplaced(undefined);
        setMerged(undefined);
      }
    } catch (error) {
      setFailure(repositoryRefusal(error));
    }
  };

  /**
   * The draft saved elsewhere takes the place of what is typed here, which is dropped: read again
   * through the queue, after any write on its way.
   */
  const takeSaved = () => {
    dropWaiting();
    setFailure(undefined);
    queue.save(async () => {
      await queryClient.refetchQueries({ queryKey: draftKey, exact: true });
      const taken = queryClient.getQueryData<{ updatedAt: string; content: string | null }>(
        draftKey,
      );
      queue.moveOn(taken?.updatedAt ?? null, taken?.content ?? undefined);
      setTyped(undefined);
      refreshList();
    });
  };

  /** What is typed here is saved over the draft saved elsewhere, which it replaces. */
  const keepTyped = () => {
    const text = pending.current ?? typed;
    if (text === undefined) return;
    dropWaiting();
    setFailure(undefined);
    queue.save(persist(text, true), text);
  };

  /** What is typed here and the draft saved elsewhere, put together by the server (ADR 0034). */
  const mergeElsewhere = (theirs: string) => {
    const text = pending.current ?? typed;
    if (text === undefined) return;
    dropWaiting();
    setFailure(undefined);
    queue.save(persist(text, false, mergeAncestor(original ?? "", text, theirs)), text);
  };

  const merge = async () => {
    setMerging(true);
    setFailure(undefined);
    setMergeFailure(undefined);
    // Everything typed is on the server, the queue's save and the text that waited: a merge that
    // fails then can be asked again. Not when a save failed: a merge would drop what it held.
    let saved = false;
    try {
      // An edit asked on the way to the button (a field left writes what is typed in it), and one
      // a field queued behind an edit on its way, land first, and are saved before the server
      // merges: saved after the merge, the text of before it would come back on the merged base,
      // and the merge would be lost; dropped after it, what was typed would be. A field typed in
      // meanwhile is left as the lock would leave it (a field disabled loses the focus), and what
      // it holds lands too: nothing waits under the lock, to be lost with the pane. Then the file
      // is locked until the merge ends, in this commit: no key gets in after what is saved here.
      for (;;) {
        await visual.settled();
        const field = document.activeElement;
        if (!isField(field) || !panels.current?.contains(field)) break;
        field.blur();
        if (document.activeElement === field) break;
      }
      flushSync(() => queue.lock(true));
      const waiting = pending.current;
      dropWaiting();
      let result: Awaited<ReturnType<typeof mergeDraft>> | undefined;
      const ran = await queue.merge(async () => {
        if (waiting !== undefined) await latest.current.persist(waiting)();
        saved = true;
        result = await mergeDraft(project.id, { branch, path });
      });
      if (!ran || result === undefined) return;
      // The code took no key while the server merged: whatever waits all the same was typed in
      // the text of before the merge.
      dropWaiting();
      queue.moveOn(result.draft.updatedAt);
      queryClient.setQueryData(draftKey, result.draft);
      setGivenUp(false);
      setTyped(undefined);
      setMerged(
        result.deleted
          ? t("file.recreated")
          : result.conflicts > 0
            ? t("file.mergedConflicts", { count: result.conflicts })
            : t("file.mergedClean"),
      );
      refreshList();
    } catch (error) {
      if (saved) setMergeFailure(repositoryRefusal(error));
      else setFailure(repositoryRefusal(error));
    } finally {
      setMerging(false);
      // Freed once the merged draft is in the cache: a pane opened again meanwhile shows it as
      // it takes keys again. Freed too when this pane is gone.
      queue.lock(false);
    }
  };

  const header = (
    <div className="@container flex items-center gap-2 border-b py-1.5 pr-2 pl-4">
      <FileCode aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      {/* What does not fit is cut here, never drawn under the controls beside it. */}
      <div className="flex min-w-0 flex-1 items-baseline gap-2 overflow-hidden">
        {/* Its whole path on hover, when the folder beside it is gone. It gives way a little faster
            than the trigger of a workflow, which would go under its three letters at the narrowest
            editor with a draft, where the text is drawn wider (Linux). */}
        <CutText
          as="h1"
          id={titleId}
          className="shrink-[1.1] truncate text-sm font-semibold"
          title={path}
        >
          {fileName(path)}
        </CutText>
        {binary && formatOf(path) !== undefined && (
          // A file the editor does not open: its format, which no status bar says (V3-fichier-ordinaire).
          <CutText
            title={t("file.format")}
            className="shrink-0 rounded border px-1.5 font-mono text-[11px] leading-4 text-muted-foreground"
          >
            {formatOf(path)}
          </CutText>
        )}
        {/* The folder takes only the room the names leave: it is in the tree. Grown from nothing
            up to its width, it is cut, then gone, before any name is. Under three letters it goes
            to a second line, out of sight: never a letter alone, which would read as a word. Its
            first line holds a zero-width space, the baseline of the row once the folder is gone. */}
        <CutText
          className="flex h-4 max-w-max min-w-0 grow basis-0 flex-wrap overflow-hidden font-mono text-xs text-muted-foreground before:content-['\200b']"
          title={path}
        >
          <span className="min-w-[3ch] flex-[1_1_3ch] truncate">
            {folderOf(path) || t("files.root")}
          </span>
        </CutText>
        {elementFile?.elements.map((element) => (
          <ElementHeading key={`${element.kind}:${element.at.from}`} element={element} />
        ))}
      </div>
      {/* The live region says the state once; the countdown beside it is not read out each
          second (F-editeur-etats). */}
      <CutText
        as="p"
        role="status"
        className={cn(
          // Empty, it is a live region and nothing else: `-mr-2` takes back its gap of the row, so
          // that the names and the tabs beside it do not have a hole between them.
          "flex shrink-0 items-center gap-1 text-xs whitespace-nowrap empty:-mr-2",
          retryAt === undefined ? "text-muted-foreground" : "text-status-waiting",
        )}
        title={
          retryAt !== undefined
            ? t("save.keptHere")
            : hasDraft || save.state === "saving"
              ? t("save.automatic")
              : undefined
        }
      >
        {save.state === "saving" ? (
          <>
            <LoaderCircle aria-hidden className="size-3.5 animate-spin" /> {t("common:saving")}
          </>
        ) : retryAt !== undefined ? (
          <>
            <CloudOff aria-hidden className="size-3.5" /> {t("save.unsaved")}
          </>
        ) : hasDraft ? (
          save.state === "saved" ? (
            <>
              <CloudCheck aria-hidden className="size-3.5" /> {t("save.saved")}
            </>
          ) : (
            t("save.draft")
          )
        ) : (
          ""
        )}
      </CutText>
      {retryAt !== undefined && save.state !== "saving" && (
        <>
          <RetryCountdown key={retryAt} at={retryAt} />
          <Button
            variant="ghost"
            size="sm"
            className="shrink-0"
            title={t("save.now")}
            onClick={() => queue.retryNow()}
          >
            {t("common:actions.retry")}
          </Button>
        </>
      )}
      {hasDraft && !readOnly && (
        // Before the tabs, in the room the name leaves, and not after them: a draft appearing
        // pushes nothing, so a click meant for « Code » never falls on it (test of 2026-12-26;
        // before, with it last in the row, the tabs moved left under the pointer when it came, and
        // a draft was nearly lost, test of 2026-12-13). Asked once. Its icon alone in a narrow
        // pane, its name kept for a screen reader and on hover: the names beside it get the room.
        <Button
          variant="ghost"
          size="sm"
          title={t("drafts.discardOne")}
          onClick={() => setAskGiveUp(true)}
        >
          <Undo2 aria-hidden /> <span className="@max-3xl:sr-only">{t("drafts.discardOne")}</span>
        </Button>
      )}
      {/*
        Kept in the row off the steps, hidden and with no width (`-ml-2` takes back the gap): the
        row keeps its height, so the tabs under it do not move, and the names get its room.
      */}
      {(workflow !== undefined || flows.length > 0) && (
        <Segmented
          className={stepsHidden ? "invisible -ml-2 max-w-0 overflow-hidden" : undefined}
          label={t("views.workflow")}
          size="sm"
          value={view}
          // Their icons only in a wide pane: in a narrow one, the names beside them get the room.
          options={[
            {
              value: "organigram",
              label: t("views.flowchart"),
              icon: <Workflow aria-hidden className="@max-5xl:hidden" />,
            },
            {
              value: "pile",
              label: t("views.stack"),
              icon: <List aria-hidden className="@max-5xl:hidden" />,
            },
            {
              value: "code",
              label: t("views.code"),
              icon: <Code aria-hidden className="@max-5xl:hidden" />,
            },
          ]}
          onChange={(next) => setPreferences({ editorView: next })}
        />
      )}
      {event !== undefined && (
        <Segmented
          label={t("views.event")}
          size="sm"
          value={eventView}
          options={[
            {
              value: "form",
              label: t("views.form"),
              icon: <List aria-hidden className="@max-5xl:hidden" />,
            },
            {
              value: "code",
              label: t("views.code"),
              icon: <Code aria-hidden className="@max-5xl:hidden" />,
            },
          ]}
          onChange={(next) => setPreferences({ eventView: next })}
        />
      )}
      {tablesHere.length > 0 && (
        <Segmented
          label={t("views.table")}
          size="sm"
          value={tableView}
          options={[
            {
              value: "form",
              label: t("views.form"),
              icon: <List aria-hidden className="@max-5xl:hidden" />,
            },
            {
              value: "code",
              label: t("views.code"),
              icon: <Code aria-hidden className="@max-5xl:hidden" />,
            },
          ]}
          onChange={(next) => setPreferences({ tableView: next })}
        />
      )}
      {language === "csv" && (
        <Segmented
          label={t("views.csv")}
          size="sm"
          value={csvView}
          options={[
            {
              value: "table",
              label: t("views.rows"),
              icon: <Table aria-hidden className="@max-5xl:hidden" />,
            },
            {
              value: "source",
              label: t("views.source"),
              icon: <Code aria-hidden className="@max-5xl:hidden" />,
            },
          ]}
          onChange={(next) => setPreferences({ csvView: next })}
        />
      )}
      {markdown && (
        <Segmented
          label={t("views.markdown")}
          size="sm"
          value={markdownView}
          options={[
            {
              value: "source",
              label: t("views.source"),
              icon: <Code aria-hidden className="@max-5xl:hidden" />,
            },
            {
              value: "split",
              label: t("views.split"),
              icon: <Columns2 aria-hidden className="@max-5xl:hidden" />,
            },
            {
              value: "preview",
              label: t("views.preview"),
              icon: <Eye aria-hidden className="@max-5xl:hidden" />,
            },
          ]}
          onChange={(next) => setPreferences({ markdownView: next })}
        />
      )}
      {shown !== undefined && shown !== null && !codeHidden && !stepsHidden && (
        // The main commands of the code, their keys in their tooltips (F-raccourcis).
        <div className="flex shrink-0 items-center gap-1">
          <IconButton
            label={t("file.search")}
            shortcut="find"
            onClick={() => handle.current?.search()}
          >
            <Search aria-hidden />
          </IconButton>
          {canWrite && language === "typescript" && path.endsWith(".ts") && (
            // Gone from a narrow pane, where the names need the room: its keys and the menu of a
            // right click format the file there.
            <IconButton
              className="@max-xl:hidden"
              label={t("code.format")}
              shortcut="format"
              disabled={locked || commands.busy}
              onClick={() => commands.run("format")}
            >
              <WandSparkles aria-hidden />
            </IconButton>
          )}
        </div>
      )}
      <GiveUpDraftDialog
        file={fileName(path)}
        open={askGiveUp}
        onOpenChange={setAskGiveUp}
        onGiveUp={() => void giveUp()}
      />
    </div>
  );

  // A draft opens without its file when the branch does not have it: added, or deleted since.
  const draftOnly =
    draftData !== undefined && (summary?.kind === "added" || fileError?.status === 404);
  let instead: ReactNode;
  if (file.isPending || (wantsDraft && draft.isPending)) {
    instead = <Loading>{t("file.reading")}</Loading>;
  } else if (wantsDraft && draft.data === undefined && draftError?.status !== 404) {
    // A draft the list has but that could not be read: never the file in its place, which a save
    // would write over the draft. A 404 is a draft gone meanwhile: the file as read is right.
    instead = (
      <LoadError onRetry={() => draft.refetch()}>
        {t("file.draftUnread", { reason: repositoryRefusal(draftError) })}
      </LoadError>
    );
  } else if (shown === null) {
    // A file deleted by its draft, text or not: what the next commit does to it, and the way back.
    instead = (
      <StateBlock
        icon={Trash2}
        actions={
          canWrite && (
            <Button onClick={() => void giveUp()}>
              <Undo2 aria-hidden /> {t("deletion.keep")}
            </Button>
          )
        }
      >
        <p>{t("file.toDelete")}</p>
      </StateBlock>
    );
  } else if (!file.data && !draftOnly) {
    instead =
      fileError?.status === 404 ? (
        <StateBlock icon={FileX}>
          <p>
            <Trans
              t={t}
              i18nKey="file.gone"
              values={{ branch }}
              components={{ code: <InlineCode /> }}
            />
          </p>
        </StateBlock>
      ) : fileError?.status === 413 ? (
        <StateBlock
          icon={FileExclamationPoint}
          actions={<DownloadFile projectId={project.id} branch={branch} path={path} />}
        >
          <p>{t("file.tooLarge")}</p>
        </StateBlock>
      ) : (
        <LoadError onRetry={() => void file.refetch()}>{repositoryRefusal(fileError)}</LoadError>
      );
  } else if (binary) {
    const writable = readOnlyBranch === undefined;
    instead = (
      <BinaryFile
        projectId={project.id}
        branch={branch}
        path={path}
        file={file.data && { sha: file.data.sha, size: file.data.size }}
        draft={replaced ?? draftBytes}
        stale={wantsDraft && summary.stale && replaced === undefined}
        saving={save.state === "saving" || mergeShown}
        failure={save.state === "failed" ? repositoryRefusal(save.error) : failure}
        onReplace={writable ? replaceBytes : undefined}
        onGiveUp={
          writable && (hasDraft || replaced !== undefined) ? () => void giveUp() : undefined
        }
        onKeep={writable ? () => void keepBytes() : undefined}
      />
    );
  }
  if (instead !== undefined) {
    return (
      <>
        {header}
        {/* In the middle of the pane, as a page with nothing else to show. */}
        <div className="flex flex-1 flex-col items-center justify-center overflow-auto p-6">
          {instead}
        </div>
      </>
    );
  }

  const text = shown ?? "";
  const why =
    save.state === "failed" && !refusedElsewhere ? repositoryRefusal(save.error) : failure;
  // What the list says of a draft given up no longer holds: nothing to merge, no conflicts. A
  // merge saves what is typed before the server merges: it is offered unless a save failed, which
  // it would drop. While it merges, « Fusion… » says why nothing is written.
  const offerMerge =
    wantsDraft &&
    summary.stale &&
    (why === undefined || mergeShown) &&
    readOnlyBranch === undefined;
  const conflicted =
    wantsDraft && summary.conflicted && typed === undefined && merged === undefined;
  /** Adds the Return of an HTTP workflow that answers nothing, last in `run`. */
  const giveBack = (name: string) =>
    void visual.edit({
      kind: "insert",
      place: { last: "run" },
      part: { kind: "return", value: name },
    });
  const chart = workflow && {
    workflow,
    text: outline?.text,
    inputFields: triggerFields,
    drawerOpen: chosen !== undefined,
    selected: chosen ? nodeId(chosen) : undefined,
    together: moves.ids,
    selectedAction: visual.action,
    onSelect: visual.choose,
  };

  // The steps of a workflow, in its views or its code; the code of any other file.
  const steps = (
    <>
      {eventForm && (
        <div className="min-h-0 flex-1 overflow-auto" data-scroll="">
          <EventForm
            event={event}
            workflows={linkedWorkflows}
            applications={project.applications}
            onOpen={onOpen}
            onConstrain={canWrite ? onConstrain : undefined}
            onField={canWrite ? onField : undefined}
            onAddField={canWrite ? onAddField : undefined}
            onRule={canWrite ? onRule : undefined}
            onAddRule={canWrite ? onAddRule : undefined}
            locked={locked}
          />
        </div>
      )}
      {tableForm && (
        <div className="min-h-0 flex-1 overflow-auto" data-scroll="">
          {/* Wider than a form of one column: the constraints and their buttons at the end of a row
              were out of sight, in a page with room for them. */}
          <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 p-4">
            {tablesHere.map((table, place) => (
              <TableForm
                key={table.declaredAs ?? place}
                table={table}
                place={place}
                tables={relationTargets}
                edits={tableEdits}
                locked={locked}
                oldVersionColumns={index.data?.oldVersionColumns}
              />
            ))}
            <WritersOnly>
              <p className="text-xs text-muted-foreground">{t("file.renameHint")}</p>
            </WritersOnly>
          </div>
        </div>
      )}
      {csvTable && (
        <div className="min-h-0 flex-1 overflow-auto" data-scroll="">
          <CsvTable text={text} name={fileName(path)} />
        </div>
      )}
      {markdownOnly && (
        <MarkdownPreview
          text={text}
          className="flex-1"
          links={pageLinks(project.slug, branch, path)}
        />
      )}
      {flowView && elementFile && (
        <div className="relative min-h-0 flex-1">
          <KnownNodes nodes={nodes}>
            <FlowCharts
              path={path}
              text={elementFile.text}
              flows={flows}
              view={flowView}
              workflows={allWorkflows}
              tables={allTables}
              known={tables}
              {...(readOnly === undefined && !mergeLocked ? { onEdit: visual.edit } : {})}
              {...(onNewWorkflow && { onNewWorkflow })}
              swaggerUrl={swaggerUrl}
              {...(index.drafts && {
                users: {
                  project: { id: project.id, slug: project.slug },
                  branch,
                  folder: folderOf(path),
                  drafts: index.drafts,
                },
              })}
              onShowCode={showCode}
              onOpen={(other) => onOpen?.(other)}
              at={flowAt}
              onAt={setFlowAt}
              visual={visual}
              moves={moves}
              nodes={nodes}
              problems={elementFile?.problems ?? []}
              constants={named}
              mergeLocked={mergeLocked}
              values={values}
            />
          </KnownNodes>
        </div>
      )}
      {codeHidden && chart && workflow && (
        <ChartPane
          workflow={workflow}
          view={organigram ? "organigram" : "pile"}
          nodes={nodes}
          problems={elementFile?.problems ?? []}
          missingColumns={values?.missingColumns}
          constants={named}
          moves={moves}
          writes={readOnly === undefined}
          locked={mergeLocked}
          hidden={stepsHidden}
          chart={{
            ...chart,
            ...(visual.addInRun && {
              adds: { near: visual.add, inRun: visual.addInRun },
              onGiveBack: giveBack,
            }),
          }}
          onOpen={(node, why) => {
            const serial = visual.open(node);
            setOpenFor(why && { serial, why });
          }}
          onRemove={(node) => void visual.remove(node)}
          onShowCode={showCode}
          {...(visual.addInRun &&
            !organigram && {
              onRename: (node: OutlineNode, name: string) =>
                visual.edit({ kind: "rename", at: node.at.from, name }),
            })}
          menu={
            visual.adding && (
              <AddPartMenu
                open={visual.adding.open}
                onOpenChange={(open) => {
                  if (open) visual.reopenAdding();
                  else visual.stopAdding();
                }}
                anchor={visual.adding.opener}
                where={visual.adding.where}
                events={events}
                tables={tables}
                workflows={workflows}
                functions={functions}
                nodes={nodes}
                indexed={indexed}
                create={creatingHere}
                // While it merges, adding waits, as for an edit on its way: no part is refused for
                // it, and no refusal stays once it ends.
                waiting={visual.editing || mergeLocked}
                preview={visual.previewAdd}
                onAdd={visual.submitAdd}
              />
            )
          }
          drawer={
            chosen && (
              <StepDrawer
                key={visual.serial}
                node={chosen}
                undoing={undoesStep(workflow.outline, chosen)}
                onClose={visual.close}
                onShowCode={showCode}
                onEdit={visual.edit}
                onAdd={visual.add}
                busy={visual.editing}
                hidden={stepsHidden}
                readOnly={readOnly}
                locked={mergeLocked}
                values={values}
                text={outline?.text}
                path={path}
                action={visual.action}
                openFor={openFor && openFor.serial === visual.serial ? openFor.why : undefined}
              />
            )
          }
        />
      )}
      <div
        className={cn(
          // No ceiling here: the editor takes the whole height of the pane (the shared look stops
          // a block of code at 32 rem, which cut the code half way down a tall screen).
          "@container min-h-0 flex-1 [--code-leading:1.5] [--code-max-h:none] [--code-size:0.8125rem]",
          codeHidden && "hidden",
        )}
      >
        {/* The preview of a Markdown file beside its source, under it in a narrow pane. The code
            keeps its place in the tree whatever the view: it is never mounted again. */}
        <SplitPane
          id="markdown"
          label={t("views.previewWidth")}
          className="h-full"
          start={
            <div className="min-h-0 min-w-0 flex-1">
              <Suspense fallback={<Loading>{t("repository:conflicts.editorLoading")}</Loading>}>
                <CodeContextMenu
                  editor={handle}
                  readOnly={locked}
                  named={languageId !== undefined}
                  formats={language === "typescript" && path.endsWith(".ts")}
                  partAtCaret={() => partAtCaret() !== undefined}
                  onCommand={commands.run}
                  onOpenPart={openPart}
                  onNotice={commands.say}
                  onCopyLink={() => {
                    if (handle.current) void copyLineLink(handle.current.selectedLines());
                  }}
                >
                  <FileEditor
                    text={text}
                    language={language}
                    readOnly={locked}
                    labelledBy={titleId}
                    languageServer={
                      languageId && languageServer?.client
                        ? {
                            client: languageServer.client,
                            path,
                            languageId,
                            lint: languageServer.lint ?? undefined,
                            mute: silent ? "all" : installDue ? "modules" : undefined,
                          }
                        : undefined
                    }
                    onChange={onChange}
                    onCursor={setCursor}
                    onErrors={(found) => {
                      setErrors(silent ? 0 : countable(found, installDue).length);
                      onErrors?.(path, found);
                    }}
                    onReady={(ready) => {
                      handle.current = ready;
                      setEditorReady(true);
                    }}
                    onCommand={commands.run}
                    onLineLink={(lines) => void copyLineLink(lines)}
                  />
                </CodeContextMenu>
              </Suspense>
            </div>
          }
          end={
            markdownBeside && (
              <MarkdownPreview
                text={text}
                className="flex-1"
                links={pageLinks(project.slug, branch, path)}
              />
            )
          }
        />
      </div>
      {!codeHidden && commands.references && (
        <ReferencesPanel
          projectId={project.id}
          branch={branch}
          path={path}
          text={text}
          list={commands.references}
          onOpen={commands.open}
          onClose={() => {
            commands.closeReferences();
            handle.current?.focus();
          }}
        />
      )}
      {(!codeHidden || csvTable) && (
        <FileStatusBar
          projectId={project.id}
          branch={branch}
          text={text}
          table={csvTable}
          language={language}
          languageServer={languageId ? languageServer : undefined}
          cursor={cursor}
          errors={languageId ? errors : 0}
          onGoToError={() => handle.current?.goToError()}
          readAt={file.data?.commit}
          onReread={() => void file.refetch()}
        />
      )}
    </>
  );

  return (
    <>
      {header}
      {/* A reader is told once, in the header of every page. */}
      {readOnly !== undefined && canWrite && (
        <Notice info>{t("file.readOnlyBecause", { reason: readOnly })}</Notice>
      )}
      {migrationNote(path) !== undefined && <Notice info>{migrationNote(path)}</Notice>}
      {why !== undefined && <Notice>{t("save.failed", { reason: why })}</Notice>}
      {editedElsewhere && readOnly === undefined && (
        <Notice key="editing">
          <Trans
            t={t}
            i18nKey="save.editedElsewhere"
            components={{ when: <Time value={summary!.updatedAt} /> }}
          />
        </Notice>
      )}
      {(savedElsewhere || refusedElsewhere) && readOnly === undefined && (
        <Notice key="elsewhere">
          <SavedElsewhere
            projectId={project.id}
            branch={branch}
            path={path}
            updatedAt={summary?.updatedAt}
            original={original ?? ""}
            mine={typed ?? ""}
            refused={refusedElsewhere}
            merging={save.state === "saving"}
            onMerge={mergeElsewhere}
            onTake={takeSaved}
            onKeep={keepTyped}
          />
        </Notice>
      )}
      {offerMerge ? (
        <Notice key="stale">
          <span ref={handBack} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {t("file.stale")}
            <Button size="sm" variant="outline" disabled={mergeShown} onClick={() => void merge()}>
              <GitMerge aria-hidden /> {mergeShown ? t("file.merging") : t("file.merge")}
            </Button>
          </span>
        </Notice>
      ) : (
        conflicted && <Notice key="conflicts">{t("file.conflicts")}</Notice>
      )}
      {keptVersion !== undefined && (
        <Notice info>
          {t("file.keptVersion", { version: keptVersion })}{" "}
          <Link {...versionsHelpLink()} className={textLink}>
            {t("commit.versionsHelp")}
          </Link>
        </Notice>
      )}
      {/* What the formatter said of the last edit: said as it comes, the focus left in the field,
          far from it, and shown in one place, above the tabs, whatever tab or view is in sight. A
          change of tab or view neither says it again nor moves the tabs. */}
      <Status>{visual.notice !== undefined && <Notice>{visual.notice}</Notice>}</Status>
      {/* The steps keep their place whether the code reads as a workflow or not (typed all
          away, or written from nothing): the editor in them stays, with its caret and history. */}
      <Tabs.Root
        ref={panels}
        value={workflow ? tab : "steps"}
        // The drawer of a step stays open behind the other tabs: a field left for one writes
        // what is typed in it, and says there why it could not be, back on the steps.
        onValueChange={showTab}
        className="flex min-h-0 flex-1 flex-col"
      >
        {workflow && (
          <TabList
            label={t("views.parts")}
            tabs={WORKFLOW_TABS.map((value) => ({ value, label: t(`tabs.${value}`) }))}
            className="shrink-0 px-2"
          />
        )}
        {/* Mounted behind the other tabs. Not a stop of the keyboard: what it holds is. */}
        <Tabs.Panel
          value="steps"
          keepMounted
          tabIndex={-1}
          className="flex min-h-0 flex-1 flex-col outline-none"
          {...(workflow ? {} : NOT_A_PANEL)}
        >
          {steps}
        </Tabs.Panel>
        {workflow && (
          <>
            {/* Mounted behind the other tabs: what is typed, why it was refused on the way out,
                and a write on its way, stay. */}
            <Tabs.Panel
              value="settings"
              keepMounted
              className="min-h-0 flex-1 overflow-auto outline-none focus-visible:inset-ring-2 focus-visible:inset-ring-ring"
              data-scroll=""
            >
              <WorkflowSettings
                workflow={workflow}
                started={started}
                events={events}
                locked={locked}
                onEdit={onWorkflowEdit}
                onConstrain={canWrite ? onConstrain : undefined}
                onField={canWrite ? onField : undefined}
                onAddField={canWrite ? onAddField : undefined}
                onRule={canWrite ? onRule : undefined}
                onAddRule={canWrite ? onAddRule : undefined}
                onOpen={onOpen}
                route={
                  index.drafts &&
                  workflow.trigger.type === "http" && (
                    <RouteField
                      projectId={project.id}
                      branch={branch}
                      drafts={index.drafts}
                      workflow={workflow}
                      trigger={workflow.trigger}
                      locked={locked}
                      onEdit={onWorkflowEdit}
                    />
                  )
                }
                start={
                  index.drafts && (
                    <StartField
                      projectId={project.id}
                      branch={branch}
                      drafts={index.drafts}
                      workflow={workflow}
                      locked={locked}
                      onEdit={onWorkflowEdit}
                    />
                  )
                }
                routeAccess={
                  index.drafts && (
                    <RouteAccess
                      project={project}
                      branch={branch}
                      drafts={index.drafts}
                      workflow={workflow}
                      locked={locked}
                      onEdit={onWorkflowEdit}
                    />
                  )
                }
              />
            </Tabs.Panel>
            {/* Mounted behind the other tabs: what is typed, and waits to be written, stays. Not
                a stop of the keyboard when its source and bar are; one when it only says why
                there are none. */}
            <Tabs.Panel
              value="documentation"
              keepMounted
              tabIndex={showsSource(workflow) ? -1 : 0}
              className="flex min-h-0 flex-1 flex-col outline-none focus-visible:inset-ring-2 focus-visible:inset-ring-ring"
            >
              <WorkflowDocumentation
                workflow={workflow}
                targets={targets}
                locked={locked}
                onEdit={onWorkflowEdit}
              />
            </Tabs.Panel>
          </>
        )}
      </Tabs.Root>
    </>
  );
}

/** The bar under the editor: the language and its server, the line endings, the caret, the lines. */
function FileStatusBar({
  projectId,
  branch,
  text,
  table = false,
  language,
  languageServer,
  cursor,
  errors,
  onGoToError,
  readAt,
  onReread,
}: {
  projectId: string;
  branch: string;
  text: string;
  /** A CSV shown as its table: its rows are counted, and there is no caret to say. */
  table?: boolean;
  language: FileLanguage;
  /** The language server, for a file of code only. */
  languageServer: LanguageServer | undefined;
  cursor: Cursor;
  /** The errors TypeScript found in the file: a red line alone was easy to miss (J35). */
  errors: number;
  onGoToError: () => void;
  /** The commit the file was read at: none for a file only its draft has. */
  readAt: string | undefined;
  onReread: () => void;
}) {
  const { t } = useTranslation("editor");
  // Counted once per text, not at each move of the caret.
  const { lines, endings, rows } = useMemo(
    () => ({
      lines: text.split("\n").length,
      endings: lineEndings(text),
      // The lines of the table: the rows under the one that names the columns.
      rows: table ? Math.max(0, parseCsv(text).length - 1) : undefined,
    }),
    [text, table],
  );
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t px-4 py-1 font-mono text-xs text-muted-foreground">
      <span>{LANGUAGE_NAMES[language]}</span>
      {languageServer && (
        <span role="status" className="flex items-center gap-1 font-sans">
          {languageServer.status === "install-failed" ? (
            <InstallFailure
              projectId={projectId}
              branch={branch}
              onRetry={() => languageServer.reconnect(true)}
            />
          ) : languageServer.status === "installing" ? (
            <span className="flex items-center gap-1.5">
              <LoaderCircle aria-hidden className="size-3.5 animate-spin" />
              {STATUS_TEXT.installing}
            </span>
          ) : (
            <span>
              {(language === "python" ? PYTHON_STATUS_TEXT : STATUS_TEXT)[languageServer.status]}
            </span>
          )}
          {RECONNECTS[languageServer.status] && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-1.5 text-xs"
              onClick={() => languageServer.reconnect()}
            >
              {t("bar.reconnect")}
            </Button>
          )}
        </span>
      )}
      {errors > 0 && (
        <Button
          variant="ghost"
          size="sm"
          className="h-6 px-1.5 font-sans text-xs text-destructive hover:text-destructive"
          aria-label={t("bar.goToError", { count: errors })}
          onClick={onGoToError}
        >
          <CircleX aria-hidden /> {t("bar.errors", { count: errors })}
        </Button>
      )}
      <span>UTF-8 · {endings}</span>
      {rows === undefined ? (
        <>
          <span>{t("bar.cursor", { line: cursor.line, column: cursor.column })}</span>
          <span>{t("bar.lines", { count: lines })}</span>
        </>
      ) : (
        <span>{t("bar.lines", { count: rows })}</span>
      )}
      {readAt !== undefined && (
        <Tooltip content={readAt}>
          <span className="ml-auto whitespace-nowrap">
            {t("bar.readAt", { commit: readAt.slice(0, 7) })}
          </span>
        </Tooltip>
      )}
      <Button
        variant="ghost"
        size="sm"
        className="h-6 shrink-0 px-1.5 text-xs whitespace-nowrap"
        onClick={onReread}
      >
        <RefreshCw aria-hidden /> {t("bar.readAgain")}
      </Button>
    </div>
  );
}
