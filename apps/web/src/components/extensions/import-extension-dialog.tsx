import { Dialog } from "@base-ui/react/dialog";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { githubRepositorySchema } from "@repo/schemas";
import { useQuery } from "@tanstack/react-query";
import { CircleAlert, Download, Package, PackagePlus } from "lucide-react";
import { type FormEvent, Fragment, useId, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";

import { getReadExtensionSourcesQueryOptions, installExtension } from "#src/api/generated/api";
import type { ExtensionItem } from "#src/api/generated/api.schemas";
import { useExtensionsChanged } from "#src/components/extensions/extension-parts";
import { extensionRefusal } from "#src/components/extensions/extension-refusal";
import { FormError } from "#src/components/form";
import { Spinner } from "#src/components/ui/busy";
import { Button } from "#src/components/ui/button";
import { Combobox } from "#src/components/ui/combobox";
import { DialogActions, DialogShell } from "#src/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { useOverflowing } from "#src/lib/use-overflowing";
import { cn } from "#src/lib/utils";

/**
 * « Importer une extension »: a public GitHub repository, read at its latest tag (or its default
 * branch), the version chosen among its tags, then the extension chosen among its folders that
 * hold an `extension.json`, each with what it brings or why it cannot be installed. Installed,
 * the dialog closes on its panel (`onInstalled`).
 */
export function ImportExtensionDialog({
  open,
  onOpenChange,
  onInstalled,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onInstalled: (extension: ExtensionItem) => void;
}) {
  const { t } = useTranslation(["extensions", "common"]);
  const id = useId();
  const scroller = useRef<HTMLDivElement>(null);
  const overflowing = useOverflowing(scroller);
  const changed = useExtensionsChanged();
  const [typed, setTyped] = useState("");
  // What « Lire » read: the repository, and the version chosen after (none: the latest).
  const [read, setRead] = useState<{ repository: string; ref?: string }>();
  const [chosen, setChosen] = useState<string>();
  const [invalid, setInvalid] = useState<string>();
  const [refused, setRefused] = useState<string>();
  const [sending, setSending] = useState(false);

  const sources = useQuery({
    ...getReadExtensionSourcesQueryOptions(read ?? { repository: "" }),
    enabled: open && read !== undefined,
    retry: false,
  });
  const data = read === undefined ? undefined : sources.data;
  const installable = data?.extensions.filter((each) => each.problem === null) ?? [];
  const folder = chosen ?? installable[0]?.folder;
  const picked = data?.extensions.find((each) => each.folder === folder && each.problem === null);
  const refs = data === undefined ? [] : [...new Set([...data.tags, data.defaultBranch])];

  const reset = () => {
    setTyped("");
    setRead(undefined);
    setChosen(undefined);
    setInvalid(undefined);
    setRefused(undefined);
  };

  const readRepository = (event: FormEvent) => {
    event.preventDefault();
    setRefused(undefined);
    const parsed = githubRepositorySchema.safeParse(typed);
    if (!parsed.success) {
      setInvalid(parsed.error.issues[0]?.message);
      return;
    }
    setInvalid(undefined);
    setChosen(undefined);
    setRead({ repository: parsed.data });
  };

  const install = async () => {
    if (data === undefined || picked === undefined) return;
    setSending(true);
    setRefused(undefined);
    try {
      const installed = await installExtension({
        repository: data.repository,
        folder: picked.folder,
        ref: data.ref,
      });
      await changed();
      reset();
      onOpenChange(false);
      onInstalled(installed);
    } catch (error) {
      setRefused(extensionRefusal(error));
    } finally {
      setSending(false);
    }
  };

  return (
    <DialogShell
      open={open}
      onOpenChange={(next) => {
        if (sending) return;
        if (!next) reset();
        onOpenChange(next);
      }}
      className="flex max-h-[calc(100dvh-2rem)] w-[min(calc(100vw-2rem),34rem)] max-w-none flex-col gap-4 p-5"
    >
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
          <PackagePlus aria-hidden className="size-5" />
        </span>
        <div className="flex min-w-0 flex-col gap-1">
          <Dialog.Title className="text-base font-semibold">{t("importDialog.title")}</Dialog.Title>
          <Dialog.Description className="text-sm text-muted-foreground">
            <Trans
              t={t}
              i18nKey="importDialog.hint"
              components={{ code: <code className="font-mono" /> }}
            />
          </Dialog.Description>
        </div>
      </div>

      <form noValidate onSubmit={readRepository} className="flex flex-col gap-1.5">
        <Field data-invalid={invalid !== undefined || undefined}>
          <FieldLabel htmlFor={`${id}-repository`}>{t("importDialog.repository")}</FieldLabel>
          <div className="flex gap-2">
            <Input
              id={`${id}-repository`}
              value={typed}
              autoComplete="off"
              spellCheck={false}
              placeholder={t("importDialog.repositoryPlaceholder")}
              className="font-mono"
              aria-invalid={invalid !== undefined}
              aria-describedby={invalid === undefined ? undefined : `${id}-repository-error`}
              onChange={(event) => setTyped(event.target.value)}
            />
            <Button type="submit" variant="outline" disabled={typed.trim() === ""}>
              {t("importDialog.read")}
            </Button>
          </div>
          {invalid !== undefined && (
            <FieldError id={`${id}-repository-error`}>{invalid}</FieldError>
          )}
        </Field>
      </form>

      {read !== undefined && (
        <div
          ref={scroller}
          className={cn(
            "-m-1 flex min-h-0 flex-col gap-3 overflow-y-auto p-1",
            overflowing && "pr-3",
          )}
          data-scroll=""
        >
          {sources.isPending ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t("importDialog.reading")}
            </p>
          ) : data === undefined ? (
            <FormError
              icon={<CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />}
              message={extensionRefusal(sources.error)}
            />
          ) : (
            <>
              <Field>
                <FieldLabel htmlFor={`${id}-ref`}>{t("importDialog.version")}</FieldLabel>
                <Combobox
                  id={`${id}-ref`}
                  value={data.ref}
                  mono
                  options={refs.map((ref) => ({
                    value: ref,
                    label:
                      ref === data.defaultBranch ? t("importDialog.branch", { branch: ref }) : ref,
                  }))}
                  onValueChange={(next) => {
                    setChosen(undefined);
                    setRead({ repository: data.repository, ref: next });
                  }}
                />
              </Field>
              {data.extensions.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("importDialog.noneFound")}</p>
              ) : (
                <RadioGroup
                  aria-labelledby={`${id}-choose`}
                  value={folder ?? null}
                  onValueChange={(value) => setChosen(String(value))}
                  className="flex flex-col gap-2"
                >
                  <span id={`${id}-choose`} className="text-sm font-medium">
                    {t("importDialog.choose")}{" "}
                    <span className="font-normal text-muted-foreground">
                      ({t("importDialog.found", { count: data.extensions.length })})
                    </span>
                  </span>
                  {data.extensions.map((each) => (
                    <Fragment key={each.folder}>
                      <Radio.Root
                        value={each.folder}
                        disabled={each.problem !== null}
                        aria-describedby={`${id}-${each.folder}`}
                        className={cn(
                          "group flex cursor-default items-start gap-3 rounded-lg border bg-background p-3 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 data-checked:border-primary forced-colors:data-checked:border-[Highlight] data-disabled:opacity-70",
                        )}
                      >
                        <Package
                          aria-hidden
                          className={cn(
                            "mt-0.5 size-4 shrink-0",
                            each.problem === null ? "text-primary" : "text-muted-foreground",
                          )}
                        />
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="flex flex-wrap items-baseline gap-x-2 text-sm">
                            <span className="font-medium">
                              {each.name ?? t("importDialog.invalidName")}
                            </span>
                            {each.version !== null && (
                              <span className="font-mono text-xs">{each.version}</span>
                            )}
                            <span className="font-mono text-xs text-muted-foreground">
                              {each.folder || "/"}
                            </span>
                          </span>
                          <span
                            id={`${id}-${each.folder}`}
                            className="text-sm text-muted-foreground"
                          >
                            {each.problem !== null ? (
                              <span className="text-destructive">
                                {t(`importDialog.problems.${each.problem}`)}
                              </span>
                            ) : (
                              <>
                                {each.description}
                                {each.installed !== null && (
                                  <span className="block text-xs">
                                    {t("importDialog.installedVersion", {
                                      version: each.installed,
                                    })}
                                  </span>
                                )}
                              </>
                            )}
                          </span>
                          {each.tools.length > 0 && (
                            <span className="mt-1 flex flex-wrap gap-1">
                              {each.tools.map((tool) => (
                                <span
                                  key={tool.name}
                                  className="rounded border px-1.5 font-mono text-[0.7rem] leading-4 text-muted-foreground"
                                >
                                  {tool.name} {tool.version}
                                </span>
                              ))}
                            </span>
                          )}
                        </span>
                      </Radio.Root>
                      {each.compatible !== null && (
                        <Button
                          type="button"
                          variant="link"
                          size="sm"
                          className="h-auto self-start p-0"
                          onClick={() => {
                            setChosen(each.folder);
                            setRead({ repository: data.repository, ref: each.compatible!.ref });
                          }}
                        >
                          {t("importDialog.compatible", { version: each.compatible.version })}
                        </Button>
                      )}
                    </Fragment>
                  ))}
                </RadioGroup>
              )}
            </>
          )}
        </div>
      )}

      <FormError message={refused} />
      <DialogActions>
        <Dialog.Close render={<Button variant="ghost" />} disabled={sending}>
          {t("common:actions.cancel")}
        </Dialog.Close>
        <Button disabled={sending || picked === undefined} onClick={() => void install()}>
          {sending ? <Spinner /> : <Download aria-hidden />}
          {sending
            ? t("importDialog.installing")
            : picked?.installed != null
              ? t("importDialog.update")
              : t("importDialog.install")}
        </Button>
      </DialogActions>
    </DialogShell>
  );
}
