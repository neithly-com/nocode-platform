# 0101. The routes of an extension follow the project

Date: 26 December 2026. Status: accepted (#1967, feature #1849).

The owner accepted the proposal on 26 December 2026 ("2. oui", point 2 of the review of the traps of
extensions). Part of ADR 0051 (extensions in a NestJS app) and ADR 0096.

## Context

The routes of an extension are mounted on the HTTP adapter, beside Nest, not in a controller. So
none of what the project sets for all its routes reached them: its global prefix (`/api`), its global
guards and interceptors. Their errors had another form (`{ message }`), and the refusals of the tool
(400, 401, 403, 429) had no `code` to translate. Changing this after extensions are published would
change addresses and answers in running applications.

## Decision

- A route is mounted under the global prefix of the project, unless the project leaves it out
  (`setGlobalPrefix("api", { exclude })`). The OpenAPI document of the application lists the real
  address.
- Each request runs behind the global guards (`useGlobalGuards`, `APP_GUARD`) and around the global
  interceptors of the project, as Nest runs a controller. A guard that refuses, or an exception of
  Nest, is the answer.
- Every error the tool writes has the form of Nest's (`statusCode`, `error`, `message`) and a `code`:
  `invalid_input`, `sign_in_required`, `api_key_required`, `role_required`, `account_refused`,
  `too_many_requests`, `internal_error`, or that of the status for the others.
- Not applied: the pipes and the filters of the project, and what is scoped to a request. The route
  checks its own input, and the tool writes its own errors.

Not part of it: the field "Base address" at install and the warning when the project already has
the route (#1968), which need a mockup.

```mermaid
flowchart LR
  subgraph before["BEFORE"]
    b1["GET /api/orders"] --> b2["Nest: prefix, guards, errors of the project"]
    b3["GET /ext/ping"] --> b4["Adapter: no prefix, no guard,<br/>error {message}"]
  end
  subgraph after["AFTER"]
    a1["GET /api/orders"] --> a2["Nest: prefix, guards, errors of the project"]
    a3["GET /api/ext/ping"] --> a4["Adapter, behind the same guards and prefix,<br/>error {statusCode, error, message, code}"]
  end
  before ~~~ after
```

## Consequences

- The address of the routes of an extension changes in a project that has a prefix. The preview of an
  update has to say so: not done here, left to a follow-up.
- A body that cannot be read is refused as the project refuses it (its interceptor), not as a missing
  field.
- `RouteError` and the other refusals carry `statusCode` and `error`: a client that read `{ message,
  code }` still does.
