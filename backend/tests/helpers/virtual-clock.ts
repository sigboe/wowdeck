/**
 * A clock that only moves when everything else waits for it: `settle` runs
 * some work to its end and jumps straight to each timer as it is the next
 * thing to happen. `now` then says how long the work would have taken.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { Clock } from "../../src/wow/utils/clock";

export class VirtualClock implements Clock {
  now = 0;
  #next = 0;
  readonly #timers = new Map<number, { at: number; callback: () => void | Promise<void> }>();

  setTimeout(callback: () => void | Promise<void>, ms: number): number {
    const id = this.#next++;
    // As real timers do: what runs later still belongs to the check or install that set it.
    this.#timers.set(id, { at: this.now + ms, callback: AsyncLocalStorage.bind(callback) });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.#timers.delete(handle as number);
  }

  async settle<T>(work: Promise<T>): Promise<T> {
    let done = false;
    const mark = () => void (done = true);
    work.then(mark, mark);
    for (;;) {
      // What the last timer set off runs out first; file reads go on with no timer waiting.
      for (let turn = 0; turn < 25 && !done; turn++) await new Promise((resolve) => setImmediate(resolve));
      if (done) return work;
      const [next] = [...this.#timers].sort(([a, x], [b, y]) => x.at - y.at || a - b);
      if (!next) continue;
      this.#timers.delete(next[0]);
      this.now = Math.max(this.now, next[1].at);
      void next[1].callback();
    }
  }
}
