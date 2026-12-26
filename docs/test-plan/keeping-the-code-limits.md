## Keeping the code limits

| Cond. | Expected                                                                                                                                         | Status and test                        |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------- |
| N     | A file at 300 lines, or one over it that has not grown, and a file with no forced type or no more than its count, pass the check.                | covered: `scripts/code-limits.test.ts` |
| B     | A file at exactly 300 lines passes, one at 301 that the baseline does not list fails.                                                            | covered: `scripts/code-limits.test.ts` |
| I     | A forced type (`!`, `as X`, `<T>x`) added to a file fails; `as const`, `satisfies` and `e!: T` are not counted; tests are left out of the count. | covered: `scripts/code-limits.test.ts` |
| E     | A listed file that went down or disappeared is a notice, not a failure, and `--update` only lowers or removes entries, never adds or raises one. | covered: `scripts/code-limits.test.ts` |
