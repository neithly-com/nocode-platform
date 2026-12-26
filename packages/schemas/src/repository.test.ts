import { describe, expect, it } from "vitest";

import {
  branchNameSchema,
  commitConventionSchema,
  commitTitleProblem,
  createRepositorySchema,
  draftConflicts,
  FIXED_ENVIRONMENTS,
} from "./index";

describe("branchNameSchema", () => {
  it("takes the branch names of a project", () => {
    for (const name of ["main", "dev", "feature/orders-v2", "release_1.2", "a/b/c", "a./b"]) {
      expect(branchNameSchema.parse(name), name).toBe(name);
    }
  });

  it("refuses what git or the executor would refuse", () => {
    for (const name of [
      "",
      "-f",
      "a..b",
      "a.lock",
      "a.lock/b",
      "release.",
      ".a",
      "a/.b",
      "a/-b",
      "a//b",
      "a/",
      "a b",
      "a~1",
      "a^",
      "a:b",
      "@{1}",
      "x".repeat(201),
    ]) {
      expect(branchNameSchema.safeParse(name).success, name).toBe(false);
    }
  });

  it("says why", () => {
    const result = branchNameSchema.safeParse("a.lock/b");
    expect(result.error?.issues[0]?.message).toMatch(/“\.lock”/);
  });
});

describe("createRepositorySchema", () => {
  // Production, protected, followed it too: the editor of the new project was read only, and
  // nothing said why (test of 2026-12-15, L7).
  it("refuses as the main branch one the other environments of a new project follow, and says which", () => {
    const others = FIXED_ENVIRONMENTS.filter((environment) => environment.slug !== "production");
    for (const { branch, name } of others) {
      const result = createRepositorySchema.safeParse({ start: "empty", defaultBranch: branch });
      expect(result.error?.issues, branch).toHaveLength(1);
      expect(result.error?.issues[0]).toMatchObject({ path: ["defaultBranch"] });
      expect(result.error?.issues[0]?.message).toContain(`“${branch}”`);
      expect(result.error?.issues[0]?.message).toContain(name);
    }
    for (const branch of ["main", "trunk", "develop", "dev/main"]) {
      const body = { start: "empty", defaultBranch: branch };
      expect(createRepositorySchema.safeParse(body).success, branch).toBe(true);
    }
  });

  it("says nothing of the branch of a repository that exists, which keeps its own", () => {
    const body = {
      start: "remote",
      defaultBranch: "dev",
      remote: { url: "https://github.com/equipe/boutique.git" },
    };
    expect(createRepositorySchema.safeParse(body).success).toBe(true);
  });
});

describe("the convention of the titles of commits (ADR 0020)", () => {
  const conventional = { kind: "conventional" } as const;

  it("takes a Conventional Commits title, its scope and its ! optional, its body free", () => {
    for (const message of [
      "feat: prévenir le client",
      "fix(commandes): un total faux",
      "refactor(api)!: renomme les routes\n\nBREAKING CHANGE: /orders devient /commandes",
      "  docs: le README  ",
    ]) {
      expect(commitTitleProblem(message, conventional), message).toBeUndefined();
    }
  });

  it("refuses a title that is not one, in a sentence that shows one", () => {
    for (const message of ["Met à jour le README", "Feat: x", "feat:x", "feat(): x", "feat x"]) {
      expect(commitTitleProblem(message, conventional), message).toContain("Conventional Commits");
    }
  });

  it("holds the title to the regular expression of the project, its first line only", () => {
    const pattern = { kind: "pattern", pattern: "^\\[[A-Z]+-\\d+\\] " } as const;
    expect(commitTitleProblem("[SHOP-12] Met à jour\nfeat: x", pattern)).toBeUndefined();
    expect(commitTitleProblem("feat: x\n[SHOP-12] Met à jour", pattern)).toContain(pattern.pattern);
    expect(commitTitleProblem("n'importe quoi", { kind: "none" })).toBeUndefined();
  });

  it("refuses a regular expression that does not read, and keeps the spaces of one that does", () => {
    expect(commitConventionSchema.safeParse({ kind: "pattern", pattern: "(" }).success).toBe(false);
    expect(commitConventionSchema.safeParse({ kind: "pattern", pattern: "" }).success).toBe(false);
    expect(commitConventionSchema.parse({ kind: "pattern", pattern: "^x " })).toEqual({
      kind: "pattern",
      pattern: "^x ",
    });
  });
});

describe("draftConflicts", () => {
  it("finds the marks of a merge, those of a draft merged while the tool spoke French too", () => {
    const between = "\nmine\n=======\ntheirs\n";
    expect(draftConflicts(`<<<<<<< Your draft${between}>>>>>>> The repository\n`)).toBe(true);
    expect(draftConflicts(`<<<<<<< Votre brouillon${between}>>>>>>> Le dépôt\n`)).toBe(true);
    expect(draftConflicts("mine\n")).toBe(false);
  });

  it("finds the marks of an update of an extension, which names its two sides (#1462)", () => {
    const text = "<<<<<<< Today\nmine\n=======\ntheirs\n>>>>>>> Update of Basic Auth 1.2.0\n";
    expect(draftConflicts(text)).toBe(true);
    // A line that only looks like the start of a mark is not one.
    expect(draftConflicts("<<<<<<< Today\nmine\n")).toBe(false);
  });
});
