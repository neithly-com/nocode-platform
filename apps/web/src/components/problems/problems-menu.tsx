import { declarationGaps, type Problem, readFile, turnProblems } from "@repo/element-index";
import { useQueries } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, CircleAlert, TriangleAlert, X } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { getReadDraftQueryOptions, useListJobs } from "#src/api/generated/api";
import type { ElementIndex, Project } from "#src/api/generated/api.schemas";
import { BreakingActions, BreakingText, useBreaking } from "#src/components/breaking-version";
import { DiskRow, useToolDisk } from "#src/components/disk/disk-alert";
import { drafted, useIndexWithDrafts } from "#src/components/index-with-drafts";
import {
  type CodeError,
  type ListedProblem,
  type OpenProblems,
  problemKey,
} from "#src/components/problems/listed";
import { RunsAtRisk, riskOf } from "#src/components/problems/runs-at-risk";
import { badgeClassName } from "#src/components/project-status";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { IconButton } from "#src/components/ui/icon-button";
import { Segmented } from "#src/components/ui/segmented";
import type { CodeTarget } from "#src/components/use-code-commands";
import { i18n } from "#src/i18n/i18n";
import { partsOf, saidText } from "#src/lib/ui/said";
import { cn } from "#src/lib/utils";

type Filter = "all" | "error" | "warning";

/** A problem of a file that is not open, as its row. */
const listed = (problem: Problem): ListedProblem => ({
  key: problemKey(problem),
  severity: problem.severity,
  said: saidText(problem),
  parts: partsOf(problem),
  risk: riskOf(problem),
  line: problem.at?.line,
  ...(problem.protect ? { action: { label: "protect", disabled: false } } : {}),
  ...fixOf(problem),
  ...(problem.code === "breaking-without-version" ? { breaking: problem } : {}),
});

/**
 * The fix the pane of the file offers for these, whose button the list shows before the file is
 * open: a step put in a Transaction, a route declared before the one that takes its requests.
 */
function fixOf(problem: Pick<Problem, "code" | "key" | "values">) {
  if (problem.code === "db-write-not-transactional") {
    return { action: { label: i18n.t("editor:file.wrapStep"), disabled: false } };
  }
  if (problem.key === "problem.routeCaptured") {
    return {
      action: {
        label: i18n.t("editor:file.routeBefore", { route: String(problem.values?.route ?? "") }),
        disabled: false,
      },
    };
  }
  return {};
}

const elementOf = (elements: ElementIndex["elements"] | undefined, path: string) =>
  elements?.find((element) => element.kind === "workflow" && element.path === path);

/**
 * A problem of the list: its place and its text, a way to it, and under the text what mends it, a
 * button each (never at the side, where it takes the width of the text).
 */
function ProblemRow({
  problem,
  projectId,
  environments,
  readOnly,
  text,
  extra,
  onGo,
  onRun,
}: {
  problem: ListedProblem;
  projectId: string;
  environments: Project["environments"];
  readOnly: boolean;
  /** Its text, when it says more than a sentence. */
  text?: ReactNode;
  /** What comes under its text, before its own action. */
  extra?: ReactNode;
  onGo: () => void;
  onRun: () => void;
}) {
  const { t } = useTranslation("editor");
  return (
    <li className="flex flex-col px-3">
      <button
        type="button"
        className="flex min-w-0 items-center gap-3 rounded-md px-2 py-2 text-left text-sm hover:bg-muted"
        onClick={onGo}
      >
        {iconOf(problem.severity)}
        <span className="flex min-w-0 flex-1 flex-col">
          {(problem.where ?? problem.line !== undefined) && (
            <span className="font-mono text-xs text-muted-foreground">
              {problem.where ?? t("problems.line", { line: problem.line })}
            </span>
          )}
          {text ??
            (problem.parts ? (
              <>
                <span className="font-medium">{problem.parts.title}</span>
                <span>{problem.parts.body}</span>
                {problem.risk && (
                  <RunsAtRisk
                    projectId={projectId}
                    environments={environments}
                    risk={problem.risk}
                  />
                )}
              </>
            ) : (
              <span>{problem.said}</span>
            ))}
          {problem.action?.hint && !problem.parts && (
            <span className="text-xs text-muted-foreground">{problem.action.hint}</span>
          )}
        </span>
        <ChevronRight aria-hidden className="size-4 flex-none text-muted-foreground" />
      </button>
      {(problem.action || extra || problem.parts?.hint || problem.parts?.detail) && (
        <div className="flex flex-col items-start gap-1 pr-2 pb-2 pl-9">
          {problem.parts?.hint && (
            <span className="text-xs text-muted-foreground">{problem.parts.hint}</span>
          )}
          {problem.parts && problem.action?.hint && (
            <span className="text-xs text-muted-foreground">{problem.action.hint}</span>
          )}
          {extra}
          {problem.action && (
            <Button size="xs" disabled={problem.action.disabled || readOnly} onClick={onRun}>
              {problem.action.label === "protect" ? t("file.protect") : problem.action.label}
            </Button>
          )}
          {problem.parts?.detail && (
            <span className="text-xs text-muted-foreground">{problem.parts.detail}</span>
          )}
        </div>
      )}
    </li>
  );
}

