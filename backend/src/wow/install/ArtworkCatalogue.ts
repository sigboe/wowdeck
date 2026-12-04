/**
 * Install WoW's artwork catalogue (#409): the five pinned SteamGridDB images
 * of every branding's artwork set (GLOSSARY: Branding). The brandings and
 * their sets come from `Brandings.ts`; this file only adds the images, keyed
 * by `BrandingId` and `ArtworkSetId`.
 *
 * Each image is pinned by its SteamGridDB id and the full-size file that id
 * has on `cdn2.steamgriddb.com`, which answers without an API key; nothing
 * here needs one. There are no backup sets: a slot whose image fails keeps
 * Steam's default, and `make check-artwork` (#412) reports it.
 *
 * Pure data and pure functions: the frontend imports it as it is.
 */

import type { ArtworkImage, ArtworkSetId, BrandingId, ShortcutBranding } from "../../api/contracts";

/** A Steam library slot a shortcut's artwork fills. */
export type ArtworkSlot = "grid" | "wideGrid" | "hero" | "logo" | "icon";

/**
 * The largest file Install WoW downloads; a larger one is artwork_unexpected
 * and `make check-artwork` lists it. The catalogue's largest file is 9.6 MB
 * (2026-12-03). Its base64 has to fit the bridge's 16 MiB line (main.py
 * ENGINE_LINE_LIMIT) with room to spare.
 */
export const ARTWORK_MAX_BYTES = 10 * 1024 * 1024;

/** Width over height of Steam's wide capsule: 920×430 and the older 460×215. */
const WIDE_GRID_RATIO = 920 / 430;
const WIDE_GRID_TOLERANCE = 0.05;

/**
 * The Steam slot a SteamGridDB `grid` of this size fills. SteamGridDB keeps
 * portrait and wide capsules under the one `grid` type, so only the shape
 * tells them apart: taller than wide is the portrait grid, about 2.14:1 the
 * wide grid. Null for any other shape.
 */
export function gridSlotFor(width: number, height: number): "grid" | "wideGrid" | null {
  if (height > width) return "grid";
  if (Math.abs(width / height - WIDE_GRID_RATIO) <= WIDE_GRID_TOLERANCE) return "wideGrid";
  return null;
}

/** The SteamGridDB asset type an image is filed under; `grid` holds both grid slots. */
export type SteamGridDbAssetType = "grid" | "hero" | "logo" | "icon";

/** One pinned SteamGridDB image. */
export interface PinnedArtwork {
  /** Its SteamGridDB id, under `assetType` (`steamgriddb.com/<assetType>/<id>`). */
  id: number;
  assetType: SteamGridDbAssetType;
  /** The full-size file; an icon SteamGridDB stores as `.ico` is pinned by its 256×256 PNG. */
  url: string;
  width: number;
  height: number;
}

/** An artwork set's five images, one per slot. */
export type ArtworkSlots = Readonly<Record<ArtworkSlot, PinnedArtwork>>;

/**
 * Every branding's sets and their images, resolved and curated on
 * 2026-12-03 (#409). Sets are in `Brandings.ts` order: Alliance first.
 */
