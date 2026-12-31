import { engine } from "./engineLink";
import { pluginToast, toastError } from "./toast";
import { settingsStore } from "./settings";
import { createAddonSession } from "./addonSession";
import { cardAdopt } from "./cardAdopt";
import { steamUpdates } from "./steamUpdates";

/** The one addon session (addonSession.ts), wired to the engine. */
export const addonSession = createAddonSession({
  rpc: engine.rpc,
  toast: pluginToast,
  toastError,
  autoUpdateOn: () => settingsStore.get().settings.autoUpdate,
  // Update all changes the counts on Steam's game page and home badge too,
  // from either view (#252); read before its progress clears.
  afterUpdateAll: () => steamUpdates.loadSummary(),
  // Find WoW installations brings back a card's shortcut the player removed (#424).
  findCards: () => cardAdopt.findWow(),
});

// The list follows the engine's changes while no panel is mounted, so a
// change made from a modal or by an automatic update is already there.
engine.events.on("addons.changed", ({ addonIds }) => addonSession.addonsChanged(addonIds));
// A card out or back: the pickers, Options and My Addons follow it live.
engine.events.on("installations.changed", ({ installations }) =>
  addonSession.installationsChanged(installations),
);
// Update all's progress, so a QAM closed and reopened mid-run still shows it.
engine.events.on("addons.updateAllProgress", (progress) =>
  addonSession.updateAllProgress(progress),
);
// A check pass any surface started (the Steam page, the daily check): the
// refresh button spins and the list follows what it found (#399).
engine.events.on("addons.checking", (state) => addonSession.checkingChanged(state));
engine.events.on("engine_exited", () => addonSession.engineExited());

/**
 * The active installation's id, for a call made on its behalf (Get Addons,
 * Details), read when the call is made. Empty with none: the engine refuses
 * the call rather than guess one.
 */
export function activeInstallationId(): string {
  return addonSession.get().selectedId ?? "";
}
