# 0102. The routes of an extension follow the project

Date: 26 December 2026. Status: accepted (#1967, feature #1849).

The owner accepted the proposal on 26 December 2026 ("2. oui", point 2 of the review of the traps of
extensions). Part of ADR 0051 (extensions in a NestJS app) and ADR 0096.

## Context

The routes of an extension are served as those of the project are: under its global prefix, with
what the project sets for all its routes, and with one form of error. The refusals of the tool (400,
401, 403, 429) need a `code` that stays when the message changes. Fixing this after extensions are
published would change addresses and answers in running applications, so it is decided before.

## Decision

- A route is mounted under the global prefix of the project, unless the project leaves it out
  (`setGlobalPrefix("api", { exclude })`). The OpenAPI document of the application lists the real
  address.
- The hooks at `api.request@1` still see neither the admin API nor a reading of `/health` (ADR 0076):
  both are recognised under the global prefix too (#2034).
- Each request runs behind the global guards (`useGlobalGuards`, `APP_GUARD`) and around the global
  interceptors of the project, as for a controller. A guard that refuses, or an exception of Nest,
  is the answer. Of such an exception, the status, the message and a string `code` are kept.
- A guard of the project reads who a route of an extension lets in from the metadata of its handler
  (`EXTENSION_ROUTE` of `@repo/extension-sdk/nestjs`: extension, method, address, access), as it
  reads its own decorators on a controller.
- A guard or an interceptor scoped to the request (`Scope.REQUEST`) is built by Nest for each
  request, so the application does not start when it has one and an extension has routes: the message
  names it.
- Every error the tool writes has the form of Nest's (`statusCode`, `error`, `message`) and a `code`:
  `invalid_input`, `sign_in_required`, `api_key_required`, `role_required`, `account_refused`,
  `too_many_requests`, `internal_error`, or that of the status for the others.
- Not applied: the pipes and the filters of the project. The route checks its own input, and the
  tool writes its own errors.

Not part of it: the field "Base address" at install and the warning when the project already has
the route (#1968), which need a mockup.

```mermaid
flowchart LR
  req["GET /api/ext/ping"] --> pre["Global prefix of the project"]
  pre --> guards["Global guards and interceptors of the project"]
  guards --> route["Route of the extension:<br/>access, rate limit, input"]
  route --> ok["Answer of the route"]
  route --> err["Error: statusCode, error, message, code"]
  guards --> err
```

## Consequences

- The address of the routes of an extension changes in a project that has a prefix. The preview of an
  update has to say so: left to #1977.
- A body that cannot be read is refused as the project refuses it, not as a missing field.
- `RouteError` and the other refusals carry `statusCode` and `error`: a client that read `{ message,
  code }` still does.
