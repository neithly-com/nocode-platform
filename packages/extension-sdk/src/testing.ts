import { RECEIVER, type Receiver } from "./event/emit";
import { contextOf } from "./extension/installed";
import { answerBefore } from "./hook/run-hooks";
import type {
  AuthUser,
  ExtensionEvent,
  ExtensionHook,
  ExtensionProvider,
  ExtensionRoute,
  RouteResult,
  Settings,
} from "./index";
import { userOf } from "./provider/sign-in";
import { RateLimiter } from "./route/rate-limit";
import { routesToMount, runRoute } from "./route/run-route";
import { answersOf } from "./service/answers";
import { type ServiceAnswer, testAnswers } from "./service/service";

/**
 * What the tests of an extension use (ADR 0051): a route or a provider called as an application
 * calls it, its input validated, its access asked, its middleware run, with no server and no
 * framework. Its variables, its settings and its services are those the test gives.
 */

export type TestRequest = {
  body?: unknown;
  query?: unknown;
  params?: unknown;
  headers?: Record<string, string | undefined>;
  /** The address of the caller: what the rate limit counts by. */
  ip?: string;
};

export type TestContext = {
  settings?: Settings;
  /** The variables of the extension, and `API_KEY` for a route of access `key`. */
  env?: Record<string, string | undefined>;
  /** What the application lends, such as `db`. */
  services?: Record<string, unknown>;
  /** The auth providers that tell who calls. */
  providers?: readonly ExtensionProvider[];
  /** Who calls, without a provider: a route of access `user` or a role sees them signed in. */
  user?: AuthUser | null;
  /** The same limiter across calls, to see the rate limit at work. */
  limiter?: RateLimiter;
  /** Filled with the events sent, in order: `const emitted: Emitted[] = []`. */
  emitted?: Emitted[];
  /** Who answers the services in the test: `[email.answer({ send: … })]`, nobody without it. */
  answers?: readonly ServiceAnswer[];
};

/** An event a test has seen sent: the one its file exports, and its content as its schema gives it. */
export type Emitted = { event: ExtensionEvent; content: unknown };

/** The services of a test, with what receives the events in place of the engine. */
function servicesOf({ services, emitted }: Pick<TestContext, "services" | "emitted">) {
  const receive: Receiver = (event, content) => {
    // The engine refuses a content that is not the one the event says: a test sees it too.
    const read: unknown = event.schema.parse(content);
    emitted?.push({ event, content: read });
  };
  return Object.defineProperty({ ...services }, RECEIVER, { value: receive });
}

/** Runs `call` with the answers of a test, and no other. */
function answered<T>({ answers = [], ...context }: Pick<TestContext, Lent>, call: () => T): T {
  const extension = { slug: "test", settings: context.settings ?? {}, answers };
  const services = servicesOf(context);
  return testAnswers.run(
    answersOf([extension], () => services, context.env ?? {}),
    call,
  );
}

/**
 * Runs `call` with `answers` to the services, for what is called by itself in a test, as the `run` of
 * a node: `await withAnswers([email.answer({ send })], () => sendReceipt.run(input, context))`.
 */
export const withAnswers = <T>(answers: readonly ServiceAnswer[], call: () => T): T =>
  answered({ answers }, call);

type Lent = "settings" | "env" | "services" | "emitted" | "answers";

/** A provider that says `user` is who calls, whatever the request. */
const signedIn = (user: AuthUser): ExtensionProvider => ({
  contribution: "provider",
  kind: "auth",
  name: "test",
  authenticate: () => user,
});

/** Answers `request` as an application where only `route` is mounted would. */
export function callRoute(
  route: ExtensionRoute,
  request: TestRequest = {},
  context: TestContext = {},
): Promise<RouteResult> {
  const env = context.env ?? {};
  const extension = {
    slug: "test",
    settings: context.settings ?? {},
    env: Object.keys(env),
    routes: [route],
    providers: [...(context.providers ?? []), ...(context.user ? [signedIn(context.user)] : [])],
  };
  const [mounted] = routesToMount([extension]);
  if (!mounted) {
    return Promise.resolve({ status: 404, body: { message: "Disabled by its settings" } });
  }
  return answered(context, () =>
    runRoute(
      mounted,
      {
        method: route.method,
        path: mounted.path,
        headers: request.headers ?? {},
        ip: request.ip ?? "127.0.0.1",
        body: request.body,
        query: request.query ?? {},
        params: request.params ?? {},
      },
      [extension],
      servicesOf(context),
      context.limiter ?? new RateLimiter(),
      env,
    ),
  );
}

/** What a hook at `api.request@1` answers to a request, none when it lets it go on. */
export function callHook(
  hook: ExtensionHook,
  request: { method?: string; path: string } & Pick<TestRequest, "headers" | "ip">,
  context: Pick<TestContext, Lent> = {},
): Promise<RouteResult | undefined> {
  const env = context.env ?? {};
  return answered(context, () =>
    answerBefore(
      {
        method: request.method ?? "GET",
        path: request.path,
        headers: request.headers ?? {},
        ip: request.ip ?? "127.0.0.1",
      },
      [
        {
          slug: "test",
          settings: context.settings ?? {},
          env: Object.keys(env),
          hooks: [hook],
        },
      ],
      servicesOf(context),
      env,
    ),
  );
}

/** Who `provider` says calls with these headers, or null. */
export function authenticate(
  provider: ExtensionProvider,
  headers: Record<string, string | undefined>,
  context: Pick<TestContext, Lent> = {},
): Promise<AuthUser | null> {
  const env = context.env ?? {};
  const extension = {
    slug: "test",
    settings: context.settings ?? {},
    env: Object.keys(env),
    providers: [provider],
  };
  return answered(context, () =>
    userOf(
      { method: "GET", path: "/", headers, ip: "127.0.0.1" },
      [extension],
      servicesOf(context),
      env,
    ),
  );
}

export { contextOf, RateLimiter };
export * from "./test-extension";
