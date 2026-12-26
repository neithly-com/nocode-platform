import { Package } from "lucide-react";

import { useReadPackageLogo } from "#src/api/generated/api";
import { cn } from "#src/lib/utils";

/**
 * The logo of a package (24 Dec, #1642): the avatar of the GitHub owner of its repository, which the
 * server reads and gives as a small `data:` image, so the browser calls no other site. While it is
 * read, when there is none (no GitHub repository) or when it failed, the box stays: a logo is a
 * comfort and never blocks a row or reports an error.
 */
export function PackageLogo({
  projectId,
  name,
  className,
}: {
  projectId: string;
  /** None for a package that is not from the registry: no request, the registry would answer for another. */
  name: string | undefined;
  /** The size and the place of the logo and of the box alike. */
  className?: string;
}) {
  const found = useReadPackageLogo(
    projectId,
    { name: name ?? "" },
    // The server keeps a logo a day: the console need not ask again in a session.
    { query: { staleTime: 24 * 3_600_000, retry: false, enabled: name !== undefined } },
  );
  const logo = found.data?.logo;
  if (logo) {
    return <img alt="" src={logo} className={cn("shrink-0 rounded-sm", className)} />;
  }
  return <Package aria-hidden className={cn("shrink-0 text-muted-foreground", className)} />;
}
