import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox";
import { Check, ChevronDown } from "lucide-react";
import { type ReactNode, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Matched } from "#src/components/ui/completion";
import { type FieldVariant, Input } from "#src/components/ui/input";
import { menuItem, SURFACE } from "#src/components/ui/menu";
import { fold } from "#src/lib/fold";
import { cn } from "#src/lib/utils";

/** What a list with a search offers: a value, said by its label, with what helps to choose it. */
export interface ComboboxOption {
  value: string;
  /** What it reads as; the value itself when the code and the words are the same. */
  label?: string;
  /** What the field says once this one is chosen, when the label alone is not enough to tell it. */
  fieldLabel?: string;
  /** A second line, under the label: what the choice is or does. */
  description?: string;
  icon?: ReactNode;
  /** A word at the end of the row (the environments that follow a branch). */
  hint?: string;
  disabled?: boolean;
  /** Its title, when the list has several parts. */
  group?: string;
}

const labelOf = (option: ComboboxOption) => option.label ?? option.value;

/**
 * A choice in a list that grows with the project (events, tables, workflows, branches…): the
 * field is a search bar. Opened, it lists every choice; typing keeps those that hold the words,
 * in their label, their value or their description. Leaving it with nothing picked puts the
 * choice back. A short list of fixed choices (a role, a unit) stays a `Select`.
 *
 * `options` may hold the choice of none (`value: ""`, « All applications »): it is a row like
 * the others.
 */
