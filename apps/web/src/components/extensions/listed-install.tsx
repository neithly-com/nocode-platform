import { useQueryClient } from "@tanstack/react-query";
import { ArrowUpCircle, Check, Download } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { getListMarketplaceQueryKey, installExtension } from "#src/api/generated/api";
import type { ExtensionItem } from "#src/api/generated/api.schemas";
import { useExtensionsChanged } from "#src/components/extensions/extension-parts";
import { extensionRefusal } from "#src/components/extensions/extension-refusal";
import type { MarketplaceItem } from "#src/components/extensions/listing";
import { FormError } from "#src/components/form";
import { Spinner } from "#src/components/ui/busy";
import { Button } from "#src/components/ui/button";
import { installKey, trackInstall, useInstalling } from "#src/lib/extensions/installing";

/**
 * Installs the version this tool accepts, or updates to it: from the tag of its release, as an
 * import from the repository would, without typing it.
 */
export function Install({
  item,
  onInstalled,
}: {
  item: MarketplaceItem;
  onInstalled: (extension: ExtensionItem) => void;
}) {
  const { t } = useTranslation("extensions");
  const changed = useExtensionsChanged();
  const queryClient = useQueryClient();
  const [started, setSending] = useState(false);
  // Read from the store too: the page may have been left and opened again while it goes on.
  const elsewhere = useInstalling(installKey(item.repository, item.path));
  const sending = started || elsewhere;
  const [refused, setRefused] = useState<string>();
  const errorId = useId();
  const offered = item.versions.find((version) => version.version === item.offered);
  const installed = item.installed !== null;
  const current = installed && item.installed === item.offered;

  const install = async () => {
    if (!offered) return;
    setSending(true);
    setRefused(undefined);
    try {
      const extension = await trackInstall(installKey(item.repository, item.path), () =>
        installExtension({
          repository: item.repository,
          folder: item.path,
          ref: offered.tag,
        }),
      );
      await Promise.all([
        changed(),
        queryClient.invalidateQueries({ queryKey: getListMarketplaceQueryKey() }),
      ]);
      onInstalled(extension);
    } catch (error) {
      setRefused(extensionRefusal(error));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex flex-col items-start gap-2">
      {offered === undefined ? (
        <p className="text-sm text-muted-foreground">{t("market.page.noneOffered")}</p>
      ) : current ? (
        <p className="inline-flex min-h-8 items-center gap-1.5 text-sm text-muted-foreground pointer-coarse:min-h-11">
          <Check aria-hidden className="text-status-success size-4" />
          {t("market.page.upToDate", { version: item.installed })}
        </p>
      ) : (
        <Button
          onClick={install}
          disabled={sending}
          aria-describedby={refused === undefined ? undefined : errorId}
        >
          {sending ? (
            <Spinner />
          ) : installed ? (
            <ArrowUpCircle aria-hidden />
          ) : (
            <Download aria-hidden />
          )}
          {sending
            ? t("market.page.installing", { version: offered.version })
            : refused !== undefined
              ? t("market.page.retry")
              : installed
                ? t("market.page.update", { version: offered.version })
                : t("market.page.install", { version: offered.version })}
        </Button>
      )}
      {item.offered !== null && item.offered !== item.latest && (
        <p className="text-xs text-muted-foreground">
          {t("market.page.newerNeedsTool", { latest: item.latest, offered: item.offered })}
        </p>
      )}
      <p role="status" className="sr-only">
        {sending && offered !== undefined
          ? t("market.page.installing", { version: offered.version })
          : ""}
      </p>
      <div id={errorId}>
        <FormError message={refused} />
      </div>
    </div>
  );
}

/** « Installing » beside the name of an extension that is being installed, wherever it is shown. */
export function InstallingTag({ item }: { item: MarketplaceItem }) {
  const { t } = useTranslation("extensions");
  const installing = useInstalling(installKey(item.repository, item.path));
  if (!installing) return null;
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-status-waiting/10 px-2 text-xs leading-5 font-medium text-status-waiting">
      <Spinner className="size-3" />
      {t("market.installingTag")}
    </span>
  );
}
