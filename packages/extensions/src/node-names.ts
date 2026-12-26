/**
 * The names a workflow calls the nodes of an extension by (ADR 0068): `hash-password.node.ts` of
 * `neithly-com--basic-auth` is `BasicAuth.hashPassword`; and its events (ADR 0097). The only place that makes them: the
 * readers take them from the `src/extensions.ts` the tool writes.
 */

import { eventName } from "./event-files";

export const camel = (text: string) =>
  text.replace(/[^A-Za-z0-9]+(.)?/g, (_, next: string | undefined) => (next ?? "").toUpperCase());

/** A name code can hold: none starts with a digit. */
export const safe = (name: string) => (/^\d/.test(name) ? `_${name}` : name);

/** The name of a node in the lists of the tool: its file without its folder and suffix. */
export const nodeName = (file: string) =>
  file.slice(file.lastIndexOf("/") + 1).replace(/\.node\.ts$/, "");

/** The function of a node: `hashPassword`. */
export const nodeFunction = (file: string) => safe(camel(nodeName(file)));

/**
 * The names of JavaScript and of Node an extension could take, and the type the written file
 * imports (`InstalledExtension`). Written here rather than asked of
 * `globalThis`: a name a later version adds would rename the object, and break the code that has it.
 */
const TAKEN = new Set(
  (
    "AbortController AbortSignal AggregateError Array ArrayBuffer Atomics BigInt " +
    "BigInt64Array BigUint64Array Blob Boolean BroadcastChannel Buffer " +
    "ByteLengthQueuingStrategy CloseEvent CompressionStream CountQueuingStrategy Crypto " +
    "CryptoKey CustomEvent DOMException DataView Date DecompressionStream Error EvalError " +
    "Event EventSource EventTarget File FinalizationRegistry Float16Array Float32Array " +
    "Float64Array FormData Function Headers Infinity InstalledExtension Int16Array " +
    "Int32Array Int8Array Intl Iterator JSON Map Math MessageChannel MessageEvent " +
    "MessagePort NaN Navigator Number Object Performance PerformanceEntry PerformanceMark " +
    "PerformanceMeasure PerformanceObserver PerformanceObserverEntryList " +
    "PerformanceResourceTiming Promise Proxy RangeError ReadableByteStreamController " +
    "ReadableStream ReadableStreamBYOBReader ReadableStreamBYOBRequest " +
    "ReadableStreamDefaultController ReadableStreamDefaultReader ReferenceError Reflect " +
    "RegExp Request Response Set SharedArrayBuffer Storage String SubtleCrypto Symbol " +
    "SyntaxError Temporal TextDecoder TextDecoderStream TextEncoder TextEncoderStream " +
    "TransformStream TransformStreamDefaultController TypeError URIError URL URLSearchParams " +
    "Uint16Array Uint32Array Uint8Array Uint8ClampedArray WeakMap WeakRef WeakSet " +
    "WebAssembly WebSocket Worker WritableStream WritableStreamDefaultController " +
    "WritableStreamDefaultWriter"
  ).split(" "),
);

/**
 * The object of an extension, from its key: `BasicAuth`. A name JavaScript has already (`Date`)
 * takes a suffix: importing it would hide the other from the whole file.
 */
export function nodesObject(key: string) {
  const id = key.split("--").at(-1)!;
  const name = camel(id);
  const object = safe(name.charAt(0).toUpperCase() + name.slice(1));
  return TAKEN.has(object) ? `${object}Extension` : object;
}

/** What the code of an application calls an event of an extension: `stripePaymentReceivedEvent`. */
export const eventConstant = (key: string, file: string) =>
  safe(camel(`${key.split("--").at(-1)!}-${eventName(file)}-event`));