/** A version broken without a new one: said in plain words, with its button under the text. */
function BreakingRow({
  problem,
  projectId,
  branch,
  environments,
  readOnly,
  workflow,
  onGo,
  onRun,
}: {
  problem: ListedProblem & { breaking: Problem };
  projectId: string;
  branch: string;
  environments: Project["environments"];
  readOnly: boolean;
  workflow: ElementIndex["elements"][number] | undefined;
  onGo: () => void;
  onRun: () => void;
}) {
  const breaking = useBreaking({
    projectId,
    branch,
    environments,
    problem: problem.breaking,
    workflow,
    readOnly,
  });
  return (
    <ProblemRow
      problem={problem}
      projectId={projectId}
      environments={environments}
      readOnly={readOnly}
      text={<BreakingText breaking={breaking} />}
      extra={<BreakingActions breaking={breaking} />}
      onGo={onGo}
      onRun={onRun}
    />
  );
}

const iconOf = (severity: "error" | "warning", className?: string) =>
  severity === "error" ? (
    <CircleAlert aria-hidden className={cn("size-4 flex-none text-destructive", className)} />
  ) : (
    <TriangleAlert aria-hidden className={cn("size-4 flex-none text-status-waiting", className)} />
  );

/**
 * The errors and warnings of the branch: a count in the top bar, and the list of them, each a way
 * to where it is. The open file says its own as typed (`open`); another one with a draft is read
 * from it, the others are as the branch has them.
 */
