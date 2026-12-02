import type { Addon, OperationResult, ReleaseChannel, SearchResult } from "./types";
import type { rpcVia } from "./services/envelope";
import { isUndoRollback, providerLabel } from "./addonRow";
import { CHANNEL_LABEL } from "./releaseChannel";
import { cleanupNote, followUpNote, RECOVERY_NOTE, updateAllToast } from "./text";

export interface AddonActionDeps {
  rpc: ReturnType<typeof rpcVia>;
  toast(title: string, body?: string): void;
  toastError(title: string, e: unknown): void;
  /** Automatic updates are on (WF-02): a rollback then says the addon is paused. */
  autoUpdateOn(): boolean;
  /** The active installation, where Get Addons installs and Update all runs. */
  installationId(): string;
  setUpdatingAll(scope: "installation" | "all" | null): void;
  /** An action starts (on that addon's row: it shows busy); the list may change until it settles. */
  begin(addonId?: string): void;
  /**
   * The action ended, with what it changed in the list. The row stays busy
   * until that change is on screen; a list read it waits for resolves this.
   */
  settled(change: ListChange, addonId?: string): Promise<void> | void;
  /** Refresh other views of the result while Update all still shows progress. */
  afterUpdateAll?(): Promise<void>;
}

/**
 * What an action changed in the addon list: the addon the engine returned
 * (only that row changed), "reload" when folders came or went (an install,
 * an update, a removal; only a list read sees them), or null for nothing.
 */
export type ListChange = Addon | "reload" | null;

/**
 * The addon actions of My Addons and Get Addons: each runs the engine call
 * and the toast, then says what it changed in the list (the session applies
 * it and runs the row's busy flag). Confirmations and menus stay in the view.
 */
