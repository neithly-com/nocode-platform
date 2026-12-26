import { NotFoundException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";

import { ExtensionSimulationService } from "#src/projects/branches/extension-simulation.service";

const row = {
  table: "orders",
  count: "exact",
  visible: 128,
  total: 412,
  actions: { read: "yes", create: "no", update: "yes", delete: "depends" },
} as const;
const SCREEN = { body: [{ type: "tabs", tabs: [{ body: [{ type: "simulate" }] }] }] };

function service({
  screens = [{ extension: "perm", screen: SCREEN }] as { extension: string; screen: unknown }[],
  features = ["meta", "simulate"],
  answer = { rows: [row] } as unknown,
  drafts = [] as string[],
} = {}) {
  const simulate = vi.fn(async () => answer);
  const subject = new ExtensionSimulationService(
    { of: async () => ({ screens }) } as never,
    { list: async () => ({ drafts: drafts.map((path) => ({ path, kind: "changed" })) }) } as never,
    {
      devEnvironmentId: async () => "env",
      deployed: async () => [
        { type: "api", target: async () => ({ url: "http://dev", key: "k" }) },
      ],
    } as never,
    { meta: async () => ({ features }), simulate } as never,
  );
  return { subject, simulate };
}

const body = { branch: "dev", extension: "perm", role: "manager", profiles: ["seller"] };

describe("the simulation of an extension", () => {
  it("asks the app of Dev, for who is simulated, and gives the rows back", async () => {
    const { subject, simulate } = service({
      drafts: ["packages/perm/data/permissions.json", "packages/other/data/x.json"],
    });
    expect(await subject.simulate("p", body)).toEqual({
      rules: "running",
      draftChanges: 1,
      tooLong: false,
      rows: [row],
    });
    expect(simulate).toHaveBeenCalledWith(
      expect.anything(),
      "perm",
      { role: "manager", profiles: ["seller"] },
      expect.anything(),
    );
  });

  it("gives the group to the app of Dev when one is chosen, and the scope of an action back", async () => {
    const told = { ...row, count: "at-most", scopes: { read: "own", update: "group" } } as const;
    const { subject, simulate } = service({ answer: { rows: [told] } });
    expect(await subject.simulate("p", { ...body, group: "team-1" })).toMatchObject({
      rows: [{ count: "at-most", scopes: { read: "own", update: "group" } }],
    });
    expect(simulate).toHaveBeenCalledWith(
      expect.anything(),
      "perm",
      { role: "manager", profiles: ["seller"], group: "team-1" },
      expect.anything(),
    );
  });

  it("refuses an extension that is not drawn, or whose screens hold no simulation", async () => {
    await expect(service({ screens: [] }).subject.simulate("p", body)).rejects.toMatchObject({
      response: expect.anything(),
    });
    await expect(
      service({
        screens: [{ extension: "perm", screen: { body: [{ type: "text" }] } }],
      }).subject.simulate("p", body),
    ).rejects.toBeDefined();
  });

  it("says so when no app of Dev has a simulator, and when the app stopped counting", async () => {
    await expect(service({ features: ["meta"] }).subject.simulate("p", body)).rejects.toBeDefined();
    expect(await service({ answer: "too-long" }).subject.simulate("p", body)).toMatchObject({
      tooLong: true,
      rows: [],
    });
  });

  it("tries the next app of Dev when the first one has no simulator for this extension", async () => {
    const simulate = vi
      .fn()
      .mockRejectedValueOnce(new NotFoundException("No simulator"))
      .mockResolvedValueOnce({ rows: [row] });
    const subject = new ExtensionSimulationService(
      { of: async () => ({ screens: [{ extension: "perm", screen: SCREEN }] }) } as never,
      { list: async () => ({ drafts: [] }) } as never,
      {
        devEnvironmentId: async () => "env",
        deployed: async () => [
          { type: "api", target: async () => ({ url: "http://a", key: "k" }) },
          { type: "api", target: async () => ({ url: "http://b", key: "k" }) },
        ],
      } as never,
      { meta: async () => ({ features: ["simulate"] }), simulate } as never,
    );
    expect((await subject.simulate("p", body)).rows).toEqual([row]);
    expect(simulate).toHaveBeenCalledTimes(2);
  });
});
