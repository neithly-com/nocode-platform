import { describe, expect, it, vi } from "vitest";

import type { BranchCommits } from "#src/projects/branches/branch-commits.service";
import type { DraftsService } from "#src/projects/branches/drafts.service";
import { PackagesService } from "#src/projects/packages/packages.service";
import { ExecutorError, type ExecutorClient } from "#src/projects/repository/executor-client";
import { FakeExecutor } from "#src/projects/repository/executor.fixture";
import type { RepositoryService } from "#src/projects/repository/repository.service";

// The packages of a project (ADR 0089, docs/test-plan: npm packages): who may change what, and
// what the commit says.

function setup({ protectedBranch = false } = {}) {
  const executor = new FakeExecutor();
  const saved: { path: string; content: string }[][] = [];
  const held: { path: string; content: string }[] = [];
  const savePackageFiles = vi.fn(
    async (
      _project: string,
      _branch: string,
      files: { path: string; content: string }[],
      _over: unknown,
    ) => {
      saved.push(files);
      return files.map((file) => ({ path: file.path })) as never[];
    },
  );
  const discardPackageDrafts = vi.fn(async () => {});
  const drafts = {
    packageDrafts: vi.fn(async () => held),
    savePackageFiles,
    discardPackageDrafts,
  } as unknown as DraftsService;
  const repositories = { existing: vi.fn(async () => ({})) } as unknown as RepositoryService;
  const branchCommits = {
    refuseProtected: vi.fn(async () => {
      if (protectedBranch) throw new ExecutorError(409, "branch_protected", "protected");
    }),
  } as unknown as BranchCommits;
  const service = new PackagesService(
    repositories,
    executor as unknown as ExecutorClient,
    branchCommits,
    drafts,
  );
  return { service, executor, saved, held, savePackageFiles, discardPackageDrafts };
}

/** A project whose workspace has its branch main. */
async function withMain(executor: FakeExecutor) {
  await executor.createWorkspace("p", { defaultBranch: "main" });
  executor.workspaces.get("p")?.branches.set("main", "a".repeat(40));
}

const body = {
  branch: "main",
  action: "add" as const,
  name: "necord",
  target: "apps/bot",
};

