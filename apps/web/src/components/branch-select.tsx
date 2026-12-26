import { Popover } from "@base-ui/react/popover";
import { ChevronDown, CircleOff, GitBranch } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { Project } from "#src/api/generated/api.schemas";
import { BranchList } from "#src/components/branch-list";
import { PopoverPopup, PopoverRoot } from "#src/components/ui/menu";
import { cn } from "#src/lib/utils";

/**
 * A field that chooses a branch, with the list of the branch menu of the editor (#942): a search
 * bar, the branches in folders, those of the environments with their names and protection. Every
 * place that asks for a branch uses it, not a plain list. `disabled` names the branches that
 * cannot be chosen here (a protected one, where no draft goes).
 */
export function BranchSelect({
  id,
  value,
  names,
  project,
  defaultBranch,
  disabled,
  isDisabled,
  invalid,
  noneLabel,
  valueLabel,
  badge,
  onValueChange,
  className,
  "aria-describedby": describedBy,
}: {
  id?: string;
  /** The branch held; empty when none is. */
  value: string;
  names: readonly string[];
  project?: Project | undefined;
  defaultBranch?: string | undefined;
  /** The field itself cannot be used. */
  disabled?: boolean;
  /** Branches that stay in the list but cannot be chosen. */
  isDisabled?: (name: string) => boolean;
  invalid?: boolean;
  /** A line that holds no branch at all (« No branch »), when the field may stay empty. */
  noneLabel?: string;
  /** What the field says of the branch held, when it is not its name (« not in the repository »). */
  valueLabel?: string;
  /** Said beside the branch held (« protected »). */
  badge?: ReactNode;
  onValueChange: (branch: string) => void;
  className?: string;
  "aria-describedby"?: string | undefined;
}) {
  const { t } = useTranslation(["editor", "common"]);
  const [open, setOpen] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  return (
    <PopoverRoot open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        id={id}
        disabled={disabled}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        className={cn(
          "inline-flex h-8 w-full min-w-0 items-center gap-2 rounded-lg border border-input bg-transparent px-2.5 text-left text-base transition-[color,background-color,border-color,box-shadow] duration-base outline-none hover:border-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive md:text-sm dark:bg-input/14 pointer-coarse:h-11",
          className,
        )}
      >
        <GitBranch aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span
          className={cn(
            "min-w-0 flex-1 truncate font-mono",
            value === "" && "text-muted-foreground",
          )}
        >
          {value === "" ? (noneLabel ?? t("branch.choose")) : (valueLabel ?? value)}
        </span>
        {badge}
        <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      </Popover.Trigger>
      <PopoverPopup
        label={t("branch.list")}
        initialFocus={search}
        // As wide as its field, and no narrower than the menu of the editor.
        className="flex w-[max(var(--anchor-width),min(22rem,calc(100vw-1rem)))] flex-col p-0"
      >
        <BranchList
          names={names}
          project={project}
          defaultBranch={defaultBranch}
          selected={value === "" ? undefined : value}
          {...(isDisabled === undefined ? {} : { disabled: isDisabled })}
          actions={
            noneLabel === undefined
              ? []
              : [
                  {
                    id: "none",
                    icon: <CircleOff />,
                    label: noneLabel,
                    onChoose: () => {
                      setOpen(false);
                      if (value !== "") onValueChange("");
                    },
                  },
                ]
          }
          searchRef={search}
          onPick={(name) => {
            setOpen(false);
            if (name !== value) onValueChange(name);
          }}
        />
      </PopoverPopup>
    </PopoverRoot>
  );
}
