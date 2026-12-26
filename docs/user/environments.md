# Environments

| Environment    | Where it runs          | Branch    | Who deploys it           |
| -------------- | ---------------------- | --------- | ------------------------ |
| **Local**      | Your machine           | `dev`     | You, with `pnpm dev`     |
| **Dev**        | The server of the tool | `dev`     | The tool, at each commit |
| **Staging**    | The host you choose    | `staging` | You                      |
| **Production** | The host you choose    | `main`    | You                      |

## Local

Local is the project on your computer. It runs in the [desktop application](installation.md#the-desktop-application) only; in a browser its environment is greyed. In the application, a badge in the top bar says when Local is not linked.

1. Open the editor of the project in the application. The first time, choose the folder of your clone (clone the remote, or download the code).
2. On the dashboard of Local, **Start Local**.

The application then runs `pnpm install` and `pnpm bootstrap` in a fresh clone, starts the database if the project has one (Docker must be running), runs `pnpm dev` and links the console with the key in `apps/api/.env`. Nothing is pasted.

| What to know   | Rule                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------ |
| Stopping       | **Stop Local**, or quit the application. The database containers keep running              |
| Privacy        | The console reads Local directly: neither key nor data goes through the server of the tool |
| Several people | Each runs their own Local, with their own key                                              |
| Editing        | In the tool, VS Code or any IDE: same files. Commit with git and push; the tool shows it   |

## Dev

The tool builds the `dev` branch and runs each API with a database of its own. The page of Dev gives the deployed commit, the state of each application and its logs. A repository imported without a `dev` branch has nothing to deploy yet: the home of the editor says so, and **Create the branch dev** makes it from the default branch.

| What to know       | Rule                                                                                                                                                |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Failed build       | The previous code keeps running. The card shows the error line; **See the details** opens the log, also when the commit that runs failed its checks |
| Memory             | 1 GB per API at most. Over it, the API is restarted. A step that fills the memory three times in a row fails                                        |
| Address            | None: call it with the test mode of the editor. **Documentation**, on the page of the API, shows its routes                                         |
| Calls from outside | Deploy it as [Staging](environments.md#staging-and-production)                                                                                      |
| Data               | Test data, which you can reset                                                                                                                      |
| Several people     | One Dev per project, shared: what one deploys, the others see. To try something alone, use your Local                                               |

Dev keeps answering with the code before a failed deploy. The overview of the project says so in amber, **Deploy failed**, with the commit it runs and the one that failed, instead of « Responding ». The same goes for an application whose database or queue is down: it answers its admin API from what it holds, so the tool also reads its `/health`, and says the application is failing and which dependency is down.

### Variables of Dev

Code that reads a variable of its own, such as `CARRIER_URL`, gets it from **Variables** in the
settings of Dev. The card says what the code expects and what is missing. **Save** deploys Dev again with the new values.

A value is never shown again: replace it or remove it. The tool makes some variables itself
(`API_KEY`, `DATABASE_URL`, the secrets of modules) and refuses those it sets. Staging and Production
get their variables from your host.

### Start again from an empty database

In the settings of Dev, **Reset** empties its database: the rows of the tables, the runs and the
events. Tables and code do not change, and the test data of the project is written again. A protected environment is
not reset.

### When a migration blocks Dev

| The tool says                                                    | What to do                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Migration refused**                                            | The tool cannot tell whether a column was renamed, or deleted and created. Answer, then **Write the migration**                                                                                                                                                                                                                                                         |
| **Migrations in conflict**                                       | Two merged branches changed the same thing in the tables. **Repair the migrations** puts them one after the other, in a commit: their SQL does not change                                                                                                                                                                                                               |
| **The migration would delete the tables of the workflow engine** | A change (a push, a merge, a file removed) took `@repo/workflow/tables` out of `packages/db/src/schema.ts`. The tool never writes that migration: Dev keeps the version that runs, with its runs and its workflows. Put the export back. To remove the engine on purpose, write the migration with `drizzle-kit generate` on your machine and commit it with the schema |
| The deployment failed at **Database migrations**                 | The rows of Dev refuse a migration. Repair them and deploy again, or choose **Remove this migration…**: the tool deletes it from the branch, with those after it. Dev applied none of them, so its data does not change. Put the table back as it was first, or the next migration fails too                                                                            |

A migration that another environment may have applied is never removed.

You reach it from two places. In the window that merges a branch into the branch of Dev, a warning says that Dev would refuse the migration, with **Fix the migration** beside **Merge anyway**. And when the last deployment of Dev stopped on a migration the rows refuse, a banner at the top of the pages of the project says so, with the same button.

**Fix the migration** is the page that answers a refusal of the rows. It tries the migrations Dev has not applied on its own rows, in a transaction that is always undone, so nothing of Dev changes, and lists every column Dev would refuse at once: a required column added to rows that have no value, a foreign key that some rows break, a type the values cannot become, a unique column that rows already break. It locks the tables of Dev for a few seconds at most, and says that Dev is busy if it cannot. For each column you choose:

- **Give a value**: not offered on a required column that is also a relation: no value can point at a row, so only the two choices below remain. The rows that are there take it, typed for the type of the column (a date, a number, a yes or no, one value of a list). It is written in the SQL of the migration, and the column keeps no default. Staging and Production run the same SQL on their own rows.
- **Make optional**: the column accepts an empty value. On a foreign key, the rows that name nothing are emptied: the page says how many lose their value, and it is never the choice made for you.
- **Undo this change**: the column goes back as the last version Dev ran had it, or goes if Dev never had it. The other changes of its table stay.

A column that must be unique, or a group of columns, while rows already hold the same value, is one more line of the table, and only when there are such rows. It says how many rows share their value with another row, compared as the index does (without regard to letter case when the uniqueness ignores it; an empty value is shared with none), and never shows a value: it can be a client's e-mail. **See the rows** opens the table in the database of Dev, kept to those rows, whether there are 2 or 430. The only fix is **Undo this change**: the tool never chooses which row stays. Correct the rows, then add the uniqueness again. The link needs a project whose API is of revision 29 or later; an older one keeps the count, with no link, until its code is updated. Adding an extension checks no row: the duplicates are met here, when the migration is tried.

![The page that fixes a migration: the column Dev would refuse and what to do with it](images/en/environments-fix-the-migration.webp)

**Undo the migration** puts every table back as that version had it and removes the migrations Dev has not applied. Opened from the merge window, nothing is applied until you merge: the choices are written on the branch you merge, in a commit, and the tool writes the migration again. Opened from the banner of a blocked Dev, the branch is the one Dev runs: saving writes the fixes there and Dev deploys again by itself. A migration written by hand, or that holds a statement a transaction cannot hold, is not tried: the page says so and runs nothing.

While a migration is missing, Dev keeps the previous code: the new code would look for tables or
columns that its database does not have. The dashboard of Dev says so, and **Deploy anyway** runs the
new code all the same.

## Staging and Production

The tool does not host them: it reads them. To add one:

1. Deploy the branch with the host of your choice. Each API needs its own PostgreSQL and Valkey (or shares those of the project) and the variables of its `.env.example`. Without the Dockerfile of the project, also set `NODE_ENV=production`, which closes what is meant for development.
2. Give every API of the environment the same `ADMIN_API_KEY`: a random value of 32 characters or more (`openssl rand -hex 32`).
3. In the tool, create the environment, with the address of each application and that key. The connections are tested before saving.

> Keep the admin key like the password of the database: whoever has it reads the data, and can give any [role](access.md#roles).

In production, the documentation of an API (`/swagger`, `/swagger-json`, `/swagger-yaml`) answers the admin key alone, and anyone else is told the page does not exist. The tool reads the routes of the environment with that key. To open it to anyone, for a public API, set `API_DOCS=on`. An API generated before this keeps answering anyone, and the tool still reads it. Older APIs serve it at `/docs`, which the new ones redirect for one version.

| What to know        | Rule                                                                                                                                         |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Deploying           | Nothing does it for you. When the branch moves on, the monitoring page says the commit that runs is not its head. Only Dev follows by itself |
| **Protected**       | Its branch is read-only in the editor. Acting on its runs, or removing an application from it, asks you to type its name                     |
| Admins only         | Taking the protection away, changing the branch of a protected environment, and everything Production reads (addresses, key, applications)   |
| Same address twice  | The settings say so: both environments would read the same data                                                                              |
| Changing an address | The tool asks for the key again: a key only goes to the address it was given for                                                             |

### An application the tool does not reach

An application may run where the tool cannot reach it: an internal API, such as notifications for
the team, on another server, with no public address. In the settings of the environment, turn off
**Connected to the tool** for it, and give its address.

The tool then sends it nothing: no connection test, no key, no error. It has no console. Turn the switch on again to give it back its console: its address then needs the key of the environment.

Dev is deployed by the tool, on its own server: its applications are always connected.

## When an environment does not respond

When no application of an environment answers, each of its pages shows one card under its title.

| State          | What it means                                        | On the card                              |
| -------------- | ---------------------------------------------------- | ---------------------------------------- |
| Deploying      | The code of Dev is being deployed                    | The pages fill once it answers           |
| Offline        | The tool cannot reach the application                | **Try again**, and the deployment of Dev |
| Unreadable     | The application answers, but the tool cannot read it | The settings, or the deployment of Dev   |
| No application | No application is connected, or deployed             | The settings, or the editor              |

With web applications alone, which have no API, a page that reads the APIs says so instead. In Local,
a refused key is not mended in the settings: the desktop application gives it, on the dashboard. On
Staging and Production, which you host yourself, the card with no application asks you to connect the
address and the admin key of yours, with a **Guide** button.

Under an offline or unreadable state, the card gives the cause:

| Cause             | Look at                                                                                 |
| ----------------- | --------------------------------------------------------------------------------------- |
| No answer         | The address, the firewall, whether the application runs                                 |
| Key refused       | `ADMIN_API_KEY` differs between the application and the tool                            |
| Admin closed      | The application has no `ADMIN_API_KEY`                                                  |
| Address blocked   | `ENVIRONMENT_ADDRESSES` of the tool forbids it                                          |
| Other application | Two addresses are swapped                                                               |
| Old version       | [Update the code of the tool](branches.md#updating-the-code-of-the-tool) in the project |
