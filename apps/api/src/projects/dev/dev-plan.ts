/** An environment that Dev may be: its id, its project, its branch. */
export type DevEnvironment = { id: string; projectId: string; branch: string | null };

/** What a deploy of Dev asks of the executor: each API, and the key they share. */
export interface DevPlan {
  environment: DevEnvironment;
  apis: { id: string; slug: string }[];
  key: string;
  keySetAt: Date;
  /** The variables given to it (ADR 0084). */
  variables: Record<string, string>;
}