export const ARTWORK_CATALOGUE: Readonly<Record<BrandingId, Partial<Record<ArtworkSetId, ArtworkSlots>>>> = {
  "world-of-warcraft": {
    main: {
      grid: { id: 723378, assetType: "grid", width: 600, height: 900, url: "https://cdn2.steamgriddb.com/grid/35685956c57d834a89172f8cce85a10f.png" },
      wideGrid: { id: 723414, assetType: "grid", width: 920, height: 430, url: "https://cdn2.steamgriddb.com/grid/a5337d9bbcbd74433c7f1b9ec3d3617a.png" },
      hero: { id: 161387, assetType: "hero", width: 1920, height: 620, url: "https://cdn2.steamgriddb.com/hero/dfed3fc4107b50b28438cb0684124f93.jpg" },
      logo: { id: 105072, assetType: "logo", width: 2446, height: 2167, url: "https://cdn2.steamgriddb.com/logo/40a4e482ee6112f60c0f626fea0c7c88.png" },
      icon: { id: 101268, assetType: "icon", width: 256, height: 256, url: "https://cdn2.steamgriddb.com/icon/fab40c1b95e7dacc8f700ca5a5b5552b/32/256x256.png" },
    },
  },
  "mists-of-pandaria-classic": {
    main: {
      grid: { id: 177050, assetType: "grid", width: 600, height: 900, url: "https://cdn2.steamgriddb.com/grid/0f5db75a90ef37cbbfe46104e1a839c7.jpg" },
      wideGrid: { id: 3545, assetType: "grid", width: 460, height: 215, url: "https://cdn2.steamgriddb.com/grid/06ee4c5c93a9957c9b1bb3bd89e800c8.png" },
      hero: { id: 99466, assetType: "hero", width: 1920, height: 620, url: "https://cdn2.steamgriddb.com/hero/efa956f89cbdafb880044133930bb9d9.png" },
      logo: { id: 2820, assetType: "logo", width: 4104, height: 1845, url: "https://cdn2.steamgriddb.com/logo/aee92f16efd522b9326c25cc3237ac15.png" },
      icon: { id: 68486, assetType: "icon", width: 256, height: 256, url: "https://cdn2.steamgriddb.com/icon/b7546fae0496dc4259e58e1bba61bb64.png" },
    },
  },
  "world-of-warcraft-classic": {
    alliance: {
      grid: { id: 70828, assetType: "grid", width: 600, height: 900, url: "https://cdn2.steamgriddb.com/grid/b5e01ec5c845b1588bc2614cb6acc34e.png" },
      wideGrid: { id: 200485, assetType: "grid", width: 460, height: 215, url: "https://cdn2.steamgriddb.com/grid/4e09bd41dcb70a21065f3ebdf67b605a.png" },
      hero: { id: 6272, assetType: "hero", width: 1920, height: 620, url: "https://cdn2.steamgriddb.com/hero/146389f11f0e76cbc28ca267a34353a7.jpg" },
      logo: { id: 27157, assetType: "logo", width: 5907, height: 2541, url: "https://cdn2.steamgriddb.com/logo/cf4298addd63275b043eb83dc27f0ed3.png" },
      icon: { id: 47376, assetType: "icon", width: 256, height: 256, url: "https://cdn2.steamgriddb.com/icon/d275736e6777ee3397edef6fcef443ff/32/256x256.png" },
    },
    horde: {
      grid: { id: 353288, assetType: "grid", width: 600, height: 900, url: "https://cdn2.steamgriddb.com/grid/ebbb742ba089cbe0c3898e2002da0b30.png" },
      wideGrid: { id: 200485, assetType: "grid", width: 460, height: 215, url: "https://cdn2.steamgriddb.com/grid/4e09bd41dcb70a21065f3ebdf67b605a.png" },
      hero: { id: 6546, assetType: "hero", width: 3840, height: 1240, url: "https://cdn2.steamgriddb.com/hero/c95fd5284717784f1b6a1b907d33a62b.png" },
      logo: { id: 27157, assetType: "logo", width: 5907, height: 2541, url: "https://cdn2.steamgriddb.com/logo/cf4298addd63275b043eb83dc27f0ed3.png" },
      icon: { id: 47376, assetType: "icon", width: 256, height: 256, url: "https://cdn2.steamgriddb.com/icon/d275736e6777ee3397edef6fcef443ff/32/256x256.png" },
    },
  },
  "burning-crusade-anniversary": {
    main: {
      grid: { id: 129562, assetType: "grid", width: 600, height: 900, url: "https://cdn2.steamgriddb.com/grid/a409878219ffd2f7c8c3b864de610056.png" },
      wideGrid: { id: 129563, assetType: "grid", width: 460, height: 215, url: "https://cdn2.steamgriddb.com/grid/ddeca9a9ae3bf39ff417d8ada6048f9a.png" },
      hero: { id: 130454, assetType: "hero", width: 1600, height: 650, url: "https://cdn2.steamgriddb.com/hero/c0a24109065435d7e654750124207a1d.png" },
      logo: { id: 17231, assetType: "logo", width: 1167, height: 520, url: "https://cdn2.steamgriddb.com/logo/a9b67cca413479cd258a8b3687aa693e.png" },
      icon: { id: 84097, assetType: "icon", width: 256, height: 256, url: "https://cdn2.steamgriddb.com/icon/6baa2c3a9e35752898c13e4d39086116/32/256x256.png" },
    },
  },
  "world-of-warcraft-forever": {
    alliance: {
      grid: { id: 844475, assetType: "grid", width: 600, height: 900, url: "https://cdn2.steamgriddb.com/grid/19f6281491c1ac313e0817b7e6a3497e.png" },
      wideGrid: { id: 844477, assetType: "grid", width: 920, height: 430, url: "https://cdn2.steamgriddb.com/grid/1bc2875fdfd780f36f2d86be72c40678.png" },
      hero: { id: 184625, assetType: "hero", width: 1920, height: 620, url: "https://cdn2.steamgriddb.com/hero/5bbb459010a97f369de3623df112eaea.png" },
      logo: { id: 186149, assetType: "logo", width: 496, height: 406, url: "https://cdn2.steamgriddb.com/logo/34ace674018c0d0f507f5a13e8c209f2.png" },
      icon: { id: 121476, assetType: "icon", width: 256, height: 256, url: "https://cdn2.steamgriddb.com/icon/cb74daaecbd7e8cff69ae95ca505cf04.png" },
    },
    horde: {
      grid: { id: 844474, assetType: "grid", width: 600, height: 900, url: "https://cdn2.steamgriddb.com/grid/b574920844adaedd4e3f8c5ba75430cc.png" },
      wideGrid: { id: 844476, assetType: "grid", width: 920, height: 430, url: "https://cdn2.steamgriddb.com/grid/6e84a8f8fe63f3a9fc2d853b4309c27b.png" },
      hero: { id: 184626, assetType: "hero", width: 1920, height: 620, url: "https://cdn2.steamgriddb.com/hero/bcbf0ba9d300518b288e6006c0812ea6.png" },
      logo: { id: 186149, assetType: "logo", width: 496, height: 406, url: "https://cdn2.steamgriddb.com/logo/34ace674018c0d0f507f5a13e8c209f2.png" },
      icon: { id: 121476, assetType: "icon", width: 256, height: 256, url: "https://cdn2.steamgriddb.com/icon/cb74daaecbd7e8cff69ae95ca505cf04.png" },
    },
  },
  "battle-net": {
    main: {
      grid: { id: 312127, assetType: "grid", width: 600, height: 900, url: "https://cdn2.steamgriddb.com/grid/356c41d28e278e936b46739712043616.png" },
      wideGrid: { id: 312160, assetType: "grid", width: 920, height: 430, url: "https://cdn2.steamgriddb.com/grid/95dc580680cdd8578951011c081121c4.png" },
      hero: { id: 136576, assetType: "hero", width: 3840, height: 1240, url: "https://cdn2.steamgriddb.com/hero/aacab9ee55770f6bfdd8ec0a91d788b1.png" },
      logo: { id: 42284, assetType: "logo", width: 1440, height: 220, url: "https://cdn2.steamgriddb.com/logo/c828b4e93bd75e8f7307dbddedea6480.png" },
      icon: { id: 7238, assetType: "icon", width: 256, height: 256, url: "https://cdn2.steamgriddb.com/icon/937ea3f7714dc0d01475da7bff33b596/32/256x256.png" },
    },
  },
};

/** The five images of `choice`'s set; null for a set its branding doesn't have. */
export function artworkFor(choice: ShortcutBranding): ArtworkSlots | null {
  return ARTWORK_CATALOGUE[choice.branding]?.[choice.set] ?? null;
}

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff];

/** The format a pinned URL's file has, by its extension; null for any other. */
export function pinnedFormat(url: string): ArtworkImage["format"] | null {
  const path = new URL(url).pathname.toLowerCase();
  if (path.endsWith(".png")) return "png";
  if (path.endsWith(".jpg") || path.endsWith(".jpeg")) return "jpg";
  return null;
}

/** Whether `bytes` start as a file of `format` does, by its magic bytes. */
export function looksLike(bytes: Uint8Array, format: ArtworkImage["format"]): boolean {
  const magic = format === "png" ? PNG : JPEG;
  return bytes.length > magic.length && magic.every((byte, i) => bytes[i] === byte);
}
