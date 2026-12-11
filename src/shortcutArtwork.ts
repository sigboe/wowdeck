/**
 * Install WoW's shortcut artwork (#410, #411): once the shortcut's branding
 * is settled, its grid, wide grid, hero, logo and icon get the images of
 * the chosen artwork set (ArtworkCatalogue.ts). The engine downloads each
 * image (install.artwork) and this module hands it to Steam. Steam refuses
 * the icon in SetCustomArtworkForApp, so the engine saves it in the
 * shortcut owner's Steam grid folder (install.icon, ADR 0024) and Steam's
 * SetShortcutIcon takes its path.
 * Every Steam client call for the artwork sits behind this module.
 *
 * There are no backup sets: a slot whose image fails, or that Steam
 * refuses, keeps Steam's default, and the other slots are still set. A
 * failed slot never fails the run.
 */

import {
  CUSTOM_ARTWORK_SLOTS,
  type ArtworkSlot,
  type CustomArtworkSlot,
  type Settled,
  type ShortcutBranding,
} from "../backend/src/api/contracts";
import { engine } from "./engineLink";
import type { Rpc } from "./services/envelope";

/** The part of `SteamClient.Apps` that sets a shortcut's library art. */
export interface ArtworkApps {
  SetCustomArtworkForApp(
    appId: number,
    base64: string,
    format: string,
    assetType: number,
  ): Promise<unknown>;
  /** Optional: without it the shortcut keeps Steam's default icon. */
  SetShortcutIcon?(appId: number, path: string): void;
}

/**
 * Steam's asset type for each slot. LIVE on kaptan (spike #366,
 * 2026-12-01): 0 wrote `<appid>p.png` (the grid), 1 `_hero`, 2 `_logo`,
 * 3 `<appid>.png` (the wide grid); 4, the icon, was rejected.
 */
const ASSET_TYPE: Readonly<Record<CustomArtworkSlot, number>> = {
  grid: 0,
  hero: 1,
  logo: 2,
  wideGrid: 3,
};

/** What became of a slot: the chosen set's image is set, or Steam's default stays. */
export type SlotOutcome = "set" | "default";
export type FilledSlots = Record<ArtworkSlot, SlotOutcome>;

export interface ShortcutArtworkDeps {
  /** Steam's client API, or undefined when this Steam build lacks it. */
  apps(): ArtworkApps | undefined;
  rpc: Rpc;
  wait(ms: number): Promise<void>;
}

/**
 * DEVICE (kaptan, spike #366): Steam writes `shortcuts.vdf` about 50 ms
 * after a setter. 20 reads 250 ms apart give it about 5 s, as the
 * shortcut's own read-back does (battleNetShortcut).
 */
const READ_BACK_INTERVAL_MS = 250;
const READ_BACK_ATTEMPTS = 20;

/** Whether Steam's answer says it refused: an `{ result }` other than 1 (k_EResultOK). */
function refused(answer: unknown): boolean {
  if (typeof answer !== "object" || answer === null || !("result" in answer)) return false;
  return (answer as { result: unknown }).result !== 1;
}

/**
 * The engine's answer for `what` (a slot's artwork, or the icon); null,
 * after a warning, when it failed or never came. Never throws.
 */
async function fromEngine<T>(what: string, call: () => Promise<Settled<T>>): Promise<T | null> {
  try {
    const { result, error } = await call();
    if (!error && result) return result;
    console.warn(`wowdeck: no ${what} for the shortcut (${error?.code ?? "no answer"})`);
  } catch {
    console.warn(`wowdeck: no ${what} for the shortcut (engine call failed)`);
  }
  return null;
}

export function createShortcutArtwork({ apps, rpc, wait }: ShortcutArtworkDeps) {
  /** One slot: the engine's image, then Steam. Never throws. */
  async function fillSlot(
    steam: ArtworkApps,
    appId: number,
    branding: ShortcutBranding,
    slot: CustomArtworkSlot,
  ): Promise<SlotOutcome> {
    const downloaded = await fromEngine(`${slot} artwork`, () =>
      rpc("install.artwork", { branding, slot }),
    );
    if (!downloaded) return "default";
    const { image } = downloaded;
    try {
      const answer = await steam.SetCustomArtworkForApp(
        appId,
        image.base64,
        image.format,
        ASSET_TYPE[slot],
      );
      if (!refused(answer)) return "set";
    } catch {
      // Steam rejects with `{ result }` (spike #366); either way the default stays.
    }
    console.warn(`wowdeck: Steam refused the shortcut's ${slot} artwork`);
    return "default";
  }

  /** The icon file `shortcuts.vdf` holds for `appId`; null when the read failed. */
  async function savedIcon(appId: number): Promise<string | null> {
    try {
      return (await rpc("install.shortcut", { appId })).shortcut?.icon ?? null;
    } catch {
      return null;
    }
  }

  /**
   * The icon: the engine saves it (install.icon), Steam takes its path, and
   * it counts as set once `shortcuts.vdf` holds that path. Never throws.
   */
  async function fillIcon(
    setIcon: NonNullable<ArtworkApps["SetShortcutIcon"]>,
    appId: number,
    branding: ShortcutBranding,
  ): Promise<SlotOutcome> {
    const saved = await fromEngine("icon", () => rpc("install.icon", { appId, branding }));
    if (!saved) return "default";
    const { path } = saved;
    try {
      setIcon(appId, path);
    } catch {
      console.warn("wowdeck: Steam refused the shortcut's icon");
      return "default";
    }
    for (let attempt = 0; attempt < READ_BACK_ATTEMPTS; attempt++) {
      if (attempt > 0) await wait(READ_BACK_INTERVAL_MS);
      if ((await savedIcon(appId)) === path) return "set";
    }
    console.warn("wowdeck: Steam never saved the shortcut's icon");
    return "default";
  }

  return {
    /**
     * Set the art of `branding`'s set on shortcut `appId`, one slot after
     * another (an image can be several MB), the icon last. Says what each
     * slot got.
     */
    async fill(appId: number, branding: ShortcutBranding): Promise<FilledSlots> {
      const steam = apps();
      const filled = {} as FilledSlots;
      for (const slot of CUSTOM_ARTWORK_SLOTS) {
        filled[slot] = steam ? await fillSlot(steam, appId, branding, slot) : "default";
      }
      const setIcon = steam?.SetShortcutIcon?.bind(steam);
      filled.icon = setIcon ? await fillIcon(setIcon, appId, branding) : "default";
      return filled;
    },
  };
}

/**
 * G13: `SetCustomArtworkForApp(appid, base64, format, assetType)` is
 * Steam's own (`@decky/ui` types it). LIVE on kaptan (spike #366,
 * 2026-12-01): it resolved for asset types 0 to 3 and wrote the files to
 * `userdata/<id>/config/grid`, and they survived a Steam restart. Missing:
 * the shortcut keeps Steam's default art.
 *
 * G13: `SetShortcutIcon(appid, path)` is Steam's own too (`@decky/ui`
 * types it, returning nothing). LIVE on kaptan (spike #366): Steam saved
 * the path in the shortcut's `icon` in `shortcuts.vdf`. Missing: the
 * shortcut keeps Steam's default icon.
 */
function steamArtworkApps(): ArtworkApps | undefined {
  const apps = window.SteamClient?.Apps as Partial<ArtworkApps> | undefined;
  return typeof apps?.SetCustomArtworkForApp === "function" ? (apps as ArtworkApps) : undefined;
}

export const shortcutArtwork = createShortcutArtwork({
  apps: steamArtworkApps,
  rpc: engine.rpc,
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
});