describe("PackagesService", () => {
  it("gives the alias of the manifest to the executor, which changes the package under it (#1788)", async () => {
    const { service, executor } = setup();
    await withMain(executor);
    await service.change("p", { ...body, name: "typescript", alias: "native" }, { admin: false });
    expect(executor.packageChanges[0]).toMatchObject({ name: "typescript", alias: "native" });
  });

  it("saves what the change writes as drafts, and commits nothing", async () => {
    const { service, executor, saved } = setup();
    await withMain(executor);

    const result = await service.change("p", body, { admin: false });

    expect(result.installed).toBe(true);
    expect(saved).toEqual([executor.packageFiles]);
    expect(executor.packageChanges).toMatchObject([{ projectId: "p", name: "necord" }]);
  });

  it("works the change out over the drafts already held", async () => {
    const { service, executor, held } = setup();
    await withMain(executor);
    held.push({ path: "package.json", content: "{}" });

    await service.change("p", body, { admin: false });

    expect(executor.packageChanges[0]?.drafts).toEqual([{ path: "package.json", content: "{}" }]);
  });

  it("saves nothing when the change writes nothing", async () => {
    const { service, executor, savePackageFiles } = setup();
    await withMain(executor);
    executor.packageFiles = [];

    expect(await service.change("p", body, { admin: false })).toEqual({
      drafts: [],
      installed: true,
      restored: false,
    });
    expect(savePackageFiles).not.toHaveBeenCalled();
  });

  it("gives the drafts up when the change brings the files back to the branch's (#2036)", async () => {
    const { service, executor, held, savePackageFiles, discardPackageDrafts } = setup();
    await withMain(executor);
    executor.packageFilesRestored = true;
    for (const file of executor.packageFiles) held.push(file);

    expect(await service.change("p", { ...body, action: "remove" }, { admin: false })).toEqual({
      drafts: [],
      installed: true,
      restored: true,
    });
    expect(discardPackageDrafts).toHaveBeenCalledWith("p", "main");
    expect(savePackageFiles).not.toHaveBeenCalled();
  });

  it("keeps a draft the change did not write, whatever the files say (#2036)", async () => {
    const { service, executor, held, saved, discardPackageDrafts } = setup();
    await withMain(executor);
    executor.packageFilesRestored = true;
    // Another change's manifest is still a draft: it is not among the files of this one.
    held.push({ path: "package.json", content: '{"devDependencies":{"socle":"1.0.0"}}\n' });
    executor.packageFiles = [{ path: "apps/bot/package.json", content: "{}\n" }];

    const result = await service.change("p", { ...body, action: "remove" }, { admin: false });

    expect(result.restored).toBe(false);
    expect(discardPackageDrafts).not.toHaveBeenCalled();
    expect(saved).toEqual([executor.packageFiles]);
  });

  it("lets an admin allow an install script", async () => {
    const { service, executor } = setup();
    await withMain(executor);

    await service.change("p", { ...body, allowScripts: ["necord"] }, { admin: true });

    expect(executor.packageChanges[0]?.allowScripts).toEqual(["necord"]);
  });

  it("refuses an install script allowed by someone who is not an admin, before any command", async () => {
    const { service, executor } = setup();
    await expect(
      service.change("p", { ...body, allowScripts: ["necord"] }, { admin: false }),
    ).rejects.toMatchObject({ response: { problem: "admin_only_scripts" } });
    expect(executor.packageChanges).toEqual([]);
  });

  it("refuses a protected branch", async () => {
    const { service, executor } = setup({ protectedBranch: true });
    await expect(service.change("p", body, { admin: true })).rejects.toBeInstanceOf(ExecutorError);
    expect(executor.packageChanges).toEqual([]);
  });

  it("searches and reads the registry through the executor", async () => {
    const { service, executor } = setup();
    executor.packagesOfRegistry.hits.push({
      name: "necord",
      version: "7.1.2",
      description: null,
      publishedAt: null,
    });
    expect(await service.search("neco")).toEqual({
      hits: [{ name: "necord", version: "7.1.2", description: null, publishedAt: null }],
    });
    await expect(service.details("nope", undefined)).rejects.toBeInstanceOf(ExecutorError);
  });

  it("gives the logo the executor found, and none for a package without one", async () => {
    const { service, executor } = setup();
    executor.logos.set("necord", "data:image/png;base64,AA==");
    expect(await service.logo("necord")).toEqual({ logo: "data:image/png;base64,AA==" });
    expect(await service.logo("no-repo")).toEqual({ logo: null });
  });

  it("relays the downloads of each week, and null when the executor had none", async () => {
    const { service, executor } = setup();
    executor.downloadsOfRegistry.necord = [{ from: "2026-12-01", to: "2026-12-07", downloads: 10 }];
    expect(await service.downloads("necord")).toEqual({
      weeks: [{ from: "2026-12-01", to: "2026-12-07", downloads: 10 }],
    });
    expect(await service.downloads("unknown")).toEqual({ weeks: null });
  });

  it("relays the picture of a collaborator, and null when there is none", async () => {
    const { service, executor } = setup();
    executor.avatars.set("necord/ada", "data:image/png;base64,AAAA");
    expect(await service.avatar("necord", "ada")).toEqual({ avatar: "data:image/png;base64,AAAA" });
    expect(await service.avatar("necord", "nobody")).toEqual({ avatar: null });
  });

  it("asks the executor for the popular packages of the frameworks, nothing else", async () => {
    const { service, executor } = setup();
    executor.popularOfRegistry.push({
      name: "@nestjs/common",
      version: "12.0.1",
      description: null,
      publishedAt: null,
      weeklyDownloads: 27_000_000,
    });
    expect(await service.popular(["nestjs", "react"])).toEqual({
      hits: executor.popularOfRegistry,
    });
    expect(executor.popularAsked).toEqual([["nestjs", "react"]]);
  });
});
