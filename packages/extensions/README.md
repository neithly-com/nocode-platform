# @repo/extensions

The extensions of the tool (ADR 0036), and the kinds of application they bring (ADR 0032): how a
folder of `apps/` is recognised, the family it belongs to (an API or a web app) and what it can do.
Its root is browser-safe.

```ts
import { detectKind, servesAdmin } from "@repo/extensions";

detectKind("package.json", new Set(["@nestjs/core", "@repo/workflow"]))?.id; // "nestjs"
servesAdmin({ type: "web" }); // false: the platform only asks its address whether it answers
```

Code elsewhere asks what an application can do (`familyCan`, `servesAdmin`), never which framework
it is. The tool's own kinds, NestJS and Vite, are in `APP_KINDS`; every other comes from an
extension (ADR 0036):

- `@repo/extensions/extension`: the format of an `extension.json` (`extensionSchema`) and the kind
  it brings (`kindOfExtension`). Manifest 2 (ADR 0051) has an id `owner/name`, its settings, its
  permissions and how it presents itself; a manifest 1 is read as a manifest 2 of the same kind.
  An extension is known by its `key`, `owner--name` (`keyOf`, `ownedBy` for a manifest 1, whose
  owner is that of its repository): its folder, its id in the API, its package in a project. Its
  `slug`, the last segment of its id, prefixes its tables and variables and names the kind it
  brings. `toolAccepts` says whether the tool is new enough for its `engines.neithly-studio`.
- `@repo/extensions/plan`: the format of a plan (`planSchema`), what is wrong with one beyond its
  shape (`problemsOfPlan`), and the name of the plan of some settings (`planKey`), ADR 0051.
- `@repo/extensions/store`: `ExtensionStore`, the extensions imported into a folder, Node only.
- `@repo/extensions/apply`: what adding a module to applications writes in a project
  (`planInstall`), from its plan and the files of the project, without writing them: its package
  `packages/<key>` (named `@repo/<key>`, which the apps bundle), the runtime
  `packages/extension-sdk`, its tables in `packages/db/src/extensions.ts`, its variables, the
  catalog, the lock file `neithly-studio.extensions.json` and the list `src/extensions.ts` of each app,
  which `app.module.ts` imports once. The API commits it on a branch `ext/<key>`. Installed
  again, a file the person changed is kept or listed in `merges`, which the API merges from the
  version installed before (`baseFile`). The runtime is the tool's: each of these writes it again
  when the project has an older one.
  An extension that has nodes is also an object of typed functions in that list,
  `BasicAuth.hashPassword({ … })` (ADR 0068); `node-names.ts` makes their names.
  Each event it sends is a constant in it, `stripePaymentReceivedEvent` (ADR 0097), which needs the
  engine in the application. `event-files.ts` compares an event with that of the project: an update that
  breaks its shape is refused, and one that drops it keeps its file in `kept/` of the package while
  `eventUsers`, given by the API, names a file that uses it, or does not know.
  Its workflows are handed to the engine by that list too. `workflow-files.ts` reads what starts each, and the
  keys of its steps; no kind declares `workflow.definitions@1` yet, so they are refused at the install (#1940),
  but where a test calls `withWorkflowsPoint` of `fixtures`.
  `planRemove` is the reverse, but for the tables: kept in `packages/db/src/kept/<key>/` unless
  asked, so that the next migration drops nothing.
  `planOverrides` writes the overrides of its routes, in the lock file and the lists of the apps,
  never in its package.
  An operation needs a hook point of the application, or of the project, that takes it (ADR 0076):
  `hookPoints` of its kind and `PROJECT_HOOK_POINTS`; without one the install is refused
  (`missingHookPoints`), never the operation ignored. What an application gets is written by the
  socket of its kind (`sockets/`): a kind with points needs one. Two extensions of an application
  cannot answer the same route. A hook gives its extension what the point asks of the project: the
  packages of the framework and a `tsconfig.json`. `pluggedHooks` says who runs before and after it.
- `@repo/extensions/runtime-files`: the files of `packages/extension-sdk` a project receives, Node only.
- `@repo/extensions/fixtures`: a folder of extensions as an import leaves them, for the tests.
- `@repo/extensions/build`: the plans of a module (`buildPlans`), one per combination of its
  boolean and choice settings, from what its `extension.ts` gives and its files: copied all but its
  manifest, plans, docs and assets (its `LICENSE` is copied), and what `exclude` or a false `include` condition leaves out;
  each `*.table.ts`, `*.route.ts`, `*.provider.ts`, `*.node.ts`, `*.hook.ts`, `*.event.ts`, `*.workflow.ts` read for what its operation needs.
- `@repo/extensions/check`: the first level of `neithly-studio extension check` (`checkExtension`): the
  manifest, what presents it (description, license, README, a 256 × 256 icon, a 1280 × 320
  banner), and for a module its plans against those `buildPlans` gives and its permissions.

The official extensions live in `neithly-com/neithly-studio-extensions`, not here.
