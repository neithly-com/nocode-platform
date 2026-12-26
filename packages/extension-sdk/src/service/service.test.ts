import { inspect } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { ai, email, error, files, notify, route } from "../index";
import { callRoute, withAnswers } from "../testing";
import { allowedIn, answersOf } from "./answers";
import { lendAnswers, service, type ServiceAnswer } from "./service";

const lendAnswer = (...answers: ServiceAnswer[]) =>
  lendAnswers(
    answersOf(
      [{ slug: "acme--smtp", settings: { from: "shop@example.com" }, answers }],
      () => ({ db: "the database" }),
      {},
    ),
    ALLOWED,
  );
afterEach(() => lendAnswers(new Map()));

/** The keys of two extensions the project lets keep files, and send e-mails for the first. */
const ALLOWED = allowedIn([
  { slug: "acme--stripe", settings: {}, allows: ["files", "email"] },
  { slug: "acme--shop", settings: {}, allows: ["files"] },
]);

const mail = { to: "ada@example.com", subject: "Your receipt", text: "Thank you." };

describe("a service", () => {
  it("reaches who answers, with the settings of theirs and the database", async () => {
    const send = vi.fn(async () => ({ id: "kept for nobody" }));
    lendAnswer(email.answer({ send }));

    expect(await email.send(mail)).toBeUndefined();
    expect(send).toHaveBeenCalledWith(
      mail,
      expect.objectContaining({ settings: { from: "shop@example.com" }, db: "the database" }),
    );
  });

  it("says that nobody answers, in place of a success", async () => {
    expect(email.available).toBe(false);
    for (const [call, who] of [
      [() => email.send(mail), "No one sends e-mails"],
      [() => notify.send({ to: "1", text: "Hi" }), "No one sends notifications"],
      [() => files.read("a.txt"), "No one keeps files"],
      [() => ai.ask("Why?"), "No one gives a model of AI"],
    ] as const) {
      await expect(call()).rejects.toMatchObject({
        status: 503,
        code: "service_missing",
        message: expect.stringMatching(
          new RegExp(`^${who} .*Choose who does in Project settings, Services\\.$`),
        ),
      });
    }
  });

  it("lets an extension do without", () => {
    lendAnswer(email.answer({ send: () => {} }));
    expect(email.available).toBe(true);
    expect(notify.available).toBe(false);
  });

  it("is refused to an extension the project did not agree to", async () => {
    const send = vi.fn();
    lendAnswer(email.answer({ send }), notify.answer({ send }), ai.answer({ ask: send }));
    await email.of("acme--stripe").send(mail);
    expect(send).toHaveBeenCalledTimes(1);

    expect(email.of("acme--stripe").available).toBe(true);
    expect(email.of("acme--shop").available).toBe(false);
    for (const [call, who] of [
      [() => email.of("acme--shop").send(mail), "acme--shop may not use the service email"],
      [() => notify.of("acme--shop").send({ to: "1", text: "Hi" }), "acme--shop"],
      [() => ai.of("acme--stripe").ask("Why?"), "acme--stripe may not use the service ai"],
      // One the list of the project does not have.
      [() => files.of("acme--gone").read("a.txt"), "acme--gone may not use the service files"],
    ] as const) {
      await expect(call()).rejects.toMatchObject({
        status: 503,
        code: "service_not_allowed",
        message: expect.stringContaining(who),
      });
    }
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("gives back the error of who answers", async () => {
    lendAnswer(
      email.answer({
        send: () => {
          throw new Error("SMTP refused the sender");
        },
      }),
    );
    await expect(email.send(mail)).rejects.toThrow("SMTP refused the sender");
  });

  it("keeps nothing of what was sent in that error", async () => {
    const send = ({ to, text }: { to: string; text?: string | undefined }) => {
      const said = new Error(`550 <${to}> refused: ${JSON.stringify(text)}`, { cause: { text } });
      throw Object.assign(said, { code: "EENVELOPE", config: { data: { to, text } } });
    };
    lendAnswer(email.answer({ send }), notify.answer({ send }));

    for (const failed of [
      email.send(mail),
      notify.send({ to: mail.to, text: "Your code is\n402917" }),
    ]) {
      const thrown: unknown = await failed.catch((reason: unknown) => reason);
      expect(thrown).toMatchObject({
        message: '550 <[redacted]> refused: "[redacted]"',
        code: "EENVELOPE",
        stack: expect.stringContaining("service.test.ts"),
      });
      expect(inspect(thrown)).not.toMatch(/ada@|Thank you|402917/);
    }
  });

  it("gives an error worded for who calls as it was written", async () => {
    const full = error(429, "Too many e-mails today", { code: "quota" });
    lendAnswer(email.answer({ send: () => Promise.reject(full) }));
    await expect(email.send(mail)).rejects.toBe(full);
  });

  it.each([
    ["an address that is not one", { ...mail, to: "ada" }],
    ["a subject that adds a header", { ...mail, subject: "Hi\r\nBcc: eve@example.com" }],
    ["no text", { ...mail, text: "" }],
  ])("refuses %s before who answers sees it", async (_, wrong) => {
    const send = vi.fn();
    lendAnswer(email.answer({ send }));
    await expect(email.send(wrong)).rejects.toThrow(/^E-mails, send: the input is not valid/);
    expect(send).not.toHaveBeenCalled();
  });

  it("answers a 503 to who called a route that needs it", async () => {
    const send = route.post("/send", { access: "public" }, async () => {
      await email.send(mail);
      return { sent: true };
    });
    expect(await callRoute(send)).toMatchObject({ status: 503, body: { code: "service_missing" } });

    const sent: string[] = [];
    const answer = email.answer({ send: ({ to }) => void sent.push(to) });
    expect(await callRoute(send, {}, { answers: [answer] })).toMatchObject({ status: 200 });
    expect(sent).toEqual(["ada@example.com"]);
  });

  it("answers what a test calls by itself, for that call only", async () => {
    const answers = [ai.answer({ ask: () => "Ada" })];
    expect(await withAnswers(answers, () => ai.ask("Who?"))).toBe("Ada");
    expect(ai.available).toBe(false);
  });

  it("keeps the answers of two tests that run together apart", async () => {
    const ask = route.get("/ask", { access: "public" }, async () => ({
      said: await ai.ask("Who?"),
    }));
    const as = (name: string, wait: number) =>
      ai.answer({
        ask: async () => {
          await new Promise((done) => setTimeout(done, wait));
          return name;
        },
      });
    const [first, second] = await Promise.all([
      callRoute(ask, {}, { answers: [as("first", 10)] }),
      callRoute(ask, {}, { answers: [as("second", 0)] }),
    ]);
    expect([first.body, second.body]).toEqual([{ said: "first" }, { said: "second" }]);
  });
});

describe("a service made by its description", () => {
  const payment = () =>
    service("Payment", {
      charge: { input: { amount: z.number() }, output: { id: z.string() } },
    });

  it("is not another one of the same name", async () => {
    const [acme, other] = [payment(), payment()];
    lendAnswer(acme.answer({ charge: ({ amount }) => ({ id: `acme-${amount}` }) }));
    expect(await acme.charge({ amount: 42 })).toEqual({ id: "acme-42" });
    expect(other.available).toBe(false);
    await expect(other.charge({ amount: 42 })).rejects.toThrow(
      /^No one answers Payment in this project\. /,
    );
  });
});

describe("files", () => {
  const own = (extension: string) => files.of(extension);
  const kept = new Map<string, Uint8Array>();
  const memory = files.answer({
    save: ({ path, content }) => void kept.set(path, content),
    read: ({ path }) => kept.get(path) ?? null,
    link: ({ path, seconds }) => `https://files.example.com/${path}?for=${seconds}`,
    remove: ({ path }) => kept.delete(path),
  });
  afterEach(() => kept.clear());

  it("keeps the files of each extension apart", async () => {
    lendAnswer(memory);
    await own("acme--stripe").save("logo.txt", "Stripe");
    await own("acme--shop").save("logo.txt", "Shop");

    expect([...kept.keys()]).toEqual(["acme--stripe/logo.txt", "acme--shop/logo.txt"]);
    expect(new TextDecoder().decode(await own("acme--stripe").read("logo.txt"))).toBe("Stripe");
    await own("acme--shop").remove("logo.txt");
    await expect(own("acme--shop").read("logo.txt")).rejects.toMatchObject({
      status: 404,
      code: "file_missing",
    });
  });

  it.each([
    "../acme--shop/logo.txt",
    "/etc/passwd",
    "a/../../b",
    "a//b",
    "a\\..\\b",
    "./a",
    "%2E%2e/a",
    "",
  ])("never leaves its folder: %j", async (path) => {
    lendAnswer(memory);
    const stripe = own("acme--stripe");
    await expect(stripe.save(path, "x")).rejects.toThrow(/with no \.\. in it/);
    await expect(stripe.read(path)).rejects.toThrow(/with no \.\. in it/);
    await expect(stripe.link(path)).rejects.toThrow(/with no \.\. in it/);
    await expect(stripe.remove(path)).rejects.toThrow(/with no \.\. in it/);
  });

  it("opens a file for a time, a week at most", async () => {
    lendAnswer(memory);
    expect(await files.link("a.pdf")).toBe("https://files.example.com/a.pdf?for=3600");
    expect(await files.link("a.pdf", { expires: "7d" })).toContain("for=604800");
    for (const expires of ["8d", "0m", "01h", "1w"]) {
      await expect(files.link("a.pdf", { expires: expires as "1h" })).rejects.toThrow(RangeError);
    }
  });

  it("refuses a link that is not an address of the web", async () => {
    const { functions } = memory;
    lendAnswer({ ...memory, functions: { ...functions, link: async () => "file:///etc/passwd" } });
    await expect(files.link("a.pdf")).rejects.toThrow(/^Files, link: who answers gave back/);
  });
});

describe("ai", () => {
  it("gives a text, or the fields that were asked for", async () => {
    const ask = vi.fn(({ output }: { output?: unknown }) =>
      output ? { topic: "delivery", more: "left out" } : "It is late.",
    );
    lendAnswer(ai.answer({ ask }));

    expect(await ai.ask("What is it about?")).toBe("It is late.");
    expect(
      await ai.ask("What is it about?", {
        context: { ticket: "Where is it?" },
        output: { topic: z.string() },
      }),
    ).toEqual({ topic: "delivery" });
    expect(ask).toHaveBeenLastCalledWith(
      {
        question: "What is it about?",
        context: { ticket: "Where is it?" },
        output: expect.objectContaining({
          type: "object",
          properties: { topic: { type: "string" } },
          required: ["topic"],
        }),
      },
      expect.anything(),
    );
  });

  it("refuses a reply that is not what was asked for, without saying what it was", async () => {
    lendAnswer(ai.answer({ ask: () => ({ topic: 4, secret: "hidden" }) }));
    await expect(ai.ask("What is it about?", { output: { topic: z.string() } })).rejects.toThrow(
      /^The reply to ai\.ask is not what was asked for: topic$/,
    );
  });
});

/** What does not compile: `typecheck` fails on a line that does. */
export const refused = [
  // @ts-expect-error -- an e-mail without its subject
  () => email.send({ to: "ada@example.com", text: "Hi" }),
  // @ts-expect-error -- a time that is not one
  () => files.link("a.pdf", { expires: "soon" }),
  // @ts-expect-error -- a field the question did not ask for
  async () => (await ai.ask("Why?", { output: { topic: z.string() } })).reason,
  // @ts-expect-error -- who answers files has to answer all four functions
  () => files.answer({ save: () => {} }),
  // @ts-expect-error -- a field the notification does not have
  () => notify.answer({ send: ({ phone }) => phone }),
  // @ts-expect-error -- a name a service keeps for itself
  () => service("Post", { answer: { input: { to: z.string() }, output: z.string() } }),
];
