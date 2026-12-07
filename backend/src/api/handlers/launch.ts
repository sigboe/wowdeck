import type { HandlerTable } from "../../bridge/jsonl";
import type { HandlerDeps } from "./deps";

export function launchHandlers({ launch, store, cards }: Pick<HandlerDeps, "launch" | "store" | "cards">) {
  /** The adopted card shortcut `appId` belongs to while it is getting ready, by name; null otherwise. */
  const gettingReadyOf = (appId: number) => {
    const card = cards.gettingReady().find((ready) => ready.appId === appId);
    return card ? { name: card.name } : null;
  };
  return {
    // Only the shortcut's launch target: My Addons' installation stays as it is.
    "launch.select": async ({ appId, targetId }) => ({
      target: await launch.select(appId, targetId, (target) => {
        store.updateSettings({ steamLaunchTargets: { ...store.settings.steamLaunchTargets, [appId]: target.id } });
      }),
    }),
    "launch.state": async ({ appId }) => {
      // An adopted card getting ready: Play names it and starts nothing until Proton is done.
      const gettingReady = gettingReadyOf(appId);
      if (gettingReady) return { state: null, gettingReady };
      const state = await launch.state(appId);
      // A card's shortcut resolves no launch state while its card is out.
      const cardOut = state ? null : await launch.cardOut(appId);
      return cardOut ? { state, cardOut } : { state };
    },
    "launch.start": async ({ appId, canStartSteam, steamEntryRunning }) =>
      gettingReadyOf(appId) ? { state: null } : launch.start(appId, canStartSteam, steamEntryRunning),
    "launch.steamRefused": async ({ attemptId }) => launch.steamRefused(attemptId),
    "launch.icon": async ({ appId, targetId }) => ({ icon: (await launch.icon(appId, targetId)) ?? null }),
  } satisfies Partial<HandlerTable>;
}
