/**
 * Install WoW's artwork download: the images of a branding's artwork set,
 * from the full-size files the catalogue pins on `cdn2.steamgriddb.com`
 * (ArtworkCatalogue.ts). The CDN serves its files to anyone, so no
 * SteamGridDB API key is used.
 *
 * Only a catalogue URL is ever fetched: the caller names a branding, a set
 * and a slot, never a URL. What comes back is checked to be an image of the
 * type the catalogue pins, by its magic bytes. It is data and is never run
 * (AGENTS.md rule 6).
 *
 * install.artwork (#410) hands a grid, wide grid, hero or logo to the
 * frontend for Steam's `SetCustomArtworkForApp` and keeps nothing on disk.
 * install.icon (#411) saves the icon instead, because Steam's
 * `SetShortcutIcon` takes a file that stays there. It goes in the grid
 * folder of the one Steam user who has the shortcut (ADR 0024): Steam can
 * always read its own folder, and WoWDeck's data folder may sit where
 * Steam's container can't see it.
 */

import { join } from "node:path";
import {
  CUSTOM_ARTWORK_SLOTS,
  type ArtworkImage,
  type ArtworkSlot,
  type PlayOwner,
  type ShortcutBranding,
} from "../../api/contracts";
import { EngineError } from "../../bridge/jsonl";
import { writeFileAtomic } from "../fs/safe-fs";
import { NetworkError, ResponseTooLargeError, type NetworkClient } from "../net/network";
import {
  ARTWORK_MAX_BYTES,
  type ArtworkSlots,
  artworkFor,
  looksLike,
  type PinnedArtwork,
  pinnedFormat,
} from "./ArtworkCatalogue";
import { isShortcutBranding } from "./Brandings";
import { log, refuseOnDroidDeck } from "./InstallCommon";
import { isShortcutAppId } from "./Shapes";
import type { ShortcutReadBack } from "./ShortcutReadBack";

const TIMEOUT_MS = 60_000;

/** A slot install.artwork hands out: the custom artwork slots, and the icon to show. */
function isArtworkSlot(value: unknown): value is ArtworkSlot {
  return value === "icon" || (CUSTOM_ARTWORK_SLOTS as readonly unknown[]).includes(value);
}

export interface ArtworkDownloadsDeps {
  network: NetworkClient;
  playOwner: PlayOwner;
  /** Finds the Steam users who have a shortcut; the one user's grid folder takes its icon. */
  shortcuts: Pick<ShortcutReadBack, "owners">;
  /** A branding's artwork set; the catalogue's (artworkFor) unless a test names another. */
  catalogue?: (choice: ShortcutBranding) => ArtworkSlots | null;
}

export class ArtworkDownloads {
  constructor(private deps: ArtworkDownloadsDeps) {}

  /** install.artwork (contracts.ts). Throws an EngineError naming the failure. */
  async image(branding: unknown, slot: unknown): Promise<{ image: ArtworkImage }> {
    const set = this.setOf(branding);
    if (!set || !isArtworkSlot(slot)) {
      throw new EngineError("invalid_request", "Not an artwork slot of a branding's set");
    }
    const pin = set[slot];
    // The icon is a PNG, as install.icon saves it.
    const format = pinned(pin, slot, slot === "icon" ? ["png"] : ["png", "jpg"]);
    const bytes = await this.download(pin, slot, format);
    return { image: { slot, format, base64: Buffer.from(bytes).toString("base64") } };
  }

  /**
   * install.icon (contracts.ts): the set's icon, saved as
   * `<appId>_icon.png` in the grid folder of the one Steam user whose
   * `shortcuts.vdf` has the shortcut. Throws an EngineError naming the failure.
   */
  async icon(appId: unknown, branding: unknown): Promise<{ path: string }> {
    const set = this.setOf(branding);
    if (!set || !isShortcutAppId(appId)) {
      throw new EngineError("invalid_request", "Not a shortcut appid and a branding's set");
    }
    const format = pinned(set.icon, "icon", ["png"]);
    const owners = await this.deps.shortcuts.owners(appId);
    const owner = owners[0];
    if (!owner) throw new EngineError("no_shortcut", "No Steam user has this shortcut");
    // With several, the engine can't tell which user's Steam made it, and never guesses (ADR 0024).
    if (owners.length > 1) throw new EngineError("shortcut_ambiguous", "More than one Steam user has this shortcut");
    const bytes = await this.download(set.icon, "icon", format);
    // The appid is a checked integer, so the name can't leave the folder.
    const path = join(owner.userDir, "config", "grid", `${appId}_icon.png`);
    try {
      await writeFileAtomic(path, bytes);
    } catch {
      log({ check: "artwork", slot: "icon", id: set.icon.id, outcome: "artwork_unsaved" });
      throw new EngineError("artwork_unsaved", "Couldn't save the shortcut's icon");
    }
    return { path };
  }

  /** `branding`'s artwork set, or null when it names none; never on DroidDeck. */
  private setOf(branding: unknown): ArtworkSlots | null {
    refuseOnDroidDeck(this.deps.playOwner, "DroidDeck sets up its shortcuts itself");
    if (!isShortcutBranding(branding)) return null;
    return (this.deps.catalogue ?? artworkFor)(branding);
  }

  /** The pinned file's bytes, checked to be a `format` image. */
  private async download({ id, url }: PinnedArtwork, slot: ArtworkSlot, format: ArtworkImage["format"]): Promise<Uint8Array> {
    let bytes: Uint8Array;
    try {
      bytes = await this.deps.network.getBytes(url, { maxBytes: ARTWORK_MAX_BYTES, timeoutMs: TIMEOUT_MS });
    } catch (err) {
      if (!(err instanceof NetworkError)) throw err;
      const outcome =
        err instanceof ResponseTooLargeError
          ? "artwork_unexpected"
          : err.status !== undefined && err.status < 500 && err.status !== 429
            ? "artwork_vanished"
            : "artwork_unreachable";
      log({ check: "artwork", slot, id, outcome, status: err.status ?? null });
      throw new EngineError(outcome, failureText(outcome));
    }
    if (!looksLike(bytes, format)) {
      log({ check: "artwork", slot, id, outcome: "artwork_unexpected", bytes: bytes.length });
      throw new EngineError("artwork_unexpected", failureText("artwork_unexpected"));
    }
    return bytes;
  }
}

/**
 * The format `pin`'s URL names, when `slot` takes it. Any other is a
 * catalogue defect, refused as artwork_unexpected before anything is fetched.
 */
function pinned<F extends ArtworkImage["format"]>(pin: PinnedArtwork, slot: ArtworkSlot, takes: readonly F[]): F {
  const format = pinnedFormat(pin.url);
  if (format && (takes as readonly string[]).includes(format)) return format as F;
  log({ check: "artwork", slot, id: pin.id, outcome: "artwork_unexpected", pinned: format });
  throw new EngineError("artwork_unexpected", failureText("artwork_unexpected"));
}

function failureText(code: "artwork_vanished" | "artwork_unreachable" | "artwork_unexpected"): string {
  switch (code) {
    case "artwork_vanished":
      return "The image is no longer on SteamGridDB";
    case "artwork_unreachable":
      return "Couldn't reach SteamGridDB";
    case "artwork_unexpected":
      return "SteamGridDB's file wasn't the image WoWDeck expects";
  }
}
