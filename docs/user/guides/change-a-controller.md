# Change a controller

A controller serves the routes of a module. It is a file like any other.

## Change the address of a workflow route

Open the workflow, then **Settings**: under **Route**, change **Method** and **Path**. The tool writes the workflow and the controller together.

## Add a route

Open the controller: **New route…**, under the list of routes, creates a simple one without code. See [Routes](../routes.md).

## Write one yourself

Open the `*.controller.ts` file in the explorer and write it, as in any NestJS project.

```ts
// Add Get to the import of "@nestjs/common".
@Get("ping")
ping() {
  return { ok: true };
}
```

A route with no decorator for its access is public. See [the decorators](../reference/routes.md).
