# Contributing

Thank you for your interest. Everyone here follows the [code of conduct](CODE_OF_CONDUCT.md).
Bug reports and ideas are welcome as [issues](https://github.com/neithly-com/neithly-studio/issues)
or on [Discord](https://discord.gg/fVkY9T5tPs). For anything larger than a small fix, open an issue
first, so that we agree on the idea before you write it.

## Run the tool

You need Git 2.36 or later, Docker with Compose, and pnpm 12. pnpm downloads Node 26 by itself.

```bash
pnpm install
pnpm bootstrap
pnpm turbo run dev
```

Then open <http://localhost:5173>. The [developer guide](docs/dev/README.md) says the rest.

## Send a change

1. Branch from `dev`, and open your pull request to `dev`. Name the branch by the type of its issue,
   such as `task/212-python-api` or `bug/230-menu-fade`, and write `Closes #<number>` in the pull
   request. Its template lists what the description says.
2. Run `pnpm check`, and `pnpm turbo run e2e` when you change the API contract, the routing or the
   interface.
3. Bring what your change touches in the same pull request: the [guides](docs/user/README.md), the
   [tests](docs/test-plan/README.md) (a fix starts with the test that fails without it), and the
   record of a [decision](docs/decisions/README.md) you make. Texts of the interface change in
   English and in French together ([translation guide](docs/dev/translations.md)).

[AGENTS.md](AGENTS.md) holds the full rules of the code, the commits and the pull requests, for
people and for coding agents alike. How issues are organised and followed is in
[Issues](docs/dev/issues.md).

## Licence of your work

The tool may not be redistributed, with one exception: you may publish a fork on GitHub to propose
your changes here. [LICENSING.md](LICENSING.md) has the details.

By contributing, you confirm that you have the right to give your work, and you grant NachtTheFerret
a perpetual, worldwide, non-exclusive, free and irrevocable right to use, modify, distribute and
sublicense it, under the licences of [LICENSING.md](LICENSING.md) or any other. You keep your
copyright. What you add to `packages/generator/base` is also under 0BSD for everyone, because it goes
into the projects of the users.
