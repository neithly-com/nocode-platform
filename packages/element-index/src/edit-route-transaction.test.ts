import { describe, expect, it } from "vitest";

import type { ControllerEdit } from "./edit-controller";
import { applyChanges, editWorkflow, readFile } from "./index";
import type { KnownElement } from "./resolve";
import { uses } from "./route-secrets";
import type { OutlineNode } from "./types";

// A transaction of a route, `this.db.transaction(async (tx) => …)`, is a block that holds blocks
// (#1666). What is put in it is written through `tx`, and the reader reads it again as it reads
// the queries of the method.

const PATH = "apps/api/src/clients/clients.controller.ts";
const PLAIN = [{ name: "id", primaryKey: true }, { name: "name" }];

const WITH = `import { Body, Controller, Post } from "@nestjs/common";
import { clientsTable, type Db } from "@repo/db";

@Controller("clients")
export class ClientsController {
  constructor(private readonly db: Db) {}

  @Post()
  async add(@Body() body: { name: string }) {
    await this.db.transaction(async (tx) => {
      await tx.insert(clientsTable).values({ name: body.name });
    });
    return { ok: true };
  }
}
`;
const EMPTY = WITH.replace(
  "    await this.db.transaction(async (tx) => {\n      await tx.insert(clientsTable).values({ name: body.name });\n    });\n",
  "",
);

const made = (edit: ControllerEdit, text = WITH) => {
  const result = editWorkflow(PATH, text, edit);
  return "refused" in result ? { refused: result.refused } : applyChanges(text, result.changes);
};
const outline = (text: string): OutlineNode[] =>
  readFile(PATH, text).flows?.find((flow) => flow.name === "POST /clients")?.outline ?? [];
const transactionIn = (text: string) => outline(text).find((node) => node.kind === "transaction");

describe("reading the transaction of a route", () => {
  it("is a block that holds the query written through tx", () => {
    expect(transactionIn(WITH)).toMatchObject({
      kind: "transaction",
      body: [{ kind: "step", database: { operation: "insert" } }],
    });
  });

  it("is not read where the connection is not the database of the class", () => {
    const other = WITH.replace("this.db.transaction", "this.other.transaction");
    expect(transactionIn(other)).toBeUndefined();
  });

  it("leaves a query of tx outside any transaction as code, not as a block", () => {
    const loose = WITH.replace("this.db.transaction(async (tx) =>", "run(async (tx) =>");
    expect(JSON.stringify(outline(loose))).not.toContain('"database"');
  });
});

