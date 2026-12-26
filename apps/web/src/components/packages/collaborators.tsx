import { useTranslation } from "react-i18next";

import { useReadPackageAvatar } from "#src/api/generated/api";

/** More than this many collaborators: the first ones, then « and n others ». */
const SHOWN = 10;

/**
 * The collaborators of a package with their pictures (mockup of 26 Dec). The picture is the one
 * Gravatar holds for their address, read by the server and given as a small `data:` image: the
 * address does not reach the console and the browser calls no third-party site. Without a picture
 * (none, still loading, failed) it is their initials: a picture is a comfort, never an error.
 */
export function Collaborators({
  projectId,
  name,
  maintainers,
}: {
  projectId: string;
  name: string;
  maintainers: readonly { name: string }[];
}) {
  const { t } = useTranslation("packages");
  if (maintainers.length === 0) return null;
  const rest = maintainers.length - SHOWN;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {t("page.collaborators.title", { count: maintainers.length })}
      </h3>
      <ul className="flex flex-col gap-2 text-sm">
        {maintainers.slice(0, SHOWN).map((maintainer) => (
          <li key={maintainer.name} className="flex min-w-0 items-center gap-2">
            <Avatar projectId={projectId} name={name} maintainer={maintainer.name} />
            <span className="min-w-0 truncate">{maintainer.name}</span>
          </li>
        ))}
      </ul>
      {rest > 0 && (
        <p className="text-xs text-muted-foreground">
          {t("page.collaborators.more", { count: rest })}
        </p>
      )}
    </section>
  );
}

function Avatar({
  projectId,
  name,
  maintainer,
}: {
  projectId: string;
  name: string;
  maintainer: string;
}) {
  const found = useReadPackageAvatar(
    projectId,
    { name, maintainer },
    // The server keeps a picture a day: the console need not ask again in a session.
    { query: { staleTime: 24 * 3_600_000, retry: false } },
  );
  const avatar = found.data?.avatar;
  return avatar ? (
    <img alt="" src={avatar} className="size-7 shrink-0 rounded-md" />
  ) : (
    <span
      aria-hidden
      className="grid size-7 shrink-0 place-items-center rounded-md bg-muted text-xs font-medium"
    >
      {maintainer.slice(0, 2).toUpperCase()}
    </span>
  );
}
