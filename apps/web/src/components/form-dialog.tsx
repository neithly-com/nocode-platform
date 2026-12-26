import { Dialog } from "@base-ui/react/dialog";
import type { LucideIcon } from "lucide-react";
import type { ComponentProps, FormEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { FormError } from "#src/components/form";
import { Button } from "#src/components/ui/button";
import { DialogActions, DialogShell } from "#src/components/ui/dialog";

/**
 * A window that creates something from a form: its icon and title, its fields, what stops it, then
 * « Annuler » and the button that sends. It is not closed while it sends.
 */
export function FormDialog({
  icon: Icon,
  title,
  description,
  sending,
  error,
  disabled = false,
  submitLabel,
  onSubmit,
  onOpenChange,
  onClose,
  children,
  className = "flex w-[min(calc(100vw-2rem),32rem)] max-w-none flex-col gap-4 p-5",
  formClassName = "flex flex-col gap-4",
  actionsClassName,
  ...dialog
}: Pick<
  ComponentProps<typeof DialogShell>,
  "open" | "onOpenChange" | "initialFocus" | "placement"
> & {
  icon: LucideIcon;
  title: string;
  /** Under the title, what it is made of or in. */
  description?: ReactNode;
  sending: boolean;
  /** What is said above the buttons. */
  error?: string | undefined;
  /** The form cannot be sent. */
  disabled?: boolean;
  submitLabel: string;
  onSubmit: () => void;
  /** Closed by its user: what was typed or said is forgotten. */
  onClose?: () => void;
  className?: string;
  formClassName?: string;
  actionsClassName?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation("common");
  return (
    <DialogShell
      {...dialog}
      onOpenChange={(next, details) => {
        if (sending) return;
        if (!next) onClose?.();
        onOpenChange(next, details);
      }}
      className={className}
    >
      <div className="flex items-start gap-3">
        <Icon aria-hidden className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-col gap-1">
          <Dialog.Title className="text-base font-semibold">{title}</Dialog.Title>
          {description !== undefined && (
            <Dialog.Description className="text-sm text-muted-foreground">
              {description}
            </Dialog.Description>
          )}
        </div>
      </div>
      <form
        noValidate
        onSubmit={(formEvent: FormEvent) => {
          formEvent.preventDefault();
          onSubmit();
        }}
        className={formClassName}
      >
        {children}
        <FormError message={error} />
        <DialogActions className={actionsClassName}>
          <Dialog.Close render={<Button variant="ghost" />} disabled={sending}>
            {t("actions.cancel")}
          </Dialog.Close>
          <Button type="submit" disabled={sending || disabled}>
            {sending ? t("creating") : submitLabel}
          </Button>
        </DialogActions>
      </form>
    </DialogShell>
  );
}
