# Changelog

Each release of `main`, newest first. Its GitHub Release holds the same notes.

## v2026.12.26 (2026-12-26)

#### 🐛 Fixes

- wait for the API quota, read less of it, sign with the App token

## v2026.12.24 (2026-12-24)

Neithly Studio is a self-hosted visual builder: you draw the workflows and keep a real code repository.

![A workflow drawn as a flowchart in the editor](https://raw.githubusercontent.com/neithly-com/neithly-studio/v2026.12.24/docs/images/editor-flowchart.webp)

#### ✨ What's new

- **Draw or write, as you like.** A workflow is a flowchart and a file of code. Change one, and the other follows.
- **Your work is in Git.** Branches, drafts, commits, checks and merges, directly in the editor.
- **Teams.** Three roles, access project by project, passkeys and sign-in with GitHub.
- **Extensions.** Add building blocks from GitHub, such as sign-in for the users of your application.
- **Your AI assistant.** An MCP server lets it read your projects and runs, and change them only if you allow it.
- **Desktop application** for Windows, macOS and Linux.
- **User guide** inside the tool, in English and French.

#### ⚠️ Before you update

Back up the data of the tool first. Then check what changes for you:

- **Merge requests are gone.** Branches are now merged from the editor, and the old merge requests are deleted. ([#756](https://github.com/neithly-com/neithly-studio/pull/756))
- **Access is given project by project.** Check who can open what. ([#1045](https://github.com/neithly-com/neithly-studio/pull/1045))
- **Extensions are no longer included.** Import the ones you use from GitHub. ([#661](https://github.com/neithly-com/neithly-studio/pull/661))
- **Generated APIs refuse unknown fields** in the body of a request. ([#1174](https://github.com/neithly-com/neithly-studio/pull/1174))
- **The tool has a new name.** The old names of its settings still work. ([#1313](https://github.com/neithly-com/neithly-studio/pull/1313))

---

[Installation](https://github.com/neithly-com/neithly-studio/blob/main/docs/user/installation.md) · [All commits](https://github.com/neithly-com/neithly-studio/commits/v2026.12.24) · [Discord](https://discord.gg/fVkY9T5tPs)
