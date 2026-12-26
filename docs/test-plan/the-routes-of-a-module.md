## The routes of a module in the document of the API

What the Routes tab of an application reads (ADR 0051).

| Cond. | Expected                                                                                                                                                                             | Status and test                                                                               |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| N     | A route an extension mounts is in the OpenAPI document of the app with its summary, parameters, body, answers and the security its access asks; one that a setting turns off is not. | covered: `extension-sdk/src/route/openapi.test.ts`, `generator/base/apps/api/src/app.test.ts` |
| E     | A project with no extension has none to add; a path that a controller has keeps the methods of the controller.                                                                       | covered: `generator/base/apps/api/src/app.test.ts`                                            |
| I     | A type with no JSON form in a schema of a route leaves that field open instead of failing the document.                                                                              | covered: `extension-sdk/src/route/openapi.test.ts`                                            |

## The routes of an extension follow the project

What the project sets for all its routes reaches those of its extensions (ADR 0102).

| Cond. | Expected                                                                                                                                                | Status and test                                    |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| N     | With a global prefix, a route answers under it and not without; the OpenAPI document gives that address; a prefix written `/api/` is the same as `api`. | covered: `extension-sdk/src/nestjs/nestjs.test.ts` |
| B     | A route the project leaves out of its prefix (`exclude`) answers without it.                                                                            | covered: `extension-sdk/src/nestjs/nestjs.test.ts` |
| I     | Every refusal of the runtime (400, 401, 403, 429) has the form of the errors of the project and a stable `code`.                                        | covered: `extension-sdk/src/nestjs/nestjs.test.ts` |
| S     | A global guard of the project that refuses (`false` or an exception) answers before the route runs, with the status it gave.                            | covered: `extension-sdk/src/nestjs/nestjs.test.ts` |
| S     | Under a global prefix, one with a parameter too, a request hook still sees neither the admin API nor the reading of the health.                         | covered: `extension-sdk/src/nestjs/nestjs.test.ts` |
| E     | A global interceptor of the project sees the answer of an extension route and may change its body, not its status.                                      | covered: `extension-sdk/src/nestjs/nestjs.test.ts` |
| D     | The pipes and the filters are not applied; a guard scoped to the request stops the start. A guard reads the route access on its handler.                | `nestjs.test.ts`: the routes follow the project    |