export function ProblemsMenu({
  projectId,
  branch,
  path,
  open,
  codeErrors,
  onOpen,
  environments,
  readOnly = false,
}: {
  projectId: string;
  branch: string;
  /** The file open in the editor. */
  path: string | undefined;
  open: OpenProblems | undefined;
  /** The errors TypeScript found, by file opened as code or with a draft. */
  codeErrors: ReadonlyMap<string, CodeError[]>;
  onOpen: (path: string, at?: CodeTarget) => void;
  /** Where the runs of a workflow are counted when its code breaks them. */
  environments: Project["environments"];
  /** A protected branch: what is wrong is said, nothing is written. */
  readOnly?: boolean;
}) {
  const { t } = useTranslation("editor");
  const [shown, setShown] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  // The files folded in the list, kept as the dialog closes and opens again.
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const fold = (file: string) =>
    setFolded((current) => {
      const next = new Set(current);
      if (!next.delete(file)) next.add(file);
      return next;
    });
  const index = useIndexWithDrafts(projectId, branch);
  // What the checks of the extensions found on the last checks of the branch (ADR 0092): a failed
  // list of jobs leaves the list as it is, the other problems still show.
  const jobs = useListJobs(projectId, { branch });
  const brought = useMemo(
    () =>
      jobs.data?.jobs.find(
        (job) => job.kind === "checks" && (job.status === "passed" || job.status === "failed"),
      )?.problems,
    [jobs.data],
  );
  const changed = useMemo(
    () => (index.drafts?.drafts ?? []).filter((draft) => /\.tsx?$/.test(draft.path)),
    [index.drafts],
  );
  const read = useQueries({
    queries: changed
      .filter((draft) => draft.kind !== "deleted" && draft.encoding === "utf-8")
      .map((draft) =>
        getReadDraftQueryOptions(
          projectId,
          { branch, path: draft.path },
          { query: { staleTime: Number.POSITIVE_INFINITY, retry: false } },
        ),
      ),
    combine: drafted,
  });

  const files = useMemo(() => {
    const byFile = new Map<string, ListedProblem[]>();
    const add = (file: string, problem: ListedProblem) => {
      const list = byFile.get(file) ?? [];
      if (!list.some((one) => one.said === problem.said && one.line === problem.line)) {
        byFile.set(file, [...list, problem]);
      }
    };
    const drafts = new Set(changed.map((draft) => draft.path));
    for (const problem of index.data?.problems ?? []) {
      if (!drafts.has(problem.path)) add(problem.path, listed(problem as Problem));
    }
    const elements = index.data?.elements ?? [];
    for (const draft of read) {
      if (!draft || draft.encoding !== "utf-8" || draft.content === null) continue;
      const file = readFile(draft.path, draft.content);
      for (const problem of file.problems) add(draft.path, listed(problem));
      for (const element of file.elements) {
        if (element.kind !== "workflow") continue;
        // Mended from the list once the file is open, as its pane offers it.
        for (const { problem, missing } of declarationGaps(element)) {
          add(draft.path, {
            ...listed(problem),
            ...(missing && element.form !== "define"
              ? {
                  action: {
                    label: t("file.addTo", { field: missing.field }),
                    disabled: false,
                  },
                }
              : {}),
          });
        }
        for (const problem of turnProblems(element, elements)) add(draft.path, listed(problem));
      }
    }
    if (path && open?.path === path) {
      byFile.delete(path);
      if (open.list.length > 0) byFile.set(path, open.list);
    }
    for (const [file, found] of codeErrors) {
      for (const { line, message } of found) {
        add(file, {
          key: `code:${line}:${message}`,
          severity: "error",
          said: message,
          line,
        });
      }
    }
    for (const found of brought ?? []) {
      add(found.file, {
        key: `extension:${found.path ?? ""}:${found.message}`,
        severity: "error",
        said: found.message,
        ...(found.path ? { where: found.path } : {}),
      });
    }
    return [...byFile].toSorted(
      ([a], [b]) => Number(b === path) - Number(a === path) || a.localeCompare(b),
    );
  }, [index.data, changed, read, path, open, codeErrors, brought, t]);

  // Asked of a file not open yet: done once its pane says that problem, at that line. A click
  // left unanswered for ten seconds is forgotten: nothing is written long after it.
  const pending = useRef<{ problem: ListedProblem; path: string; run: boolean }>(undefined);
  useEffect(() => {
    const asked = pending.current;
    if (!asked || !open) return;
    if (open.path !== asked.path || !open.ready) return;
    const { said, line } = asked.problem;
    const found = open.list.find((one) => one.said === said && one.line === line);
    if (!found) return;
    pending.current = undefined;
    if (!asked.run) open.go(found.key);
    else if (found.action && !found.action.disabled) open.run(found.key);
  }, [open]);

  const all = files.flatMap(([, list]) => list);
  const errors = all.filter((one) => one.severity === "error").length;
  // The almost full disk is a warning of the server, listed before those of the files.
  const disk = useToolDisk()?.level === "low" ? 1 : 0;
  const warnings = all.length - errors + disk;
  const act = (file: string, problem: ListedProblem, run: boolean) => {
    setShown(false);
    pending.current = undefined;
    // An error of the code is at its line, in the code.
    if (problem.key.startsWith("code:")) {
      onOpen(file, { line: problem.line!, character: 0 });
      return;
    }
    if (open && file === open.path && file === path) {
      // After the dialog gave the focus back.
      requestAnimationFrame(() => (run ? open.run : open.go)(problem.key));
      return;
    }
    const asked = { problem, path: file, run };
    pending.current = asked;
    setTimeout(() => {
      if (pending.current === asked) pending.current = undefined;
    }, 10_000);
    onOpen(file);
  };
  if (all.length + disk === 0) return null;

  return (
    <>
      <button
        type="button"
        // Its counts stay on a narrow bar, as the label of the activity does.
        data-activity=""
        data-problems=""
        aria-haspopup="dialog"
        aria-label={t("problems.open", {
          errors: t("problems.errors", { count: errors }),
          warnings: t("problems.warnings", { count: warnings }),
        })}
        // The size, the gaps and the icons of the badges beside it, so the bar reads as one row.
        className={cn(
          badgeClassName("neutral", true),
          // 8 px at the left against 10 px at the right: the thin round icon looks further from the edge
          // than the solid digit, though both gaps measure 10.8 px.
          "gap-2.5 pl-2 text-foreground tabular-nums outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
        )}
        onClick={() => setShown(true)}
      >
        {errors > 0 && (
          <span className="flex items-center gap-1">
            {iconOf("error")}
            {errors}
          </span>
        )}
        {warnings > 0 && (
          <span className="flex items-center gap-1">
            {iconOf("warning")}
            {warnings}
          </span>
        )}
      </button>
      <DialogShell
        open={shown}
        onOpenChange={setShown}
        label={t("problems.title")}
        placement="top"
        className="max-w-2xl"
      >
        <div className="sticky top-0 flex flex-col gap-2 border-b bg-popover p-5 pb-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-base font-semibold">{t("problems.title")}</h2>
            <IconButton label={t("problems.close")} onClick={() => setShown(false)}>
              <X aria-hidden />
            </IconButton>
          </div>
          <p className="text-sm text-muted-foreground">{t("problems.scope", { branch })}</p>
          <p className="text-xs text-muted-foreground">{t("problems.typescript")}</p>
          <Segmented
            label={t("problems.filter")}
            size="sm"
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: t("problems.all", { count: all.length + disk }) },
              { value: "error", label: t("problems.errors", { count: errors }) },
              { value: "warning", label: t("problems.warnings", { count: warnings }) },
            ]}
          />
        </div>
        {filter !== "error" && <DiskRow onFollow={() => setShown(false)} />}
        {files.map(([file, list]) => {
          const rows = list.filter((one) => filter === "all" || one.severity === filter);
          if (rows.length === 0) return null;
          return (
            <section key={file} aria-label={file} className="border-b py-2 last:border-b-0">
              <h3 className="px-3 font-mono text-xs text-muted-foreground">
                <button
                  type="button"
                  aria-expanded={!folded.has(file)}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left hover:bg-muted"
                  onClick={() => fold(file)}
                >
                  {folded.has(file) ? (
                    <ChevronRight aria-hidden className="size-3.5 flex-none" />
                  ) : (
                    <ChevronDown aria-hidden className="size-3.5 flex-none" />
                  )}
                  <span className="min-w-0 flex-1 break-all">
                    {file === path ? t("problems.opened", { file }) : file}
                  </span>
                  <span>{rows.length}</span>
                </button>
              </h3>
              <ul hidden={folded.has(file)}>
                {rows.map((problem) =>
                  problem.breaking ? (
                    <BreakingRow
                      key={problem.key}
                      problem={{ ...problem, breaking: problem.breaking }}
                      projectId={projectId}
                      branch={branch}
                      environments={environments}
                      readOnly={readOnly || (open?.locked ?? false)}
                      workflow={elementOf(index.data?.elements, problem.breaking.path)}
                      onGo={() => act(file, problem, false)}
                      onRun={() => act(file, problem, true)}
                    />
                  ) : (
                    <ProblemRow
                      key={problem.key}
                      problem={problem}
                      projectId={projectId}
                      environments={environments}
                      readOnly={open?.locked ?? false}
                      onGo={() => act(file, problem, false)}
                      onRun={() => act(file, problem, true)}
                    />
                  ),
                )}
              </ul>
            </section>
          );
        })}
      </DialogShell>
    </>
  );
}
