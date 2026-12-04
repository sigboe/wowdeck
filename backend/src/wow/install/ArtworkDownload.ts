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
 * folder of the Steam user who has the shortcut (ADR 0024): Steam can
 * always read its own folder, and WoWDeck's data folder may sit where
 * Steam's container can't see it.
 */

import { join } from "node:path";
import { CUSTOM_ARTWORK_SLOTS, type ArtworkImage, type CustomArtworkSlot, type PlayOwner } from "../../api/contracts";
import { EngineError } from "../../bridge/jsonl";
import { writeFileAtomic } from "../fs/safe-fs";
import { NetworkError, ResponseTooLargeError, type NetworkClient } from "../net/network";
import { type ArtworkSlot, artworkFor } from "./ArtworkCatalogue";
import { isShortcutBranding } from "./Brandings";
import { log, refuseOnDroidDeck } from "./InstallCommon";
import { isShortcutAppId } from "./Shapes";
import type { ShortcutReadBack } from "./ShortcutReadBack";

/**
 * The catalogue's largest file is 9.6 MB (2026-12-03). Its base64 has to
 * fit the bridge's 16 MiB line (main.py ENGINE_LINE_LIMIT) with room to spare.
 */
const MAX_BYTES = 10 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff];

/** The format a pinned URL's file has, by its extension; null for any other. */
function pinnedFormat(url: string): ArtworkImage["format"] | null {
  const path = new URL(url).pathname.toLowerCase();
  if (path.endsWith(".png")) return "png";
  if (path.endsWith(".jpg") || path.endsWith(".jpeg")) return "jpg";
  return null;
}

/** Whether `bytes` start as a file of `format` does. */
function looksLike(bytes: Uint8Array, format: ArtworkImage["format"]): boolean {
  const magic = format === "png" ? PNG : JPEG;
  return bytes.length > magic.length && magic.every((byte, i) => bytes[i] === byte);
}

function isCustomArtworkSlot(value: unknown): value is CustomArtworkSlot {
  return (CUSTOM_ARTWORK_SLOTS as readonly unknown[]).includes(value);
}

export interface ArtworkDownloadsDeps {
  network: NetworkClient;
  playOwner: PlayOwner;
  /** Finds the Steam user who has a shortcut, whose grid folder takes its icon. */
  shortcuts: Pick<ShortcutReadBack, "owner">;
}

export class ArtworkDownloads {
  constructor(private deps: ArtworkDownloadsDeps) {}

  /** install.artwork (contracts.ts). Throws an EngineError naming the failure. */
  async image(branding: unknown, slot: unknown): Promise<{ image: ArtworkImage }> {
    refuseOnDroidDeck(this.deps.playOwner, "DroidDeck sets up its shortcuts itself");
    const set = isShortcutBranding(branding) ? artworkFor(branding) : null;
    if (!set || !isCustomArtworkSlot(slot)) {
      throw new EngineError("invalid_request", "Not an artwork slot of a branding's set");
    }
    const { format, bytes } = await this.download(set[slot], slot);
    return { image: { slot, format, base64: Buffer.from(bytes).toString("base64") } };
  }

  /**
   * install.icon (contracts.ts): the set's icon, saved as
   * `<appId>_icon.png` in the grid folder of the Steam user whose
   * `shortcuts.vdf` has the shortcut. Throws an EngineError naming the failure.
   */
  async icon(appId: unknown, branding: unknown): Promise<{ path: string }> {
    refuseOnDroidDeck(this.deps.playOwner, "DroidDeck sets up its shortcuts itself");
    const set = isShortcutBranding(branding) ? artworkFor(branding) : null;
    if (!set || !isShortcutAppId(appId)) {
      throw new EngineError("invalid_request", "Not a shortcut appid and a branding's set");
    }
    const owner = await this.deps.shortcuts.owner(appId);
    if (!owner) throw new EngineError("no_shortcut", "No Steam user has this shortcut");
    const { format, bytes } = await this.download(set.icon, "icon");
    if (format !== "png") throw new EngineError("invalid_request", "The catalogue pins no PNG here");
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

  /** The pinned file's bytes, checked to be the image type its URL names. */
  private async download(
    { id, url }: { id: number; url: string },
    slot: ArtworkSlot,
  ): Promise<{ format: ArtworkImage["format"]; bytes: Uint8Array }> {
    const format = pinnedFormat(url);
    if (!format) throw new EngineError("invalid_request", "The catalogue pins no PNG or JPEG here");
    let bytes: Uint8Array;
    try {
      bytes = await this.deps.network.getBytes(url, { maxBytes: MAX_BYTES, timeoutMs: TIMEOUT_MS });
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
    return { format, bytes };
  }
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