export function Combobox({
  options,
  value,
  onValueChange,
  onSearch,
  placeholder,
  searchLabel,
  variant = "default",
  mono = false,
  compact = false,
  disabled,
  readOnly,
  required,
  wrapperClassName,
  popupClassName,
  className,
  id: given,
  ...aria
}: {
  options: readonly ComboboxOption[];
  value: string;
  onValueChange: (value: string) => void;
  /**
   * Told what is typed (the empty text when the search ends), by a list that is not whole: the
   * rows of a table are asked again with it, as well as kept here by their label.
   */
  onSearch?: (query: string) => void;
  /** Shown while the field has no choice. */
  placeholder?: string;
  /** Said by a screen reader when the field has no label of its own. */
  searchLabel?: string;
  variant?: FieldVariant;
  /** The values are names of the code: written in the font of code. */
  mono?: boolean;
  /** Set in a line of text: 24 px with a mouse, 44 px under a finger (as `Select`). */
  compact?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  wrapperClassName?: string;
  popupClassName?: string;
  className?: string;
  id?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}) {
  const { t } = useTranslation("common");
  const own = useId();
  const id = given ?? own;
  const chosen = options.find((option) => option.value === value) ?? null;
  // What is typed, once something is; else the field says the choice, and the list shows all.
  const [typed, setTyped] = useState<string>();
  const [open, setOpen] = useState(false);
  const query = typed?.trim() ?? "";
  const shown = useMemo(() => {
    if (query === "") return options;
    const words = fold(query);
    return options.filter((option) =>
      fold([labelOf(option), option.value, option.description ?? ""].join(" ")).includes(words),
    );
  }, [options, query]);
  const groups = useMemo(() => {
    const titles = [...new Set(shown.map((option) => option.group ?? ""))];
    return titles.map((title) => ({
      title,
      items: shown.filter((option) => (option.group ?? "") === title),
    }));
  }, [shown]);

  return (
    <ComboboxPrimitive.Root<ComboboxOption>
      items={options}
      filteredItems={shown}
      value={chosen}
      inputValue={typed ?? (chosen ? (chosen.fieldLabel ?? labelOf(chosen)) : "")}
      open={open && !disabled && !readOnly}
      openOnInputClick
      autoHighlight
      disabled={disabled}
      readOnly={readOnly}
      itemToStringLabel={labelOf}
      itemToStringValue={(option) => option.value}
      isItemEqualToValue={(a, b) => a.value === b.value}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setTyped(undefined);
          onSearch?.("");
        }
      }}
      onInputValueChange={(next, details) => {
        if (details.reason === "input-change") {
          setTyped(next);
          onSearch?.(next);
        }
      }}
      onValueChange={(next) => {
        setTyped(undefined);
        if (next && next.value !== value) onValueChange(next.value);
      }}
    >
      <span className={cn("relative inline-flex min-w-0", wrapperClassName)}>
        <ComboboxPrimitive.Input
          id={id}
          render={<Input variant={variant} />}
          placeholder={placeholder}
          required={required}
          aria-label={aria["aria-label"] ?? searchLabel}
          aria-describedby={aria["aria-describedby"]}
          aria-invalid={aria["aria-invalid"]}
          autoComplete="off"
          spellCheck={false}
          // The choice is selected, so that the first letter typed replaces it and searches.
          onFocus={(event) => event.currentTarget.select()}
          // Left with nothing picked: what was typed is dropped and the choice comes back.
          onBlur={() => setTyped(undefined)}
          onClick={(event) => {
            if (typed === undefined) event.currentTarget.select();
          }}
          className={cn(
            // The chevron says it is a list, as in a Select.
            "truncate pr-8",
            variant === "inline" && "pr-6",
            mono && "font-mono",
            compact &&
              "h-6 rounded-md pr-6 pl-2 text-xs md:text-xs pointer-coarse:h-11 pointer-coarse:text-base",
            className,
          )}
        />
        <ChevronDown
          aria-hidden
          className={cn(
            "pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted-foreground",
            (variant === "inline" || compact) && "right-1.5 size-3.5",
          )}
        />
      </span>
      <ComboboxPrimitive.Portal>
        <ComboboxPrimitive.Positioner className="z-50 outline-hidden" sideOffset={4} align="start">
          <ComboboxPrimitive.Popup
            className={cn(
              SURFACE,
              "w-[max(var(--anchor-width),14rem)] max-w-(--available-width) p-1",
              popupClassName,
            )}
          >
            <ComboboxPrimitive.Empty className="px-2 py-2 text-xs text-muted-foreground empty:hidden">
              {t("combobox.noMatch", { query })}
            </ComboboxPrimitive.Empty>
            <ComboboxPrimitive.List className="max-h-[min(18rem,var(--available-height))] overflow-y-auto overscroll-contain">
              {groups.map((group) => (
                <div key={group.title} role="group" aria-label={group.title || undefined}>
                  {group.title !== "" && (
                    <div
                      aria-hidden
                      className="px-2 pt-2 pb-0.5 text-[10.5px] font-semibold tracking-[0.06em] text-muted-foreground uppercase"
                    >
                      {group.title}
                    </div>
                  )}
                  {group.items.map((option) => (
                    <ComboboxPrimitive.Item
                      key={option.value}
                      value={option}
                      disabled={option.disabled}
                      className={cn(
                        menuItem,
                        "min-h-8 text-[13px] data-disabled:opacity-50",
                        option.description && "items-start py-1.5",
                      )}
                    >
                      {option.icon && (
                        <span
                          aria-hidden
                          className={cn(
                            "flex shrink-0 items-center text-muted-foreground [&>svg]:size-4",
                            option.description && "mt-0.5",
                          )}
                        >
                          {option.icon}
                        </span>
                      )}
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className={cn("truncate", mono && "font-mono")}>
                          <Matched label={labelOf(option)} typed={query} />
                        </span>
                        {option.description && (
                          <span className="text-xs text-muted-foreground">
                            {option.description}
                          </span>
                        )}
                      </span>
                      {option.hint && (
                        <span className="shrink-0 text-[11px] text-muted-foreground">
                          {option.hint}
                        </span>
                      )}
                      <ComboboxPrimitive.ItemIndicator className="flex shrink-0">
                        <Check aria-hidden className="size-3.5 text-primary" />
                      </ComboboxPrimitive.ItemIndicator>
                    </ComboboxPrimitive.Item>
                  ))}
                </div>
              ))}
            </ComboboxPrimitive.List>
          </ComboboxPrimitive.Popup>
        </ComboboxPrimitive.Positioner>
      </ComboboxPrimitive.Portal>
    </ComboboxPrimitive.Root>
  );
}
