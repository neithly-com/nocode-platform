import { ExternalLink } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { ExtensionItem } from "#src/api/generated/api.schemas";
import { Consequence } from "#src/components/confirmation";

const GITHUB = /^[\w.-]+\/[\w.-]+$/;

/**
 * Said before anything is added: the code of an extension that is not official runs in the
 * application, with its data and its secrets, so the person adds it only if they trust its author.
 * Nothing here blocks "Continue"; official extensions show nothing.
 */
export function CommunityNotice({ extension }: { extension: ExtensionItem }) {
  const { t } = useTranslation("extensions");
  if (extension.tier === "official") return null;
  const { repository, folder, ref } = extension.source;
  const author = repository.split("/")[0] ?? repository;
  const href = GITHUB.test(repository)
    ? `https://github.com/${repository}/tree/${ref}${folder === "" || folder === "." ? "" : `/${folder}`}`
    : undefined;
  return (
    <Consequence tone="warning" title={t("community.title", { author })}>
      <div className="flex flex-col gap-1">
        <p>{t("community.body", { author })}</p>
        {href !== undefined && (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            className="inline-flex w-fit items-center gap-1.5 text-primary hover:underline"
          >
            <ExternalLink aria-hidden className="size-4" />
            {t("community.read")}
          </a>
        )}
      </div>
    </Consequence>
  );
}
