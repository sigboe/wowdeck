/**
 * The timers a module schedules with, so a test can run them by hand
 * instead of waiting on the wall clock.
 */

export interface Clock {
  setTimeout(callback: () => void | Promise<void>, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** The real timers, unref'd: none keeps the engine alive. */
export const systemClock: Clock = {
  setTimeout: (callback, ms) => setTimeout(callback, ms).unref(),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};
