# Neithly Studio

![Neithly Studio. Visual builder. No black box.](docs/images/banner.webp)

[![Latest release](https://img.shields.io/github/v/release/neithly-com/neithly-studio?color=8fa2f0)](https://github.com/neithly-com/neithly-studio/releases/latest)
[![Docker image](https://img.shields.io/badge/docker-ghcr.io-8fa2f0?logo=docker&logoColor=white)](https://github.com/neithly-com/neithly-studio/pkgs/container/neithly-studio)
[![Discord](https://img.shields.io/badge/discord-join-8fa2f0?logo=discord&logoColor=white)](https://discord.gg/fVkY9T5tPs)
[![License](https://img.shields.io/badge/license-PolyForm%20Internal%20Use-8fa2f0)](LICENSE)

A self-hosted tool to build applications: draw the workflows, keep the code. Behind every screen is a
plain TypeScript repository (NestJS, PostgreSQL, a small workflow engine) that you can open in your
own editor, change, and host where you like.

[Discord](https://discord.gg/fVkY9T5tPs) · [User guide](docs/user/README.md) ·
[Installation](docs/user/installation.md) · [Roadmap](ROADMAP.md) ·
[Contributing](CONTRIBUTING.md)

![A workflow drawn as a flowchart in the editor: it sends an invoice, waits for the payment, then sends a receipt or a reminder](docs/images/editor-flowchart.webp)

### The same workflow, as code

The flowchart is this file. Change one, and the other follows.

![The same workflow in the code view: a TypeScript class](docs/images/editor-code.webp)

### What a run did

Each step with its attempts and its duration. Here the run waited for the payment, then needed three
tries to send the receipt.

![The timeline of a completed run, with a wait for an event and a step tried three times](docs/images/run-timeline.webp)

### The database

Declare tables in a form; the tool writes the Drizzle code and the migrations.

![The schema of the database of a veterinary clinic: its tables and their relations](docs/images/database-schema.webp)

## What you get

- **Durable workflows.** A run survives a crash or a restart, sleeps for days, waits for an event,
  retries a step and can undo what it did.
- **Git from the start.** Branches, drafts, commits, checks and merges, with or without a remote on
  GitHub or another host.
- **Environments.** Local on your machine, Dev run by the tool at each commit, Staging and
  Production where you host them.
- **A console for what runs.** Runs, events, database rows, logs and response times.
- **Teams.** Accounts with three roles, access project by project, passkeys and sign-in with GitHub.
- **Other languages and building blocks.** [Extensions](docs/user/extensions.md) add FastAPI, Django
  or Go applications, and modules such as sign-in for your own users. Workflows stay in TypeScript.
- **Your AI assistant.** An [MCP server](docs/user/ai-assistants.md) lets it read your projects and
  runs, and change them only if you allow it.

## Try it

With Docker, one command starts everything, database included:

```bash
docker run -d --name neithly-studio --restart unless-stopped --log-driver local \
  -p 127.0.0.1:8080:80 -v neithly-studio-data:/data \
  ghcr.io/neithly-com/neithly-studio:latest
```

Then open <http://localhost:8080> and create the first account. On a server, with your domain, HTTPS,
updates and backups, follow the [installation guide](docs/user/installation.md).

> [!WARNING]
> The tool holds your code and its keys. Until its first account exists, anyone who reaches its
> address can create it. Keep it behind a VPN or an access proxy.

## Documentation

| For                           | Read                                     |
| ----------------------------- | ---------------------------------------- |
| People who use the tool       | [User guide](docs/user/README.md)        |
| People who work on the tool   | [Developer guide](docs/dev/README.md)    |
| People who want to contribute | [CONTRIBUTING.md](CONTRIBUTING.md)       |
| What comes next               | [ROADMAP.md](ROADMAP.md)                 |
| Reporting a vulnerability     | [SECURITY.md](SECURITY.md)               |
| How we treat each other       | [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) |

## Community

Questions, ideas and bug reports are welcome on the [Discord server](https://discord.gg/fVkY9T5tPs).
You can also open an [issue](https://github.com/neithly-com/neithly-studio/issues). Never post a
password, a token or an API key there.

## Status

The tool is young and changes often. Its database migrates itself at each start, so back it up
before an update. What is being built and what comes next is in the
[roadmap](ROADMAP.md).

## Licence

The source code is public, but the tool is not open source. Under the
[PolyForm Internal Use License](LICENSE), you may use and modify it for free, for yourself or inside
your company. You may not redistribute it, modified or not, or offer it as a service, without the
author's agreement.

The projects you make with it are yours: the code it writes in them is under
[0BSD](packages/generator/GENERATED-CODE-LICENSE), without any obligation.
[LICENSING.md](LICENSING.md) says it in full.