describe("writing in the transaction of a route", () => {
  it("adds an empty Transaction block, read again as a container", () => {
    const written = made(
      {
        kind: "route-block-add",
        route: "POST /clients",
        place: "first",
        block: { does: "transaction" },
      },
      EMPTY,
    ) as string;
    expect(written).toMatch(
      /await this\.db\.transaction\(async \(tx\) => \{\n\s+\/\/ Write the blocks/,
    );
    expect(transactionIn(written)).toMatchObject({ kind: "transaction", body: [] });
  });

  it("puts a block first in it, written with tx", () => {
    const at = (transactionIn(WITH) as OutlineNode).at.from;
    const written = made({
      kind: "route-block-add",
      route: "POST /clients",
      place: { first: at },
      block: { does: "count", table: "clientsTable", columns: PLAIN },
    }) as string;
    expect(written).toContain(
      "const [row] = await tx.select({ count: count() }).from(clientsTable);",
    );
    expect(written).not.toContain("this.db.select");
    const body = (transactionIn(written) as Extract<OutlineNode, { kind: "transaction" }>).body;
    expect(body.map((node) => node.kind)).toEqual(["step", "step"]);
  });

  it("puts a block after one that is in it, written with tx", () => {
    const transaction = transactionIn(WITH) as Extract<OutlineNode, { kind: "transaction" }>;
    const written = made({
      kind: "route-block-add",
      route: "POST /clients",
      place: { after: transaction.body[0]!.at.from },
      block: { does: "list", table: "clientsTable", columns: PLAIN },
    }) as string;
    expect(written).toMatch(
      /values\(\{ name: body\.name \}\);\n\s+const rows = await tx\.select\(\)/,
    );
    const body = (transactionIn(written) as Extract<OutlineNode, { kind: "transaction" }>).body;
    expect(body).toHaveLength(2);
  });

  it("changes a block of the transaction and keeps tx", () => {
    const transaction = transactionIn(WITH) as Extract<OutlineNode, { kind: "transaction" }>;
    const written = made({
      kind: "route-block-set",
      route: "POST /clients",
      at: transaction.body[0]!.at.from,
      block: { does: "insert", table: "clientsTable", columns: PLAIN },
    }) as string;
    expect(written).toContain("await tx.insert(clientsTable).values({ name: body.name });");
    expect(written).not.toContain("this.db.insert");
  });

  it("takes a block out of the transaction", () => {
    const transaction = transactionIn(WITH) as Extract<OutlineNode, { kind: "transaction" }>;
    const written = made({
      kind: "route-block-remove",
      route: "POST /clients",
      at: transaction.body[0]!.at.from,
    }) as string;
    expect(written).not.toContain("tx.insert");
    expect(transactionIn(written)).toMatchObject({ kind: "transaction", body: [] });
  });

  it("refuses a transaction in a transaction, and a launch in one", () => {
    const at = (transactionIn(WITH) as OutlineNode).at.from;
    expect(
      made({
        kind: "route-block-add",
        route: "POST /clients",
        place: { first: at },
        block: { does: "transaction" },
      }),
    ).toHaveProperty("refused");
    expect(
      made({
        kind: "route-block-add",
        route: "POST /clients",
        place: { first: at },
        block: { does: "launch", workflow: "PayWorkflow" },
      }),
    ).toHaveProperty("refused");
  });

  it("refuses a place in a block that is not a transaction", () => {
    const at = (outline(WITH).at(-1) as OutlineNode).at.from;
    expect(
      made({
        kind: "route-block-add",
        route: "POST /clients",
        place: { first: at },
        block: { does: "code" },
      }),
    ).toHaveProperty("refused");
  });
});

describe("the secret columns in a transaction of a route", () => {
  const elements: KnownElement[] = [
    {
      kind: "table",
      path: "packages/db/src/tables/clients.table.ts",
      declaredAs: "clientsTable",
      columns: [{ name: "id" }, { name: "name" }, { name: "passwordHash", private: true as const }],
    },
  ];

  it("sees a bare select through tx as the guard sees one through this.db", () => {
    const bare = WITH.replace(
      "await tx.insert(clientsTable).values({ name: body.name });",
      "const rows = await tx.select().from(clientsTable);",
    );
    expect(uses(PATH, bare, elements).length).toBeGreaterThan(0);
    expect(uses(PATH, WITH, elements)).toEqual([]);
  });
});

describe("putting the blocks of a route in a transaction, and taking them out", () => {
  const PLAINLY = `import { Controller, Get } from "@nestjs/common";
import { clientsTable, type Db } from "@repo/db";

@Controller("clients")
export class ClientsController {
  constructor(private readonly db: Db) {}

  @Get()
  async list() {
    await this.db.delete(clientsTable);
    return [];
  }
}
`;
  const first = () => readFile(PATH, PLAINLY).flows?.[0]?.outline[0]?.at.from as number;
  const wrap = (change: object, text = PLAINLY) => {
    const result = editWorkflow(PATH, text, change as never);
    return "refused" in result ? { refused: result.refused } : applyChanges(text, result.changes);
  };

  it("wraps blocks in the database's own transaction, their queries moved to tx", () => {
    const written = wrap({ kind: "wrap", at: first(), in: "transaction", key: "save" }) as string;
    expect(written).toContain("await this.db.transaction(async (tx) => {");
    expect(written).toContain("await tx.delete(clientsTable);");
    expect(written).not.toContain("@repo/workflow");
    expect(written).not.toMatch(/this\.db\.delete/);
  });

  it("takes a transaction off its blocks, which go back to this.db", () => {
    const wrapped = wrap({ kind: "wrap", at: first(), in: "transaction", key: "save" }) as string;
    const at = readFile(PATH, wrapped).flows?.[0]?.outline[0]?.at.from as number;
    expect(wrap({ kind: "unwrap", at }, wrapped)).toBe(PLAINLY);
  });

  it("refuses a workflow launch in a transaction, with the way out, not the expression refusal", () => {
    const launching = `import { Body, Controller, Inject, Post } from "@nestjs/common";
import { clientsTable, type Db } from "@repo/db";
import { Workflows } from "#src/workflows/workflows.module";
import { CreateClientWorkflow } from "#src/clients/workflows/create-client.workflow";

@Controller("clients")
export class ClientsController {
  constructor(
    private readonly db: Db,
    @Inject(Workflows) private readonly workflows: Workflows,
  ) {}

  @Post()
  async add(@Body() body: { name: string }) {
    return await this.workflows.run(CreateClientWorkflow, body);
  }
}
`;
    const at = readFile(PATH, launching).flows?.[0]?.outline.find((node) => node.kind === "launch")
      ?.at.from as number;
    expect(at).toBeDefined();
    const result = wrap({ kind: "wrap", at, in: "transaction", key: "save" }, launching);
    expect(result).toHaveProperty("refused");
    expect(JSON.stringify(result)).toContain("after the transaction");
  });

  it("refuses a group in a route, a lock, and blocks that already use the name tx", () => {
    expect(wrap({ kind: "wrap", at: first(), in: "group", key: "save" })).toHaveProperty("refused");
    expect(
      wrap({
        kind: "wrap",
        at: first(),
        in: "transaction",
        key: "save",
        lock: { scope: "items", value: "id" },
      }),
    ).toHaveProperty("refused");
    const taken = PLAINLY.replace(
      "await this.db.delete(clientsTable);",
      "const tx = 1; await this.db.delete(clientsTable);",
    );
    const at = readFile(PATH, taken).flows?.[0]?.outline[0]?.at.from as number;
    expect(wrap({ kind: "wrap", at, in: "transaction", key: "save" }, taken)).toHaveProperty(
      "refused",
    );
  });
});

describe("moving blocks of a route across a transaction", () => {
  const BOTH = `import { Controller, Get } from "@nestjs/common";
import { clientsTable, type Db } from "@repo/db";

@Controller("clients")
export class ClientsController {
  constructor(private readonly db: Db) {}

  @Get()
  async list() {
    await this.db.delete(clientsTable);
    await this.db.transaction(async (tx) => {
      await tx.delete(clientsTable);
      await tx.delete(clientsTable);
    });
    return [];
  }
}
`;
  const flow = () => readFile(PATH, BOTH).flows?.[0]?.outline ?? [];
  const move = (at: number, place: object) => {
    const result = editWorkflow(PATH, BOTH, { kind: "move", at, place } as never);
    return "refused" in result ? { refused: result.refused } : applyChanges(BOTH, result.changes);
  };

  it("refuses a block that would go into the transaction, or out of it, which a drag does not rewrite", () => {
    const outside = flow()[0]!.at.from;
    const transaction = flow()[1] as Extract<OutlineNode, { kind: "transaction" }>;
    const inside = transaction.body[0]!.at.from;
    expect(move(outside, { first: transaction.at.from })).toEqual({
      refused: expect.stringContaining("transaction of the route"),
    });
    expect(move(inside, { after: outside })).toEqual({
      refused: expect.stringContaining("transaction of the route"),
    });
  });

  it("still moves a block inside the same transaction", () => {
    const transaction = flow()[1] as Extract<OutlineNode, { kind: "transaction" }>;
    const [one, two] = transaction.body;
    expect(move(one!.at.from, { after: two!.at.from })).not.toHaveProperty("refused");
  });
});

describe("what a transaction of a route cannot undo, written by hand", () => {
  const written = (
    inside: string,
  ) => `import { Body, Controller, Inject, Post } from "@nestjs/common";
import { clientsTable, type Db } from "@repo/db";
import { Workflows } from "#src/workflows/workflows.module";

@Controller("clients")
export class ClientsController {
  constructor(
    private readonly db: Db,
    @Inject(Workflows) private readonly workflows: Workflows,
  ) {}

  @Post()
  async add(@Body() body: { name: string }) {
    await this.db.transaction(async (tx) => {
${inside}
    });
    return { ok: true };
  }
}
`;
  const codes = (text: string) => readFile(PATH, text).problems.map((problem) => problem.code);

  it("flags a workflow run in it as an error that says to put it after", () => {
    const text = written("      await this.workflows.run(CreateClientWorkflow, body);");
    const problem = readFile(PATH, text).problems.find(
      (one) => one.code === "launch-in-transaction",
    );
    expect(problem).toMatchObject({ severity: "error" });
    expect(JSON.stringify(problem)).toContain("after the transaction");
  });

  it("flags an HTTP call in it, as the transaction of a workflow does", () => {
    const text = written('      await fetch("https://example.com/hook");');
    expect(codes(text)).toContain("http-in-transaction");
  });

  it("says nothing of a transaction that only writes", () => {
    const text = written("      await tx.insert(clientsTable).values({ name: body.name });");
    expect(codes(text)).not.toContain("launch-in-transaction");
    expect(codes(text)).not.toContain("http-in-transaction");
  });
});

describe("a part that is the value of a return (#1920)", () => {
  const text = `import { Body, Controller, Inject, Post } from "@nestjs/common";
import { clientsTable, type Db } from "@repo/db";
import { Workflows } from "#src/workflows/workflows.module";
import { CreateClientWorkflow } from "#src/clients/workflows/create-client.workflow";

@Controller("clients")
export class ClientsController {
  constructor(
    private readonly db: Db,
    @Inject(Workflows) private readonly workflows: Workflows,
  ) {}

  @Post()
  async add(@Body() body: { name: string }) {
    await this.db.delete(clientsTable);
    return await this.workflows.run(CreateClientWorkflow, body);
  }
}
`;
  const launchAt = () =>
    readFile(PATH, text).flows?.[0]?.outline.find((node) => node.kind === "launch")?.at
      .from as number;

  it("is put in a variable, which the route returns, when it is moved", () => {
    const result = editWorkflow(PATH, text, {
      kind: "move",
      at: launchAt(),
      place: { first: "run" },
    });
    expect("changes" in result).toBe(true);
    const written = applyChanges(text, (result as { changes: never[] }).changes);
    expect(written).toMatch(
      /const result = await this\.workflows\.run\(CreateClientWorkflow, body\);\s+await this\.db\.delete\(clientsTable\);\s+return result;/,
    );
  });

  it("numbers the variable when `result` is taken", () => {
    const taken = text.replace(
      "await this.db.delete(clientsTable);",
      "const result = 1;\n    await this.db.delete(clientsTable);",
    );
    const at = readFile(PATH, taken).flows?.[0]?.outline.find((node) => node.kind === "launch")?.at
      .from as number;
    const done = editWorkflow(PATH, taken, { kind: "move", at, place: { first: "run" } });
    expect(done).toHaveProperty("changes");
    const written = applyChanges(taken, (done as { changes: never[] }).changes);
    expect(written).toContain("const result2 = await this.workflows.run");
    expect(written).toContain("return result2;");
  });

  it("puts the whole value in the variable when the part is in a larger expression", () => {
    const either = text.replace(
      "return await this.workflows.run(CreateClientWorkflow, body);",
      "return body.name ? await this.workflows.run(CreateClientWorkflow, body) : null;",
    );
    const at = either.indexOf("this.workflows.run");
    const done = editWorkflow(PATH, either, { kind: "move", at, place: { first: "run" } });
    expect(done).toHaveProperty("changes");
    expect(applyChanges(either, (done as { changes: never[] }).changes)).toContain(
      "const result = body.name ?",
    );
  });

  it("keeps a part of a return that no gesture asks for as it is", () => {
    const result = editWorkflow(PATH, text, {
      kind: "attempts",
      attempts: 1,
      at: launchAt(),
    } as never);
    expect(result).toBeDefined();
    if ("changes" in result)
      expect(applyChanges(text, result.changes)).not.toContain("const result");
  });
});

describe("a transaction that is not the database's", () => {
  it("is not flagged for a workflow run", () => {
    const text = `import { Controller, Inject, Post } from "@nestjs/common";
import { type Db } from "@repo/db";
import { Workflows } from "#src/workflows/workflows.module";

@Controller("clients")
export class ClientsController {
  constructor(
    private readonly db: Db,
    private readonly cache: Cache,
    @Inject(Workflows) private readonly workflows: Workflows,
  ) {}

  @Post()
  async add() {
    await this.cache.transaction(async () => {
      await this.workflows.run(CreateClientWorkflow, {});
    });
    return { ok: true };
  }
}
`;
    expect(readFile(PATH, text).problems.map((problem) => problem.code)).not.toContain(
      "launch-in-transaction",
    );
  });
});
