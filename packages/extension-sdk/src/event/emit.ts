import type { z } from "zod";

import type { ExtensionEvent } from "./event";

/**
 * Sends an event of the extension: `await emit(paymentReceived, { orderId, amount })`. Done once the
 * event is recorded, and it throws when it could not be: send it last in a route, so that a caller
 * told of the failure calls again.
 */
export type Emit = <S extends z.ZodType>(
  event: ExtensionEvent<S>,
  content: z.input<S>,
) => Promise<void>;

/** What carries an event: the engine of the application, by the name it knows the event under. */
export type Sender = (event: string, content: unknown) => Promise<unknown>;

/** Hidden on the services of a test: what receives the events in place of the engine. */
export const RECEIVER = Symbol.for("nocode.extension-events");
export type Receiver = (event: ExtensionEvent, content: unknown) => void;

let engine: Sender | undefined;

/** The engine lent as the application starts (`./workflow`), as the services are to the nodes. */
export function lendSender(sender: Sender | undefined) {
  engine = sender;
}

/** The name the engine knows an event of an extension under: `acme--stripe.payment-received`. */
export const eventKey = (extension: string, name: string) => `${extension}.${name}`;

/** The `emit` of an extension, which sends its own events only (ADR 0097). */
export function emitterOf(
  extension: { slug: string; events?: Readonly<Record<string, ExtensionEvent>> },
  services: Record<string, unknown>,
): Emit {
  return async (event, content) => {
    const receive = (services as { [RECEIVER]?: Receiver })[RECEIVER];
    if (receive) return receive(event, content);
    // Found by the object its author exported: neither the file nor a test repeats its name.
    const name = Object.entries(extension.events ?? {}).find(([, own]) => own === event)?.[0];
    if (name === undefined) {
      throw new Error(
        `${extension.slug} sends an event it does not have (${event.name.en}): export it by default from a *.event.ts of the extension`,
      );
    }
    if (!engine) {
      throw new Error(
        `${extension.slug} sends ${name}, and the application has no workflow engine`,
      );
    }
    await engine(eventKey(extension.slug, name), content);
  };
}
