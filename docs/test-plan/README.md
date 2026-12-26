# Test plan

What must be true for each use case, in each condition, and the test that checks it. One row per
idea: the details are in the tests.

The plan is one file per use case, in this folder, so that two pull requests rarely edit the same
file. A use case that several pull requests write in at the same time can be a folder of its name
(for example `docs/test-plan/screens-of-extensions/`, once its rows are moved there) with one file
per feature in it, each starting with a `##` heading: a pull request adds its rows to the file of
its feature, or a new file, never to the end of a table that others also extend, where two
insertions in the same place always conflict. A new behavior or test goes in the file of its use
case with the code (a new file for a new use case, starting with a `##` heading): complete the
sentence of the row that already says the idea, and cite the test there, or add a short row. What no
test covers has a row of its own, which says why.

## Conditions

Each use case is examined in these eight conditions. The serious defects found so far were nearly
all outside the nominal one.

| Code | Condition               | Examples                                                        |
| ---- | ----------------------- | --------------------------------------------------------------- |
| N    | Nominal                 | The expected case, with valid data                              |
| B    | Bounds                  | 0, the exact maximum, the maximum + 1                           |
| I    | Invalid or forged input | Wrong format, content that lies about its type, unknown id      |
| P    | Dependency down         | Postgres, Valkey, the executor, the API seen from the console   |
| X    | Interruption or restart | A client that leaves, a stopped process, a job delivered twice  |
| C    | Concurrency             | Requests at the same time, several tabs, several workers        |
| E    | Environment             | New clone, script run again, Docker image, production, browsers |
| S    | Security                | Cross-site request, executable content, injection, rights       |

Statuses:

- **covered**: the tests are cited. **partial**: they cover a part, and the rest is said.
- **missing**: no test. **defect**: no test, and the expected behavior is known not to hold; the
  test comes with the fix.
- **manual**: checked once by hand. **CI only**: checked by a job of the CI.
- **by construction**: the code leaves no way to break it.

A test that only repeats a constant or checks a library has no place here.

Paths are relative to `apps/`, `packages/` and `tooling/`, without the `src/` that follows;
`scripts/` is at the root; the base of the generator is written in full
(`generator/base/…/src/…`). A test of the base that is identical to its original in the platform is
covered by the row that cites the original. `scripts/test-plan.test.ts` checks that each row says
how it is checked, that each cited test exists and that each test is cited.
