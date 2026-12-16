import { lstatSync, readdirSync, watch } from "../fs/disk";
import { basename, dirname, join } from "node:path";
import type { WowInstallation } from "../models";
import { detectGameRunning, type GameRunning } from "../wtf/GameProcessGuard";
import { LEDGER_SAVED_FILE } from "./Ledger";
import { safePath } from "./SavedVariables";
import { systemClock, type Clock } from "../utils/clock";

const SAVE_QUIET_MS = 300;
const GAME_POLL_MS = 5_000;


type WatchDirectory = (
  path: string,
  onChange: (name: string | null) => void,
  onError: () => void,
) => { close(): void };

const watchDirectory: WatchDirectory = (path, onChange, onError) => {
  const watcher = watch(path, { persistent: false }, (_event, name) => onChange(name));
  watcher.on("error", onError);
  return watcher;
};

export interface LedgerWatchOptions {
  clock?: Clock;
  watchDirectory?: WatchDirectory;
  gameRunning?: () => Promise<GameRunning>;
  /**
   * Whether the installation's folder can be reached now (GLOSSARY:
   * Unavailable installation), asked before each look at its tree: an
   * unreachable one, such as a dead mount, is never read. Always, unless
   * the engine says otherwise.
   */
  reachable?: () => Promise<boolean>;
}

function isDirectory(path: string): boolean {
  try { return lstatSync(path).isDirectory(); } catch { return false; }
}

function directoryIdentity(path: string): string | null {
  try {
    const stat = lstatSync(path, { bigint: true });
    return stat.isDirectory() ? `${stat.dev}:${stat.ino}` : null;
  } catch { return null; }
}

/** What a saved-file watch looks for, and how long a save must settle. */
export interface SavedFileWatch {
  /** Whether a file name in an account's SavedVariables folder is one to watch. */
  files: (name: string) => boolean;
  /** How long the folder must stay quiet after a change before `changed` runs. */
  quietMs: number;
  /** The `component` of the watch's log lines. */
  component: string;
}

/** The TradeSkillMaster Ledger's watch: its saved file, 300 ms after the last change. */
const LEDGER_WATCH: SavedFileWatch = {
  files: (name) => name === LEDGER_SAVED_FILE,
  quietMs: SAVE_QUIET_MS,
  component: "ledger-watch",
};

/** Watch one active installation until its selection or the engine session ends. */
export function watchLedger(installation: WowInstallation, changed: () => void, options: LedgerWatchOptions = {}): () => void {
  return watchSavedFiles(installation, changed, LEDGER_WATCH, options);
}

/**
 * Watch an installation's saved files (every WoW account's SavedVariables
 * folder) until closed: `changed` runs once a save settles, when the game
 * starts or stops, and when the folder comes back after it couldn't be
 * reached. Shared by the TradeSkillMaster Ledger and ForeverWowCraft.
 */
export function watchSavedFiles(
  { location }: WowInstallation,
  changed: () => void,
  { files, quietMs, component }: SavedFileWatch,
  {
    clock = systemClock,
    watchDirectory: subscribe = watchDirectory,
    gameRunning = detectGameRunning,
    reachable = async () => true,
  }: LedgerWatchOptions = {},
): () => void {
  const watchFailed = (reason: string) => console.error(JSON.stringify({ component, reason }));
  const watchers = new Map<string, { identity: string; subscription: ReturnType<WatchDirectory> }>();
  let retryTree = false;
  let closed = false;
  let debounce: unknown;
  let processPoll: unknown;
  let treeChanged = false;
  let wasRunning: boolean | undefined;

  function saved(rebind: boolean): void {
    treeChanged ||= rebind;
    if (debounce !== undefined) clock.clearTimeout(debounce);
    debounce = clock.setTimeout(() => {
      debounce = undefined;
      if (treeChanged) {
        treeChanged = false;
        bindTree();
      }
      changed();
    }, quietMs);
  }

  function closeWatchers(): void {
    for (const { subscription } of watchers.values()) subscription.close();
    watchers.clear();
  }

  // Watch directories so a temp-file rename cannot leave a watch attached
  // to an old inode. Listen to each parent before enumerating its children,
  // so a new account or an entire WTF tree is noticed on the first save.
  function bindTree(): void {
    closeWatchers();
    retryTree = false;
    const listen = (dir: string, affects: (name: string) => boolean, rebind = true) => {
      const identity = directoryIdentity(dir);
      if (identity === null) return false;
      try {
        const watcher = subscribe(
          dir,
          (name) => {
            if (watchers.get(dir)?.subscription === watcher && (name === null || affects(name))) {
              saved(rebind);
            }
          },
          () => {
            if (watchers.get(dir)?.subscription === watcher) {
              retryTree = true;
              watchers.delete(dir);
              watcher.close();
              watchFailed("watch-lost");
            }
          },
        );
        watchers.set(dir, { identity, subscription: watcher });
      } catch {
        retryTree = true;
        watchFailed("watch-unavailable");
      }
      return true;
    };

    const parent = dirname(location);
    if (!safePath(parent) || !listen(parent, (name) => name === basename(location))) {
      retryTree = true;
      return;
    }
    if (!listen(location, (name) => name === "WTF")) return;
    const wtf = join(location, "WTF");
    if (!listen(wtf, (name) => name === "Account")) return;
    const root = join(wtf, "Account");
    const accounts = new Set<string>();
    if (!listen(root, (name) => name !== "SavedVariables" &&
      (accounts.has(name) || isDirectory(join(root, name))))) return;
    try {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name === "SavedVariables") continue;
        accounts.add(entry.name);
        const account = join(root, entry.name);
        if (listen(account, (name) => name === "SavedVariables")) {
          listen(join(account, "SavedVariables"), files, false);
        }
      }
    } catch {
      // WoW or a settings restore can replace the tree during enumeration.
      retryTree = true;
    }
  }

  // A directory watch follows its original inode. Mounts and replacements
  // above that directory can leave it attached without a notification.
  function recoverTree(): boolean {
    const previous = new Map([...watchers].map(([path, { identity }]) => [path, identity]));
    if (!retryTree && [...previous].every(([path, identity]) => directoryIdentity(path) === identity)) {
      return false;
    }
    bindTree();
    return previous.size !== watchers.size ||
      [...watchers].some(([path, { identity }]) => previous.get(path) !== identity);
  }

  /**
   * While the folder can't be reached, its watches close and its tree
   * waits, unread; the first look after it's back binds it again.
   */
  function leaveTree(): boolean {
    retryTree = true;
    if (watchers.size === 0) return false;
    closeWatchers();
    return true;
  }

  /** `first`: the first look binds the tree, then checks it as every later look does. */
  async function pollGame(first = false): Promise<void> {
    let running: boolean;
    try {
      running = (await gameRunning()) === "running";
    } catch {
      running = false;
      watchFailed("process-check-failed");
    }
    const reached = await reachable().catch(() => false);
    if (closed) return;
    if (first && reached) bindTree();
    const recovered = reached ? recoverTree() : leaveTree();
    // The RPC can read a different state while this first check is pending.
    const moved = wasRunning !== running;
    wasRunning = running;
    processPoll = clock.setTimeout(() => pollGame(), GAME_POLL_MS);
    // A save already queued will read the game state along with the records.
    if ((moved || recovered) && debounce === undefined) changed();
  }

  // The game check starts at once: a Ledger read may wait on its first answer.
  void pollGame(true);
  return () => {
    closed = true;
    closeWatchers();
    if (debounce !== undefined) clock.clearTimeout(debounce);
    if (processPoll !== undefined) clock.clearTimeout(processPoll);
  };
}
