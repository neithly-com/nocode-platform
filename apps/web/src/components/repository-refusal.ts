import { errorMessage } from "#src/components/form";
import { i18n } from "#src/i18n/i18n";
import { answeredProblem, answeredSaid } from "#src/lib/api-error";

/** Why the server refused an action on the repository, in the words of the page. */
export function repositoryRefusal(error: unknown) {
  const said = answeredSaid(error);
  switch (answeredProblem(error)) {
    case "executor_unavailable":
      return i18n.t("repository:refusal.executorUnavailable");
    case "registry_unavailable":
      return i18n.t("repository:refusal.registryUnavailable");
    case "remote_auth":
      return i18n.t("repository:refusal.remoteAuth");
    case "remote_unreachable":
      return i18n.t("repository:refusal.remoteUnavailable");
    case "remote_failed":
      return i18n.t("repository:refusal.remoteRejected");
    case "remote_moved":
      return i18n.t("repository:refusal.remoteMoved");
    case "remote_not_empty":
      return i18n.t("repository:refusal.notEmpty");
    case "has_remote":
      return i18n.t("repository:refusal.remoteLinked");
    case "no_remote":
      return i18n.t("repository:refusal.noRemote");
    case "workspace_exists":
      return i18n.t("repository:refusal.repositoryExists");
    case "branch_exists":
      return i18n.t("repository:refusal.branchExists");
    case "branch_moved":
      return i18n.t("repository:refusal.branchMoved");
    case "not_found":
      return i18n.t("repository:refusal.notFound");
    case "branch_protected":
      return i18n.t("repository:refusal.protected");
    case "file_exists":
      return i18n.t("repository:refusal.fileExists");
    case "draft_changed":
      return i18n.t("repository:refusal.draftMoved");
    case "dev_unavailable":
      return i18n.t("repository:refusal.devUnavailable");
    case "default_branch":
      return i18n.t("repository:refusal.defaultBranch");
    case "branch_of_environment":
      return i18n.t("repository:refusal.environmentBranch");
    case "branch_not_merged":
      return i18n.t("repository:refusal.notMerged");
    case "migrations_unreadable":
      return i18n.t("repository:refusal.migrationsUnreadable");
    case "migration_writing":
      return i18n.t("repository:refusal.migrationWriting");
    case "conflict_marks_left":
      return i18n.t("repository:refusal.conflictMarksLeft");
    case "migration_unwritten":
      return i18n.t("repository:refusal.migrationUnwritten");
    case "migrations_changed":
      return i18n.t("repository:refusal.migrationsChanged");
    case "migrations_elsewhere":
      return i18n.t("repository:refusal.migrationsElsewhere");
    case "remote_workflows":
      return i18n.t("repository:refusal.remoteWorkflows");
    case "remote_refused":
      return said
        ? i18n.t("repository:refusal.remoteRefusedSaying", { said })
        : i18n.t("repository:refusal.remoteRefused");
    case "too_large":
      return i18n.t("repository:refusal.tooLarge");
    case "unformatted":
      return i18n.t("repository:refusal.unformatted", { said });
    case "too_nested":
      return i18n.t("repository:refusal.tooNested");
    case "formatter_unavailable":
      return i18n.t("repository:refusal.formatterUnavailable");
    case "commit_convention":
      return said
        ? i18n.t("forms:commit.followsPattern", { pattern: said })
        : i18n.t("forms:commit.conventional");
    default:
      return errorMessage(error as Error);
  }
}
