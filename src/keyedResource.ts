import type { Clock } from "./clock";

/** What a view shows for one key: never another key's data. */
export interface ResourceSnapshot<T> {
  /** The last successful answer, kept through later failures. */
  readonly data: T | null;
  /** Why the newest settled read failed; only a later success clears it. */
  readonly error: string | null;
  /** An explicit read (first load, Retry, after an action) is running. */
  readonly loading: boolean;
}

/**
 * One engine read per key (an installation id), kept at module scope so it
 * survives the panel and modal teardown every modal causes (guide G4).
 *
 * Freshness rules every caller goes through, mounted or not:
 * - newest request wins; an older answer never replaces a newer one;
 * - `forget` drops a key's state, and answers already on their way are ignored;
 * - `put` records an answer the caller already holds (a write's reply) as the
 *   newest one, so reads still on their way are ignored;
 * - each key with viewers has one poll loop, however many viewers; the loop
 *   stops when the last viewer leaves, and the next first viewer revalidates
 *   (unless `revalidateOnReturn` is false: then only a stale or empty key);
 * - `invalidate` reads only viewed keys; the rest wait, stale, for a viewer;
 * - a failed read keeps the last data beside the error.
 */
export interface KeyedResource<T> {
  /** The key's snapshot: the same object until it changes. A null key is always empty. */
  get(key: string | null): ResourceSnapshot<T>;
  /** Become a viewer of `key`. Returns the unsubscribe. A null key subscribes to nothing. */
  subscribe(key: string | null, listener: () => void): () => void;
  /** Read now, showing `loading` (Retry, after an action). Resolves when this read settles. */
  refresh(key: string): Promise<void>;
  /**
   * What is known for the keys `affects` picks (every key without it) may be
   * out of date: older answers are ignored, viewed keys read again, and an
   * unviewed key is marked stale and read only once someone views it.
   */
  invalidate(affects?: (key: string) => boolean): void;
  /** Record `data` as the key's newest answer; reads still on their way are ignored. */
  put(key: string, data: T): void;
  /** Drop a key's state. A viewer that is still there starts again empty. */
  forget(key: string): void;
  /** Drop every key not in `keys` (an installation went away). */
  retainOnly(keys: readonly string[]): void;
}

export interface KeyedResourceOptions<T> {
  read(key: string): Promise<T>;
  /** Viewer-facing text for a failed read. */
  errorText(error: unknown): string;
  clock: Clock;
  /** How often a viewed key reads again; without it a key reads on first view and on `refresh` or `invalidate` only. */
  pollMs?: number;
  /**
   * False: a viewer returning to a key with data reads again only when the
   * key was invalidated meanwhile. For data whose changes always come with
   * an event that invalidates it, so a return has nothing new to find.
   * Default true.
   */
  revalidateOnReturn?: boolean;
  /** Taken when a read is sent and handed to `onData` with its answer, to order it against other state. */
  stamp?(): number;
  /** Called with each answer that is applied (stale answers are not), with the read's `stamp`. */
  onData?(key: string, data: T, stamp: number): void;
}

const EMPTY: ResourceSnapshot<never> = Object.freeze({ data: null, error: null, loading: false });

interface Entry<T> {
  snapshot: ResourceSnapshot<T>;
  /** Id of the newest request; answers carrying another id are stale. */
  latest: number;
  inFlight: Set<number>;
  /** Explicit requests still running; `loading` is true while any is. */
  explicit: Set<number>;
  /** Invalidated with no read since: a read still in flight answers too old. */
  stale: boolean;
  listeners: Set<() => void>;
  timer: unknown;
}

