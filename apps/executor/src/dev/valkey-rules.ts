/**
 * What a project's Dev may do in Valkey: everything on the keys and channels of its prefix, and
 * nothing that reaches past them (KEYS, FLUSHALL, CONFIG…, the `dangerous` commands), but for
 * what its queues ask when they connect.
 */
export function valkeyRules(name: string, password: string) {
  return [
    "reset",
    "on",
    `>${password}`,
    `~${name}:*`,
    `&${name}:*`,
    "+@all",
    "-@dangerous",
    "+info",
    "+client|setname",
    "+client|getname",
    "+client|id",
  ];
}

/**
 * What the tests of a project may do in Valkey: what its Dev may, and the two things the tests of
 * a generated project's queues do more. They write under prefixes of their own, `<name>-tests-…`,
 * and they list keys, whose names SCAN tells any user already. `tests-…`, which any project's
 * tests reach, is that of projects whose code was not updated since.
 */
export function testingRules(name: string, password: string) {
  return [
    ...valkeyRules(name, password),
    `~${name}-tests-*`,
    `&${name}-tests-*`,
    "~tests-*",
    "&tests-*",
    "+keys",
  ];
}