export function createAddonActions(deps: AddonActionDeps) {
  const { rpc, toast, toastError } = deps;

  /**
   * Run one addon's action with its row busy. A refused or failed call
   * toasts `failure` ("Couldn't <verb> <name>", C01) with the engine's own
   * text, such as why an unavailable installation's addons can't change.
   */
  const withBusy = async (id: string, failure: string, fn: () => Promise<ListChange>) => {
    deps.begin(id);
    // A rejected call leaves the list unknown: read it again.
    let change: ListChange = "reload";
    try {
      change = await fn();
    } catch (e) {
      toastError(failure, e);
    } finally {
      await deps.settled(change, id);
    }
  };

  /** A failed operation changes at most the addon's own flags (not on its provider). */
  const afterInstall = (after: Addon, operation: OperationResult): ListChange =>
    operation.status === "failed" ? after : "reload";

  return {
    /**
     * Install a Get Addons result (the one install path, backlog U-13). The
     * result has no addon id yet, so the row keeps its own spinner.
     */
    install: async (result: SearchResult, channel?: ReleaseChannel) => {
      deps.begin();
      let change: ListChange = "reload";
      const installationId = deps.installationId();
      try {
        const { operation } = await rpc("addons.install", {
          installationId,
          providerId: result.providerId,
          externalId: result.externalId,
          channel,
        });
        if (operation.status === "failed") {
          toastError(`Couldn't install ${result.name}`, operation.error ?? "");
          change = null;
          return;
        }
        toast(
          `Installed ${result.name}`,
          cleanupNote(channel ? `${CHANNEL_LABEL[channel]} release` : "", operation),
        );
        const missing = operation.missingRequiredDependencies ?? [];
        if (missing.length) {
          // Say names (C05): the engine's own when it named every failed
          // dependency (#110), else looked up from the provider ids, or none.
          const failed = (operation.followUps ?? []).filter((o) => o.status === "failed");
          const named = failed.map((o) => o.addonName).filter((n): n is string => !!n);
          const names =
            named.length === missing.length
              ? named
              : await rpc("addons.lookup", {
                  installationId,
                  providerId: result.providerId,
                  externalIds: missing,
                })
                  .then(({ addons }) => addons.map((a) => a.name))
                  .catch(() => [] as string[]);
          // Get Addons can't help while the installation needs recovery.
          const next = failed.some((o) => o.recoveryRequired)
            ? RECOVERY_NOTE
            : "Install it from Get Addons.";
          toast(
            `${result.name} may not work`,
            names.length
              ? `It needs ${names.join(", ")}, which couldn't be installed. ${next}`
              : `It needs another addon that couldn't be installed. ${next}`,
          );
        }
      } catch (e) {
        toastError(`Couldn't install ${result.name}`, e);
      } finally {
        await deps.settled(change);
      }
    },

    update: (addon: Addon) =>
      withBusy(addon.id, `Couldn't update ${addon.name}`, async () => {
        const { addon: after, operation } = await rpc("addons.update", { addonId: addon.id });
        if (operation.status === "failed") {
          toastError(`Couldn't update ${addon.name}`, operation.error ?? "");
        } else if (operation.status === "current") {
          toast(`${addon.name} is up to date`);
        } else {
          toast(
            `Updated ${addon.name}`,
            cleanupNote(after.version ? `Version ${after.version}` : "", operation),
          );
        }
        return operation.status === "current" ? after : afterInstall(after, operation);
      }),

    reinstall: (addon: Addon) =>
      withBusy(addon.id, `Couldn't reinstall ${addon.name}`, async () => {
        const { addon: after, operation } = await rpc("addons.reinstall", { addonId: addon.id });
        if (operation.status === "failed") {
          toastError(`Couldn't reinstall ${addon.name}`, operation.error ?? "");
        } else {
          toast(`Reinstalled ${addon.name}`, cleanupNote("", operation));
        }
        return afterInstall(after, operation);
      }),

    /**
     * Follow another release channel (WF-03): installs that channel's latest
     * release at once, also when it is older (back to Stable); owner's
     * acceptance condition, 2026-10-16. On failure the old channel stays.
     */
    setChannel: (addon: Addon, channel: ReleaseChannel) =>
      withBusy(addon.id, `Couldn't switch ${addon.name} to ${CHANNEL_LABEL[channel]}`, async () => {
        const { addon: after, operation } = await rpc("addons.setChannel", {
          addonId: addon.id,
          channel,
        });
        const label = CHANNEL_LABEL[channel];
        if (operation.status === "failed") {
          toastError(`Couldn't switch ${addon.name} to ${label}`, operation.error ?? "");
        } else {
          toast(
            `Switched ${addon.name} to ${label}`,
            cleanupNote(after.version ? `Version ${after.version} installed` : "", operation),
          );
        }
        return afterInstall(after, operation);
      }),

    rollback: (addon: Addon) =>
      withBusy(addon.id, `Couldn't roll back ${addon.name}`, async () => {
        // Before the API call: the addon still shows the kept version (S15).
        const undoing = isUndoRollback(addon);
        const { addon: after, operation } = await rpc("addons.rollback", { addonId: addon.id });
        if (operation.status === "failed") {
          toastError(`Couldn't roll back ${addon.name}`, operation.error ?? "");
          return after;
        }
        if (undoing) {
          toast(`Returned ${addon.name} to ${after.version ?? "the newer version"}`);
          return "reload";
        }
        const paused =
          deps.autoUpdateOn() && after.autoUpdatePaused
            ? "Automatic updates are paused for it."
            : "";
        const undo = after.previousVersion
          ? `You can return to ${after.previousVersion} from its menu.`
          : "";
        toast(
          `Rolled back ${addon.name} to ${after.version ?? "the previous version"}`,
          [paused, undo].filter(Boolean).join(" "),
        );
        return "reload";
      }),

    setAutoUpdatePaused: (addon: Addon, paused: boolean) =>
      withBusy(
        addon.id,
        `Couldn't ${paused ? "pause" : "resume"} automatic updates for ${addon.name}`,
        async () => {
          const { addon: after } = await rpc("addons.setAutoUpdatePaused", {
            addonId: addon.id,
            paused,
          });
          toast(paused ? "Automatic updates paused" : "Automatic updates resumed", addon.name);
          return after;
        },
      ),

    setIgnored: (addon: Addon, ignored: boolean) =>
      withBusy(
        addon.id,
        `Couldn't ${ignored ? "ignore" : "stop ignoring"} ${addon.name}`,
        async () => {
          const { addon: after } = await rpc("addons.setIgnored", { addonId: addon.id, ignored });
          return after;
        },
      ),

    /**
     * Install the source picked in Find online source / Change source: an
     * unmanaged folder becomes managed (WF-23; the engine keeps the files it
     * replaces as the previous version), a managed addon moves to that
     * source (WF-12).
     */
    useSource: (addon: Addon, source: SearchResult) =>
      withBusy(addon.id, `Couldn't install ${source.name}`, async () => {
        const target = { providerId: source.providerId, externalId: source.externalId };
        const adopting = !addon.providerId;
        const { addon: after, operation } = adopting
          ? await rpc("addons.adopt", {
              installationId: addon.installationId,
              folderName: addon.folderName,
              ...target,
            })
          : await rpc("addons.changeSource", { addonId: addon.id, ...target });
        if (operation.status === "failed") {
          toastError(`Couldn't install ${source.name}`, operation.error ?? "");
          // An unmanaged folder has no record to return; nothing changed.
          return adopting ? null : after;
        }
        toast(
          `${after.name} now updates from ${providerLabel(source.providerId)}`,
          cleanupNote(
            adopting && after.previousVersion
              ? `Your files are kept: Roll back returns to ${after.previousVersion}.`
              : "",
            operation,
          ),
        );
        return "reload";
      }),

    /** After the view's confirmation: `removeLibraries` is the user's answer about `addon.leavesUnneeded` (ADR 0008). */
    remove: (addon: Addon, removeLibraries: boolean) =>
      withBusy(addon.id, `Couldn't remove ${addon.name}`, async () => {
        const { operation } = addon.providerId
          ? await rpc("addons.remove", { addonId: addon.id, removeLibraries })
          : await rpc("addons.removeUnmanaged", {
              installationId: addon.installationId,
              folderName: addon.folderName,
            });
        if (operation.status === "failed") {
          toastError(`Couldn't remove ${addon.name}`, operation.error ?? "");
        } else {
          toast(`Removed ${addon.name}`, cleanupNote(followUpNote(operation), operation));
        }
        // Libraries the user chose go with it, and other rows' Needed by changes.
        return "reload";
      }),

    /** This installation, or every one (WF-13: ≡ on the same button, no extra press for the usual case). */
    updateAll: async (scope: "installation" | "all") => {
      deps.begin();
      deps.setUpdatingAll(scope);
      try {
        const { operations } = await rpc(
          "addons.updateAll",
          scope === "all" ? { allInstallations: true } : { installationId: deps.installationId() },
        );
        toast(...updateAllToast(operations));
      } catch (e) {
        toastError("Couldn't update addons", e);
      } finally {
        // The bar stays until the updated list is on screen.
        try {
          await deps.settled("reload");
          await deps.afterUpdateAll?.();
        } finally {
          deps.setUpdatingAll(null);
        }
      }
    },
  };
}

export type AddonActions = ReturnType<typeof createAddonActions>;
