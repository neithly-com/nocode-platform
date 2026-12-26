// The parts of the pages that have tabs, as their addresses name them. Apart from the pages: a
// route reads these lists to check its address, before it loads the page.

/** The parts of the page of a workflow. */
export const WORKFLOW_TABS = ["overview", "runs", "documentation", "versions", "options"] as const;
export type WorkflowTab = (typeof WORKFLOW_TABS)[number];

/** The parts of the page of an API. */
export const APPLICATION_TABS = [
  "overview",
  "workflows",
  "routes",
  "monitoring",
  "settings",
] as const;
export type ApplicationTab = (typeof APPLICATION_TABS)[number];

/** The parts of the page of an extension: its documentation first. */
export const EXTENSION_PAGE_TABS = [
  "docs",
  "brings",
  "settings",
  "dependencies",
  "versions",
  "uses",
  "source",
] as const;
export type ExtensionPageTab = (typeof EXTENSION_PAGE_TABS)[number];

/** The tabs of the administration page (`/people`, whose address stays): who, then what they did. */
export const ADMIN_TABS = ["people", "activity"] as const;
export type AdminTab = (typeof ADMIN_TABS)[number];

/** The tabs of the settings of a project, in their order (V2-reglages). */
export const PROJECT_SETTINGS_TABS = ["general", "repository", "services", "update"] as const;
export type ProjectSettingsTab = (typeof PROJECT_SETTINGS_TABS)[number];
