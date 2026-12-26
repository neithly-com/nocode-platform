# 0103. A base address for the routes of an extension

Date: 26 December 2026. Status: accepted (#1991, feature #1849).

The owner approved the screens (the field "Base address" when an extension is added) on 26 December 2026. The contract below is the choice of the thread that builds it. Completes ADR 0051 and ADR 0102
(the routes of an extension follow the project).

## Context

Two extensions, or an extension and the project, may want the same address (`POST /auth/login`).
Today the person can move one route at a time (`overrides`). A person who wants all the routes of an
extension under `/billing` has to move each of them, and again after each update that adds a route.

## Decision

- The install takes an optional `baseAddress` for the whole extension: `/billing`, `/pay/v2`. Literal
  segments only (letters, digits, `-`, `_`), a leading slash, no trailing slash, no parameter.
- Its routes are mounted under it, after the global prefix of the project: `/api/billing/orders`. A
  route on `/` answers at the base address itself. The path a person gave to one route
  (`overrides`) is read under the base too.
- The lock keeps it (`baseAddress`, lock version 7: a tool from before refuses a lock that holds
  one), an update keeps it when none is given, and an empty string takes it away.
- The clash between two extensions of an application is judged on the final addresses.
- API contract: `baseAddress` in the body of the add and the update of an extension, and
  `baseAddress` in its preview (null when none).
- The preview says, in `takenRoutes`, the routes of the extension that a route of the project already
  answers (#1992): the project's would answer, the extension's never be called. It reads the
  controllers of the applications the extension is added to, as the editor does (literal paths
  only; a controller only in a draft is not seen), and judges the final addresses, a route with
  parameters (`/:tenant/:page`) included. A warning, never a refusal.
- Not part of it: the field and the alerts in the popup (#1993), the warning in an update (#1977).

```mermaid
flowchart LR
  req["POST /api/billing/orders"] --> pre["Global prefix of the project: /api"]
  pre --> base["Base address of the extension: /billing"]
  base --> route["Route of the extension: /orders<br/>(or the path the person gave it)"]
```

## Consequences

- An extension installed with a base address answers at other addresses than the one it was
  published with: the documentation of the extension and the OpenAPI document of the application
  give the real ones.
- Lock version 7 is provisional: 6 belongs to ADR 0097, and the number is settled with the other
  changes of the lock before the merge.
