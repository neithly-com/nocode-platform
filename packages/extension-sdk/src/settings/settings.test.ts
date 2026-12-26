import { describe, expect, it } from "vitest";

import { defineExtension } from "../extension/define-extension";
import { contextOf, type InstalledExtension } from "../extension/installed";
import { SettingError } from "./read-settings";
import { setting } from "./setting";
import { choice, generated, number, text, toggle } from "./settings";

describe("the settings written by their names", () => {
  it("make what setting.… makes, with the variable of their name", () => {
    const { settings } = defineExtension({
      id: "neithly-com/basic-auth",
      name: "Basic Auth",
      version: "1.0.0",
      settings: {
        registration: toggle("Sign up", { default: true }),
        hashing: choice("Hashing", ["scrypt", "argon2"]),
        tokenTtl: number("Lifetime", { default: 3600 }),
        sender: text("Sender"),
        secret: generated("Key"),
        old: setting.number({ env: "KEPT_AS_IT_IS" }),
      },
    });

    const label = (name: string) => ({ en: name, fr: name });
    expect(settings).toEqual({
      registration: { type: "boolean", default: true, label: label("Sign up") },
      hashing: { type: "choice", options: ["scrypt", "argon2"], label: label("Hashing") },
      tokenTtl: {
        type: "number",
        default: 3600,
        env: "BASIC_AUTH_TOKEN_TTL",
        label: label("Lifetime"),
      },
      sender: { type: "string", env: "BASIC_AUTH_SENDER", label: label("Sender") },
      secret: { type: "secret", generate: 32, env: "BASIC_AUTH_SECRET", label: label("Key") },
      old: { type: "number", env: "KEPT_AS_IT_IS" },
    });
  });
});

describe("the settings of an extension kept in a variable", () => {
  const extension: InstalledExtension = {
    slug: "ada--auth",
    settings: { registration: true },
    variables: {
      ttl: { env: "TTL", type: "number", default: 3600 },
      secret: { env: "SECRET", type: "secret", length: 8 },
    },
  };
  const read = (environment: Record<string, string>) =>
    contextOf(extension, {}, environment).settings;

  it("are read with their type, beside those chosen at install", () => {
    expect(read({ TTL: "60", SECRET: "12345678" })).toEqual({
      registration: true,
      ttl: 60,
      secret: "12345678",
    });
  });

  it("take their default when the variable is missing or empty", () => {
    expect(read({}).ttl).toBe(3600);
    expect(read({ TTL: "" }).ttl).toBe(3600);
  });

  it("fail only what reads one that is missing or wrong, without its value", () => {
    const settings = read({ TTL: "soon", SECRET: "short" });

    expect(settings.registration).toBe(true);
    expect(() => settings.ttl).toThrow(new SettingError("TTL is not a number"));
    expect(() => settings.secret).toThrow(new SettingError("SECRET is shorter than 8 characters"));
    expect(() => read({}).secret).toThrow(new SettingError("SECRET is missing"));
  });
});
