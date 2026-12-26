## The base address of an extension

All the routes of an extension answer under one address chosen when it is added (ADR 0103).

| Cond. | Expected                                                                                                                          | Status and test                                                                    |
| ----- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| N     | An extension added with `/billing` has it in the lock (version 7) and in the list of its application; its routes answer under it. | covered: `extensions/src/apply.test.ts`, `extension-sdk/src/nestjs/nestjs.test.ts` |
| B     | A route on `/` answers at the base address itself; a path the person gave to one route is read under the base.                    | covered: `extension-sdk/src/nestjs/nestjs.test.ts`                                 |
| I     | `billing`, `/billing/`, `/:id`, `/a b` and `//` are refused with the reason, and nothing is written.                              | covered: `extensions/src/apply.test.ts`                                            |
| E     | An update that gives none keeps the base; an empty string takes it away.                                                          | covered: `extensions/src/apply.test.ts`                                            |
| C     | Two extensions with the same route clash only when their final addresses are the same.                                            | covered: `extensions/src/apply.test.ts`                                            |
| D     | A tool from before lock version 7 refuses a lock that holds a base address, rather than dropping it.                              | `apply.test.ts`: the lock is written at version 7, which a tool before it refuses  |
