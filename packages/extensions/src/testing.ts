import { expect } from "vitest";

/** How many times larger the second text is. The square of it is far from it, on any machine. */
const LARGER = 8;

/** The shortest of three runs, in milliseconds: the least held up by what else the machine does. */
function shortest(work: () => void) {
  const times = Array.from({ length: 3 }, () => {
    const start = performance.now();
    work();
    return performance.now() - start;
  });
  return Math.min(...times);
}

/**
 * Checks that the time of `read` follows the size of what it reads, and not its square: compared
 * with itself on a text 8 times smaller, since a limit in milliseconds tells of the machine. Under
 * 100 ms, there is nothing to say.
 */
export function expectLinear(
  size: number,
  textOf: (size: number) => string,
  read: (text: string) => void,
) {
  const [small, large] = [textOf(size / LARGER), textOf(size)];
  const before = shortest(() => read(small));
  expect(shortest(() => read(large))).toBeLessThan(Math.max(100, before * LARGER * 4));
}