export function createKeyedResource<T>(options: KeyedResourceOptions<T>): KeyedResource<T> {
  const entries = new Map<string, Entry<T>>();
  let nextRequest = 1;

  const entryFor = (key: string): Entry<T> => {
    let entry = entries.get(key);
    if (!entry) {
      entry = {
        snapshot: EMPTY,
        latest: 0,
        inFlight: new Set(),
        explicit: new Set(),
        stale: false,
        listeners: new Set(),
        timer: null,
      };
      entries.set(key, entry);
    }
    return entry;
  };

  const update = (entry: Entry<T>, changes: Partial<ResourceSnapshot<T>>) => {
    const next = { ...entry.snapshot, ...changes };
    const prev = entry.snapshot;
    if (next.data === prev.data && next.error === prev.error && next.loading === prev.loading) {
      return;
    }
    entry.snapshot = next;
    entry.listeners.forEach((l) => l());
  };

  const read = async (key: string, explicit: boolean): Promise<void> => {
    const entry = entryFor(key);
    const id = nextRequest++;
    entry.latest = id;
    entry.stale = false;
    entry.inFlight.add(id);
    if (explicit) {
      entry.explicit.add(id);
      update(entry, { loading: true }); // the error stays until a read succeeds
    }
    const current = () => entries.get(key) === entry && entry.latest === id;
    const stamp = options.stamp?.() ?? 0;
    try {
      const data = await options.read(key);
      if (current()) {
        update(entry, { data, error: null });
        options.onData?.(key, data, stamp);
      }
    } catch (e) {
      if (current()) {
        update(entry, { error: options.errorText(e) });
      }
    } finally {
      entry.inFlight.delete(id);
      // Whoever superseded this request, it no longer holds `loading` up.
      if (entry.explicit.delete(id)) {
        update(entry, { loading: entry.explicit.size > 0 });
      }
    }
  };

  /** No read is out, or the ones out started before an invalidation. */
  const needsRead = (entry: Entry<T>) => !entry.inFlight.has(entry.latest) || entry.stale;

  const poll = (key: string) => {
    if (needsRead(entryFor(key))) {
      void read(key, false);
    }
  };

  const forget = (key: string) => {
    const entry = entries.get(key);
    if (!entry) {
      return;
    }
    entries.delete(key);
    if (entry.listeners.size > 0) {
      // Still viewed: start again empty, keeping its viewers and poll loop,
      // and read it again. Without a poll nothing else would (DEVICE kaptan
      // 2026-12-05: a second Install WoW opened over the first stayed on
      // "Checking for Battle.net…").
      const fresh = entryFor(key);
      fresh.listeners = entry.listeners;
      fresh.timer = entry.timer;
      entry.listeners.forEach((l) => l());
      void read(key, true);
    }
  };

  return {
    get: (key) => (key === null ? EMPTY : (entries.get(key)?.snapshot ?? EMPTY)),
    subscribe(key, listener) {
      if (key === null) {
        return () => {};
      }
      const entry = entryFor(key);
      entry.listeners.add(listener);
      if (entry.listeners.size === 1) {
        if (options.pollMs) {
          entry.timer = options.clock.setInterval(() => poll(key), options.pollMs);
        }
        // Returning to a key revalidates it; the first load shows as loading.
        const returning = entry.snapshot.data !== null && !entry.stale;
        if (needsRead(entry) && (options.revalidateOnReturn !== false || !returning)) {
          void read(key, entry.snapshot.data === null);
        }
      }
      return () => {
        if (
          entry.listeners.delete(listener) &&
          entry.listeners.size === 0 &&
          entry.timer !== null
        ) {
          options.clock.clearInterval(entry.timer);
          entry.timer = null;
        }
      };
    },
    refresh: (key) => read(key, true),
    invalidate(affects = () => true) {
      for (const [key, entry] of entries) {
        if (!affects(key)) {
          continue;
        }
        entry.latest = nextRequest++;
        entry.stale = true;
        if (entry.listeners.size > 0) {
          void read(key, true);
        }
      }
    },
    put(key, data) {
      const entry = entryFor(key);
      entry.latest = nextRequest++;
      entry.stale = false;
      // A write supersedes reads, including their loading state. Their eventual
      // completion must neither block polling nor keep the action looking busy.
      entry.explicit.clear();
      update(entry, { data, error: null, loading: false });
    },
    forget,
    retainOnly(keys) {
      for (const key of [...entries.keys()]) {
        if (!keys.includes(key)) {
          forget(key);
        }
      }
    },
  };
}
