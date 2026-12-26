// The names of the pages of the guide, apart from their texts (`guide.ts`): the route checks the
// page asked for before it loads them.

/**
 * The parts of the guide, each with its groups in the order they are read: the documentation, the
 * guides that each do one thing, and the reference of what the tool adds to the code. The names of
 * the parts and of the groups are in shell.json; a group with no name is drawn as its pages alone.
 */
export const GUIDE_PARTS = [
  {
    name: "docs",
    groups: [
      { name: "start", pages: ["installation", "accounts", "updates", "first-project"] },
      {
        name: "build",
        pages: [
          "projects",
          "branches",
          "extensions",
          "editor",
          "visual-editor",
          "functions",
          "routes",
          "tables",
          "code-view",
          "commit",
          "workflows",
          "access",
        ],
      },
      { name: "run", pages: ["environments", "events-and-flow", "checks", "runs"] },
      {
        name: "more",
        pages: ["your-code", "code-reference", "ai-assistants", "personal-data", "versions"],
      },
    ],
  },
  {
    name: "guides",
    groups: [
      {
        name: "guideStart",
        pages: [
          "guides/first-project",
          "guides/link-github",
          "guides/use-your-own-editor",
          "guides/leave-the-tool",
        ],
      },
      {
        name: "guideWorkflows",
        pages: [
          "guides/create-and-call-a-function",
          "guides/retry-a-step",
          "guides/wait-for-an-event",
          "guides/start-on-a-schedule",
          "guides/undo-after-a-failure",
          "guides/write-any-code",
        ],
      },
      {
        name: "guideData",
        pages: [
          "guides/protect-with-the-key",
          "guides/sign-users-in",
          "guides/change-a-controller",
          "guides/import-data",
        ],
      },
      {
        name: "guideProduction",
        pages: [
          "guides/connect-staging-and-production",
          "guides/call-another-application",
          "guides/understand-a-failed-run",
        ],
      },
      {
        name: "guideExtend",
        pages: [
          "guides/add-a-package",
          "guides/share-code-in-a-package",
          "guides/add-an-extension",
          "guides/create-an-extension",
          "guides/connect-an-ai-assistant",
        ],
      },
    ],
  },
  {
    name: "reference",
    groups: [
      {
        name: undefined,
        pages: [
          "reference/routes",
          "reference/workflows",
          "reference/tables",
          "reference/variables",
          "reference/commands",
          "reference/files",
          "reference/extensions",
        ],
      },
    ],
  },
] as const;

type Part = (typeof GUIDE_PARTS)[number];
export type GuidePartName = Part["name"];
export type GuideGroupName = NonNullable<Part["groups"][number]["name"]>;
type ListedPage = Part["groups"][number]["pages"][number];

/** The pages of the guide, in the order of its contents; `README` is its first page. */
export const GUIDE_PAGES: ListedPage[] = GUIDE_PARTS.flatMap((part) =>
  part.groups.flatMap((group): ListedPage[] => [...group.pages]),
);

export type GuidePage = ListedPage | "README";

export const isGuidePage = (page: string): page is GuidePage =>
  page === "README" || (GUIDE_PAGES as string[]).includes(page);

/** The part and the group a page is listed in; the first page is at the head of the documentation. */
export function placeOf(page: GuidePage): { part: GuidePartName; group?: GuideGroupName } {
  for (const part of GUIDE_PARTS) {
    for (const group of part.groups) {
      if ((group.pages as readonly string[]).includes(page)) {
        return { part: part.name, ...(group.name ? { group: group.name } : {}) };
      }
    }
  }
  return { part: "docs" };
}
