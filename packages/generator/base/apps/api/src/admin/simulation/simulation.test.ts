import { GatewayTimeoutException, NotFoundException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";

import { ExtensionSimulators } from "#src/admin/simulation/extension-simulators";
import { SimulationRegistry, simulationResult } from "#src/admin/simulation/simulation";
import {
  SIMULATION_TIMEOUT_MS,
  SimulationController,
  SimulationGuard,
} from "#src/admin/simulation/simulation.controller";
import type { ApiEnv } from "#src/env";

const env = (values: Partial<ApiEnv>) => values as ApiEnv;
const row = {
  table: "orders",
  count: "exact",
  visible: 128,
  total: 412,
  actions: { read: "yes", create: "no", update: "yes", delete: "depends" },
} as const;

describe("the simulation of an extension", () => {
  it("opens in development and where ADMIN_SIMULATION says, never in production alone", () => {
    const open = (values: Partial<ApiEnv>) => () => new SimulationGuard(env(values)).canActivate();
    expect(open({ NODE_ENV: "development" })()).toBe(true);
    expect(open({ NODE_ENV: "production", ADMIN_SIMULATION: "on" })()).toBe(true);
    expect(open({ NODE_ENV: "production" })).toThrow(NotFoundException);
    expect(open({ NODE_ENV: "development", ADMIN_SIMULATION: "off" })).toThrow(NotFoundException);
  });

  it("gives the input to the simulator of the extension and nothing else back than numbers", async () => {
    const registry = new SimulationRegistry();
    let seen: unknown;
    registry.register("neithly-com--permissions", async (input) => {
      seen = input;
      return { rows: [row] };
    });
    const controller = new SimulationController(registry);
    const answer = await controller.adminSimulate(
      { extension: "neithly-com--permissions" },
      { role: "manager", profiles: ["seller"] },
    );
    expect(answer).toEqual({ rows: [row] });
    expect(seen).toEqual({ role: "manager", profiles: ["seller"], person: undefined });
  });

  it("keeps the cost of a count when the simulator measures it, and cuts anything else in it", () => {
    const cost = { index: "none", ms: 62 } as const;
    expect(simulationResult.parse({ rows: [{ ...row, cost }] }).rows[0]?.cost).toEqual(cost);
    // A row with no cost stays valid: a simulator that does not measure it says nothing of it.
    expect(simulationResult.parse({ rows: [row] }).rows[0]).not.toHaveProperty("cost");
    expect(() =>
      simulationResult.parse({ rows: [{ ...row, cost: { ...cost, sql: "select 1" } }] }),
    ).toThrow(/Unrecognized key/);
  });

  it("keeps what gives each answer and what the role turns down, and cuts anything else", () => {
    const told = { from: { read: "role", update: "seller" }, refused: ["delete"] };
    const kept = simulationResult.parse({ rows: [{ ...row, ...told }] }).rows[0];
    expect(kept).toMatchObject(told);
    expect(() =>
      simulationResult.parse({ rows: [{ ...row, from: { read: "role", sql: "x" } }] }),
    ).toThrow(/Unrecognized key/);
    expect(() => simulationResult.parse({ rows: [{ ...row, refused: ["drop"] }] })).toThrow(
      /Invalid option/,
    );
  });

  it("gives the group to the simulator, and keeps an at-most count with the scope of each action", async () => {
    const registry = new SimulationRegistry();
    let seen: unknown;
    const told = {
      ...row,
      count: "at-most",
      scopes: { read: "own", update: "group" },
    };
    registry.register("x", async (input) => {
      seen = input;
      return { rows: [told] };
    });
    const controller = new SimulationController(registry);
    const answer = await controller.adminSimulate(
      { extension: "x" },
      { role: "user", profiles: [], group: "team-1" },
    );
    expect(seen).toMatchObject({ role: "user", group: "team-1" });
    expect(answer.rows[0]).toMatchObject({
      count: "at-most",
      scopes: { read: "own", update: "group" },
    });
    // A scope is one of the two that narrow: anything else is cut.
    expect(
      simulationResult.safeParse({ rows: [{ ...row, scopes: { read: "all" } }] }).success,
    ).toBe(false);
  });

  it("refuses an extension with no simulator, and a second one for the same extension", async () => {
    const registry = new SimulationRegistry();
    const controller = new SimulationController(registry);
    await expect(
      controller.adminSimulate({ extension: "neithly-com--scope" }, { role: "a", profiles: [] }),
    ).rejects.toThrow(NotFoundException);
    registry.register("x", async () => ({ rows: [] }));
    expect(() => registry.register("x", async () => ({ rows: [] }))).toThrow(/already/);
  });

  it("refuses an answer that holds more than numbers: a row, a value, a column", () => {
    expect(
      simulationResult.safeParse({ rows: [{ ...row, sample: [{ email: "a@b.c" }] }] }).success,
    ).toBe(false);
    expect(simulationResult.safeParse({ rows: [{ ...row, count: "many" }] }).success).toBe(false);
    expect(simulationResult.safeParse({ rows: [row], extra: 1 }).success).toBe(false);
  });

  it("gives up on a simulator that takes too long, and stops its counts", async () => {
    const registry = new SimulationRegistry();
    let stopped = false;
    registry.register("slow", (_input, { signal }) => {
      signal.addEventListener("abort", () => (stopped = true));
      return new Promise(() => {});
    });
    const controller = new SimulationController(registry);
    const result = controller.adminSimulate({ extension: "slow" }, { role: "a", profiles: [] });
    expect(SIMULATION_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
    // The clock is real here: wait for the limit rather than fake it, which AbortSignal ignores.
    await expect(result).rejects.toThrow(GatewayTimeoutException);
    expect(stopped).toBe(true);
  }, 12_000);

  it("registers the extensions that answer at api.simulation@1 and the signal that stops them", async () => {
    const registry = new SimulationRegistry();
    const calls: unknown[] = [];
    const extensions = {
      simulators: () => ["neithly-com--permissions"],
      simulate: async (slug: string, input: unknown) => {
        calls.push([slug, input]);
        return { rows: [row] };
      },
    };
    new ExtensionSimulators(registry, extensions).onModuleInit();
    const controller = new SimulationController(registry);
    const answer = await controller.adminSimulate(
      { extension: "neithly-com--permissions" },
      { role: "r_user", profiles: ["p1"], person: "ada" },
    );
    expect(answer).toEqual({ rows: [row] });
    expect(calls).toMatchObject([
      ["neithly-com--permissions", { role: "r_user", profiles: ["p1"], person: "ada" }],
    ]);
    // A simulator the module registered itself wins, and the clash does not stop the app.
    const taken = new SimulationRegistry();
    const own = async () => ({ rows: [] });
    taken.register("neithly-com--permissions", own);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    new ExtensionSimulators(taken, extensions).onModuleInit();
    expect(taken.get("neithly-com--permissions")).toBe(own);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
    // A runtime older than the point, or no extension at all, registers nothing.
    const bare = new SimulationRegistry();
    new ExtensionSimulators(bare, {}).onModuleInit();
    new ExtensionSimulators(bare, undefined).onModuleInit();
    expect(bare.size).toBe(0);
  });
});
