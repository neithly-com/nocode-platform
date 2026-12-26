# 0101. The identity of an extension is fixed at its first publication

Date: 26 December 2026. Status: accepted, built (#1971, feature #1849).

The owner accepted the rule on 26 December 2026, the same for a person and for an organization. It
refines ADR 0051 (the registry) and ADR 0032 (import from GitHub), which tied an id to the name of the
account that holds the repository.

## Context

The id of an extension, `owner/name`, is in its key (`owner--name`), the folder and the package of
every project that uses it. Until now the tool refused a manifest whose id owner was not the owner of
the repository it came from. So an extension could never leave its account, and an account that
changed its name, or gave the extension to an organization, broke every project that uses it. Worse,
the tool trusted the name: whoever took the old account name on GitHub could publish `old/name` again.

## Decision

- **The id is fixed at the first publication**, from a repository of its owner, and never changes.
- **The registry holds the link** from an id to its repository (`registry/<owner>/<name>.json`). When
  the extension moves, to a person or to an organization, only that link changes, in a change the
  maintainers review. The id, the key and the projects stay as they are.
- **The tool checks the link, not the name of the account.** An extension the registry lists is
  imported or updated only from the repository the registry names; the same id from another
  repository, one that holds the old name included once the registry has been told of the move, is refused (`id_taken`). The key comes from the
  owner of the id, not from the repository.
- **An extension the registry does not list** (imported by hand) keeps the rule of before: the
  owner of its id is the owner of its repository.
- **The registry** accepts a first publication from a repository of the owner of the id, by that
  owner or a public member of that organization, as before. A change of repository for a published
  id is refused to anyone but the maintainers of the registry.

```mermaid
flowchart LR
  subgraph Before
    A1["id acme/hello"] -- "must equal" --> A2["owner of the repository"]
  end
  subgraph After
    B1["id acme/hello (fixed)"] --> B2["registry entry"] --> B3["repository today"]
    B4["same id, another repository"] -. refused .-> B2
  end
```

## Revision, 26 December 2026

The index of the registry notes the number GitHub gives the repository of each extension, and the tool
compares it with the one it reads at an import or an update. The signed list of official extensions can
carry the repository and its number beside each extension (`sign --repository`). An id the tool has not
seen is added only when the registry answers; one it holds keeps being updated.

## Rejected

- Letting the manifest say where the extension has moved: the author of the old repository would
  decide, and the new one would have no say.
- An id with a random part, unrelated to the account: readable ids (`neithly-com/basic-auth`) are
  what people type and see.

## Consequences

- A moved extension is updated from its new repository without a change of key, and its card shows
  it as installed, with its update.
