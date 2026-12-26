# 0104. Services an extension asks of the project

Date: 26 December 2026. Status: accepted, the mechanism and four services built (#1976); the console
(#1978) and the services an extension brings itself (#1997) not yet.

The owner approved the four services, the writing, the diagram below and the screens on 26 December 2026. This record completes ADR 0076 (hook points) and ADR 0096 (short writing of extensions).

## Context

An extension that sends an e-mail or keeps a file brings its own way of doing it. Two extensions then
need two accounts and two sets of variables, and a project cannot use the one it already has. A provider
of the kind `service` (ADR 0076) does not help: whoever asks has to name the extension that answers.

## Decision

- **An extension asks, the project chooses.** `import { email } from "@neithly-com/sdk"` is the whole
  request. Four services come with the tool: `email`, `files`, `notify` (a person, by SMS or push) and `ai`
  (a question to a model).

  ```ts
  await email.send({ to: "ada@example.com", subject: "Your receipt", text: "Thank you." });
  await files.save("receipts/42.pdf", pdf);
  await notify.send({ to: person.id, text: "Your order has left." });
  const { topic } = await ai.ask("What is it about?", { context, output: { topic: z.string() } });
  ```

- **One mechanism.** Each service is one description, made by the same `service(…)`: functions whose input
  and output are Zod schemas. The input is checked before who answers sees it, the output before the extension
  does. A service is known by the object that describes it, not by its name, so the services an extension
  will bring (#1997) need nothing more, and two of the same name are two services.
- **One writing to answer**, in a `*.answer.ts`, the same in an extension and in a project:

  ```ts
  export default email.answer({
    async send({ to, subject, text, html }, { settings }) { … },
  });
  ```

- **The choice is made once for the whole project**, in `services` of `neithly-studio.extensions.json`: the key
  of an extension, or `project` for `src/<service>.answer.ts` of each application, which the tool writes once
  to be filled in and never writes again. The first extension that can answer a service nobody answers takes it.
  An extension answers only in the applications it is installed on.
- **What the tool reads.** `build` finds what an extension asks for in its imports, and what it answers in its
  `*.answer.ts`. The plan says both (`ask`, `answer`), and so do `permissions.asks` and `permissions.answers`,
  which a person reads before they install. The lock file takes the version 9.
- **When nobody answers**, the install says so and goes on, as does what removes the one who did. A call throws
  a 503 whose code is `service_missing`, and says where to choose. `email.available` lets an extension do without. An error
  of who answers goes up to the extension: a call never succeeds when they failed.
  It goes without what was sent, which a log would keep: the texts of the input are redacted from its message.
- **The project agrees to each service of each extension**, as it is added and when an update asks for one more.
  `allows` keeps it in the lock file, and it may be taken back at any time. Confirming the add dialog,
  where each new service starts allowed, is that agreement; an add made another way (MCP) says nothing of it and
  the service waits. Without it, a call throws a 503 whose
  code is `service_not_allowed`, and `available` is false. The code of the project needs none.
- **Each call says which extension makes it.** The tool writes it in the code it installs, as it does the start
  of the name of a table (ADR 0096): `const email = projectEmail.of("acme--stripe")`, where a person reads it. The
  files of an extension are in a folder of that key. A path has no `..`. A link lasts seven days at most.
- **`notify` is given a person by their id**, and who answers finds their phone or device: the extension that asks
  needs neither. **The model is the choice of the project**, never named by an extension.
- **A service only ever gains optional fields.** Anything else is another service, as for an event (ADR 0097).

```mermaid
flowchart LR
  classDef auto fill:#ddf4ff,stroke:#0969da,color:#1f2328
  classDef you fill:#fff1c2,stroke:#9a6700,color:#1f2328
  classDef stop fill:#fde2e1,stroke:#c0392b,color:#1f2328
  classDef same fill:#f3f4f6,stroke:#8c959f,color:#1f2328
  a["An extension asks:<br/>send an e-mail,<br/>keep a file,<br/>tell a person,<br/>ask an AI"]:::same --> b["The tool checks the request<br/>(the same form for every<br/>extension)"]:::auto
  b --> c{"Who answers<br/>in this project?<br/>(your choice, once)"}:::you
  c -->|an extension| d["SMTP, S3, Twilio…"]:::auto
  c -->|the project| e["A function written<br/>by the developer"]:::auto
  c -->|nobody| f["The call fails and says<br/>where to choose"]:::stop
  d --> g["The answer comes back<br/>to the extension"]:::auto
  e --> g
```

## Rejected

- **Each extension brings its own sender**: as many accounts as extensions.
- **`context.use("neithly-com--smtp")`**: ties the extension that asks to one that answers.
- **A choice for each extension**: more to set, for a need nobody has yet.
- **Refusing the install when nobody answers**: the rest of the extension works.
- **Pretending in Dev that the e-mail left**: a missing choice would only show in Production.
- **Knowing who calls, and whose files they are, from the call under way** (`AsyncLocalStorage`): a function one extension
  shares with another would write in the folder of whoever calls it.

## Limits

- What an extension asks for is read from `import { … }`, in each file that uses it: `build` refuses
  `import * as sdk` and a service handed on by `export { files } from`.
- The error of who answers is redacted of the texts of the input as they are and as JSON quotes them, not of what
  the answerer made of them.
- The project agrees for all its applications and environments at once.
- In a project of several APIs, each has its own `<service>.answer.ts`.
