/**
 * Install WoW's shortcut artwork (#410): once the shortcut's branding is
 * settled, its grid, wide grid, hero and logo get the images of the chosen
 * artwork set (ArtworkCatalogue.ts). The engine downloads each image
 * (install.artwork) and this module hands it to Steam. Every Steam client
 * call for the artwork sits behind this module.
 *
 * There are no backup sets: a slot whose image fails, or that Steam
 * refuses, keeps Steam's default, and the other slots are still set. A
 * failed slot never fails the run. The icon is #411's.
 */

import {
  CUSTOM_ARTWORK_SLOTS,
  type CustomArtworkSlot,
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
export type FilledSlots = Record<CustomArtworkSlot, SlotOutcome>;

export interface ShortcutArtworkDeps {
  /** Steam's client API, or undefined when this Steam build lacks it. */
  apps(): ArtworkApps | undefined;
  rpc: Rpc;
}

/** Whether Steam's answer says it refused: an `{ result }` other than 1 (k_EResultOK). */
function refused(answer: unknown): boolean {
  if (typeof answer !== "object" || answer === null || !("result" in answer)) return false;
  return (answer as { result: unknown }).result !== 1;
}

export function createShortcutArtwork({ apps, rpc }: ShortcutArtworkDeps) {
  /** One slot: the engine's image, then Steam. Never throws. */
  async function fillSlot(
    steam: ArtworkApps,
    appId: number,
    branding: ShortcutBranding,
    slot: CustomArtworkSlot,
  ): Promise<SlotOutcome> {
    let image;
    try {
      const { result, error } = await rpc("install.artwork", { branding, slot });
      if (error || !result) {
        console.warn(
          `wowdeck: no ${slot} artwork for the shortcut (${error?.code ?? "no answer"})`,
        );
        return "default";
      }
      image = result.image;
    } catch {
      console.warn(`wowdeck: no ${slot} artwork for the shortcut (engine call failed)`);
      return "default";
    }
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

  return {
    /**
     * Set the art of `branding`'s set on shortcut `appId`, one slot after
     * another (an image can be several MB). Says what each slot got.
     */
    async fill(appId: number, branding: ShortcutBranding): Promise<FilledSlots> {
      const steam = apps();
      const filled = {} as FilledSlots;
      for (const slot of CUSTOM_ARTWORK_SLOTS) {
        filled[slot] = steam ? await fillSlot(steam, appId, branding, slot) : "default";
      }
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
 */
function steamArtworkApps(): ArtworkApps | undefined {
  const apps = window.SteamClient?.Apps as Partial<ArtworkApps> | undefined;
  return typeof apps?.SetCustomArtworkForApp === "function" ? (apps as ArtworkApps) : undefined;
}

export const shortcutArtwork = createShortcutArtwork({ apps: steamArtworkApps, rpc: engine.rpc });
