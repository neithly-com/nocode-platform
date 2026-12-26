## The routes of a module in the document of the API

What the Routes tab of an application reads (ADR 0051).

| Cond. | Expected                                                                                                                                                                             | Status and test                                                                               |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| N     | A route an extension mounts is in the OpenAPI document of the app with its summary, parameters, body, answers and the security its access asks; one that a setting turns off is not. | covered: `extension-sdk/src/route/openapi.test.ts`, `generator/base/apps/api/src/app.test.ts` |
| E     | A project with no extension has none to add; a path that a controller has keeps the methods of the controller.                                                                       | covered: `generator/base/apps/api/src/app.test.ts`                                            |
| I     | A type with no JSON form in a schema of a route leaves that field open instead of failing the document.                                                                              | covered: `extension-sdk/src/route/openapi.test.ts`                                            |
