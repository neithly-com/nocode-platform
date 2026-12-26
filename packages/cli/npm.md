# neithly-studio

The command of [Neithly Studio](https://github.com/neithly-com/neithly-studio).

Start an extension, then follow its README:

```bash
npx neithly-studio extension init my-extension --id <owner>/my-extension --model sign-in
```

| Model     | What you start from                                                     |
| --------- | ----------------------------------------------------------------------- |
| `screens` | A screen in the console, its texts in two languages, a route            |
| `nodes`   | Two nodes of the workflow editor                                        |
| `sign-in` | Sign-in with an email and a password: a table, its routes, who is there |

`neithly-studio --help` lists the other commands: `check`, for the code of a project, and
`extension build`, `check` and `preview`.

License: that of Neithly Studio, in `LICENSE` and `LICENSING.md`. The SDK an extension is written with,
`@neithly-com/sdk`, is under MIT.
