import type { IndexedWorkflow, OutlineNode } from "@repo/element-index";
import { Activity, type ComponentProps, type ReactNode } from "react";

import { KnownNodes } from "#src/components/extension-nodes/known-nodes";
import { ConstantsContext } from "#src/components/organigram/constants";
import { MovableParts } from "#src/components/organigram/moving/movable-parts";
import type { Moves } from "#src/components/organigram/moving/use-chosen-parts";
import { NodeMenu, type OpenFor } from "#src/components/organigram/node-menu";
import { Organigram } from "#src/components/organigram/organigram";
import { undoesStep } from "#src/components/organigram/outline-words";
import { Pile } from "#src/components/organigram/pile";
import { MissingColumnsContext, ProblemsContext } from "#src/components/organigram/problem-mark";

/** No column lacks a value: a stable function, so that the context does not change each render. */
const NONE = () => [];

/**
 * The chart of a workflow and the chart of a route are this one: what draws the parts, the menu of
 * a right click, the drag and the choice of several with Shift, and what they read around them (the
 * problems of the file, its constants, the nodes of the extensions). What is theirs alone is given:
 * the menu that adds a part and the drawer, as slots, and the way the file is written, through the
 * hooks of the screen that holds this one (`moves`, `onOpen`, `onRemove`). No second copy of it is
 * kept for the routes.
 */
export function ChartPane({
  workflow,
  view,
  nodes,
  problems,
  missingColumns,
  constants,
  moves,
  writes,
  locked,
  hidden = false,
  chart,
  onOpen,
  onRemove,
  onShowCode,
  onRename,
  menu,
  drawer,
}: {
  /** What the chart draws: a workflow, or the route as one. */
  workflow: IndexedWorkflow;
  view: "organigram" | "pile";
  /** The extension nodes the file imports. */
  nodes: ComponentProps<typeof KnownNodes>["nodes"];
  problems: ComponentProps<typeof ProblemsContext>["value"];
  /** The required columns an insert lacks, for the mark of its step. */
  missingColumns?: ComponentProps<typeof MissingColumnsContext>["value"] | undefined;
  constants: ComponentProps<typeof ConstantsContext>["value"];
  moves: Moves;
  /** The file is written from the views: else the menus only open and show. */
  writes: boolean;
  /** A merge on its way. */
  locked: boolean;
  /** Behind another tab: it waits, nothing is drawn again for nobody to see. */
  hidden?: boolean;
  /** What the chart is given besides the workflow: its selection, its « + », its marks. */
  chart: Omit<ComponentProps<typeof Organigram>, "workflow" | "locked">;
  onOpen: (node: OutlineNode, why?: OpenFor) => void;
  onRemove: (node: OutlineNode) => void;
  onShowCode: (line: number) => void;
  /** Renames a part from the pile, where it is written; none: it is only read. */
  onRename?: ((node: OutlineNode, name: string) => Promise<string | undefined>) | undefined;
  /** The menu that adds a part, where one is being added. */
  menu?: ReactNode;
  /** The drawer of the part chosen. */
  drawer?: ReactNode;
}) {
  return (
    <KnownNodes nodes={nodes}>
      <div className="relative min-h-0 flex-1">
        {/* Behind another tab, the chart waits: each write of a setting or of the documentation
          moves the whole outline, which it would draw again for nobody to see. */}
        <Activity mode={hidden ? "hidden" : "visible"}>
          <ProblemsContext value={problems}>
            <MissingColumnsContext value={missingColumns ?? NONE}>
              <ConstantsContext value={constants}>
                <NodeMenu
                  outline={workflow.outline}
                  writes={writes}
                  locked={locked}
                  moves={moves}
                  isUndo={(node) => undoesStep(workflow.outline, node)}
                  onOpen={onOpen}
                  onRemove={onRemove}
                  onShowCode={onShowCode}
                >
                  <div className="h-full">
                    <MovableParts
                      outline={workflow.outline}
                      moves={moves}
                      disabled={!writes || locked}
                    >
                      {view === "organigram" ? (
                        <Organigram {...chart} workflow={workflow} locked={locked} />
                      ) : (
                        <Pile
                          {...chart}
                          workflow={workflow}
                          locked={locked}
                          {...(onRename && { onRename })}
                        />
                      )}
                    </MovableParts>
                  </div>
                </NodeMenu>
              </ConstantsContext>
            </MissingColumnsContext>
          </ProblemsContext>
        </Activity>
        {menu}
        {drawer}
      </div>
    </KnownNodes>
  );
}
