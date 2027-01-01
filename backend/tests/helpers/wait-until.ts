/**
 * Wait until `done` holds, for work that ends with no event to wait on. A
 * count of event loop turns won't do: a thousand take about 5 ms, and on a
 * busy machine a file read hasn't started by then.
 *
 * Gives up after 4 s, inside bun's 5 s for a test, and then just returns:
 * the caller's expect says what never came.
 */
export async function waitUntil(done: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = performance.now() + 4_000;
  while (!(await done()) && performance.now() < deadline) await Bun.sleep(1);
}
