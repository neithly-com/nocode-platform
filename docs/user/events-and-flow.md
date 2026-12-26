# Events and flow

See what your workflows emit and wait for, and how they join.

## Events

**Events** lists the events of an environment: what emits each, what it starts and what waits for it.
Filters keep only the events that start nothing, that nothing emits or that something awaits.

![The list of events](images/en/events-list.webp)

An extension can send events too, named after it: `acme--stripe.payment-received`. In the editor, a
workflow of the application that has the extension starts on them, or waits for them, as on its own.

## The Flow

**Flow** draws how the workflows of an environment join. **Graph** lays them out from left to right: what starts each workflow (a route, a schedule, an outside event), the workflow, the events it emits, and the workflows they start. A dashed line goes from an event to a workflow that waits for it.

- Drag the background to move; zoom with − and + (keys `-`, `+`, `0` on the canvas). **Fit** shows the whole graph, down to 50 % at most; a larger graph scrolls from its top left.
- **Chains** shows one line per chain, grouped by the API it begins in.

![A chain in the Flow page](images/en/events-flow.webp)

## Variables the environment lacks

Each API lists the variables it expects in its `.env.example`. A line with a value (`STRIPE_KEY=sk_test_…`) is
a variable the environment must set; a line with no value (`ADMIN_API_KEY=`) is optional.

Some are expected although their line has no value: the secrets of a module (`BASIC_AUTH_SECRET`), the
variables of a module that have no default, and `API_KEY` once a route of the application asks the key.
A variable of a module written with its default is optional.

When an API of an environment has no value for some of them, its dashboard says which, by name, in a
**Variables** section. The tool reads the `.env.example` of the branch the environment runs, and each API
answers with the names it lacks. **The tool never reads, keeps or shows a value**: set them where the
environment is hosted. The section disappears once nothing is missing.

It says nothing when the environment cannot tell: an API of an old version (see [When an environment does not respond](environments.md#when-an-environment-does-not-respond)), or one
that does not respond.
