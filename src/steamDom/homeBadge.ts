/**
 * Depends on: Steam's library tiles showing `customimages/<appid>.png` (or
 * `p.png`) and the element that frames that image, in the window `findSP()`
 * returns.
 * Fails as: no tile found -> no badge; nothing else changes. A client
 * download whose shortcut has no such tile (its art failed, so Steam's
 * default art shows) logs that once.
 * Kill switch: Options -> Steam library -> "Tile badge"
 * (settings.steamBadge), or Show in Steam (settings.steamEnabled); both
 * turn off the download's mark too.
 */

import { findSP } from "@decky/ui";
import { STEAM } from "../steamTheme";
import { badgeState, type BadgeState } from "../steamLibrary";
import { linkedGamesStore, shownLinkedGames, steamPagesDownload } from "../linkedGames";
import { settingsStore } from "../settings";
import { steamUpdates } from "../steamUpdates";
import { installDownload, type InstallDownloadStore } from "../installDownload";
import { downloadTileMark, type DownloadTileMark } from "../installDownloadView";

/**
 * A small badge on the linked game's tile in Steam's library (home screen
 * and grid): green with a download arrow when addon updates are waiting,
 * dark with a check when all are current, blue while checking (BEYOND-05;
 * owner, 2026-10-16: glyphs and colours only). A newly seen tile also starts
 * the throttled background check (steamUpdates.onSurfaceShown), with "Tile
 * badge" off too; with Show in Steam off no tile is looked for at all.
 *
 * No Decky plugin patches home tiles, so this works on the DOM: a tile is
 * found by its image, `customimages/<appid>.png` (or `p.png`, the portrait
 * in the grid; DEVICE spike S8, 2026-10-16), and the badge is pinned to the
 * element that frames that image exactly, like ProtonDB Badges' home-tile
 * dots (PC-05). Everything is guarded: when Steam changes
 * its markup the badge just does not appear. Options can turn it off.
 *
 * While a client download runs, or once it ended in the handoff, its
 * Battle.net shortcut's tile shows the download instead (#415): linked or
 * not (a new shortcut is linked only once the download finishes), in the
 * addons badge's place. It reads the one download store (installDownload)
 * and goes back to the usual badge when the download finishes or is
 * cancelled.
 */
const BADGE_CLASS = "wowdeck-tile-badge";
// ProtonDB Badges' proportions on the same tiles (DEVICE, 2026-10-20): a 24 px
// dot 4 px in from the corner of a 113 x 170 tile.
const SIZE = 24;
const INSET = 4;
/** The download ring's width around its disc. */
const RING = 3;
/** Layout rounding between an image and the elements that frame it. */
const SAME_BOX_PX = 2;

// Glyphs (16 px viewBox, stroked), drawn in the badge's foreground colour.
const GLYPH: Record<BadgeState, string> = {
  updates: '<path d="M8 2.5v8M4.5 7.5 8 11l3.5-3.5M3.5 13.5h9"/>',
  current: '<path d="M3.5 8.5 6.5 11.5 12.5 4.5"/>',
  checking: '<path d="M13 8a5 5 0 1 1-1.5-3.5M13 2.5v3h-3"/>',
};
/** Steam's dark dialog background (#0e141b), at `alpha`: the badges' dark fill and glyph. */
function dark(alpha = 1): string {
  return `rgba(14, 20, 27, ${alpha})`;
}

const LOOK: Record<BadgeState, { bg: string; fg: string; label: string }> = {
  updates: { bg: STEAM.positive, fg: "#ffffff", label: "WoW addon updates available" },
  current: { bg: dark(0.85), fg: STEAM.textMuted, label: "WoW addons up to date" },
  checking: { bg: STEAM.primary, fg: "#ffffff", label: "Checking WoW addons for updates" },
};

/** One badge as drawn: `key` changes whenever anything drawn changes. */
interface Look {
  key: string;
  /** The badge's fill: a colour, or the download's ring as a conic gradient. */
  bg: string;
  /** The disc inside the ring; null without a ring. */
  inner: string | null;
  fg: string;
  glyph: string;
  label: string;
}

function addonsLook(state: BadgeState): Look {
  const look = LOOK[state];
  return {
    key: state,
    bg: look.bg,
    inner: null,
    fg: look.fg,
    glyph: GLYPH[state],
    label: look.label,
  };
}

// The client download (#415): a ring that fills with the percent around a
// dark disc, with a download arrow while it runs and two bars while it is
// paused (shape as well as colour, S13); amber with "!" in the handoff.
const DOWNLOAD_GLYPH = {
  downloading: '<path d="M8 3v7M5 7.5 8 10.5l3-3"/>',
  paused: '<path d="M6 4.5v7M10 4.5v7"/>',
  handoff: '<path d="M8 3.5v5.5M8 12v.5"/>',
} as const;
const RING_TRACK = "rgba(255, 255, 255, 0.25)";
const DISC = dark(0.9);

function downloadLook(mark: DownloadTileMark): Look {
  if (mark.state === "handoff") {
    return {
      key: "handoff",
      bg: STEAM.warning,
      inner: null,
      fg: dark(),
      glyph: DOWNLOAD_GLYPH.handoff,
      label: mark.label,
    };
  }
  const ring = mark.state === "paused" ? STEAM.textMuted : STEAM.primary;
  const filled = mark.percent ?? 0;
  return {
    key: `${mark.state}:${mark.percent ?? "-"}`,
    bg: `conic-gradient(${ring} ${filled}%, ${RING_TRACK} 0)`,
    inner: DISC,
    fg: "#ffffff",
    glyph: DOWNLOAD_GLYPH[mark.state],
    label: mark.label,
  };
}

let warned = false;
function warnOnce(what: string, err?: unknown): void {
  if (!warned) {
    warned = true;
    console.warn(`wowdeck: home tile badge not shown (${what})`, err ?? "");
  }
}

/**
 * Steam's focus glow: a blurred copy of the art behind a home tile, in the
 * page with and without focus (DEVICE, 2026-12-31, big tile: z-index -1 and
 * blur(3px)). Told by both, as Steam puts other filters on real tiles. If
 * Steam drops either, the glow gets a blurred badge again and the tile keeps
 * its own (G13, docs/ui/device-notes.md §8.4i).
 */
function isGlow(style: CSSStyleDeclaration): boolean {
  return Number(style.zIndex) < 0 && style.filter.includes("blur(");
}

/**
 * The elements framing the game's tile images: of the ancestors whose box is
 * still the image's own box (DEVICE, 2026-10-20: four of them), the outermost
 * one Steam already positions; that is the one ProtonDB Badges uses, and it
 * zooms with the focused tile. The earlier "about the image's size" walk
 * reached the 124 x 215 Panel around the art, so the badge sat off the art's
 * corner (PC-05). Steam's focus glow shows the same image and is no tile.
 */
function findTiles(doc: Document, appId: number): HTMLElement[] {
  const pattern = new RegExp(`/customimages/${appId}p?\\.(png|jpe?g|webp)(\\?|$)`);
  const tiles: HTMLElement[] = [];
  for (const img of Array.from(
    doc.querySelectorAll<HTMLImageElement>(`img[src*="/customimages/${appId}"]`),
  )) {
    if (!pattern.test(img.src)) {
      continue; // hero, logo
    }
    const r = img.getBoundingClientRect();
    if (r.width < 40 || r.height < 40) {
      continue;
    }
    const view = doc.defaultView;
    let tile: HTMLElement = img.parentElement ?? img;
    let positioned: HTMLElement | null = null;
    let glow = false;
    for (let e: HTMLElement | null = tile; e && e !== doc.body; e = e.parentElement) {
      const style = view?.getComputedStyle(e);
      if (style && isGlow(style)) {
        glow = true;
        break;
      }
      const b = e.getBoundingClientRect();
      if (
        Math.abs(b.left - r.left) > SAME_BOX_PX ||
        Math.abs(b.top - r.top) > SAME_BOX_PX ||
        Math.abs(b.width - r.width) > SAME_BOX_PX ||
        Math.abs(b.height - r.height) > SAME_BOX_PX
      ) {
        break;
      }
      tile = e;
      if (style && style.position !== "static") {
        positioned = e;
      }
    }
    if (glow) {
      continue;
    }
    tile = positioned ?? tile;
    if (!tiles.includes(tile)) {
      tiles.push(tile);
    }
  }
  return tiles;
}

function draw(doc: Document, tile: HTMLElement, look: Look): void {
  let badge = tile.querySelector<HTMLElement>(`:scope > .${BADGE_CLASS}`);
  if (!badge) {
    if (doc.defaultView?.getComputedStyle(tile).position === "static") {
      tile.style.position = "relative";
    }
    badge = doc.createElement("div");
    badge.className = BADGE_CLASS;
    badge.setAttribute("role", "img");
    Object.assign(badge.style, {
      position: "absolute",
      top: `${INSET}px`,
      right: `${INSET}px`,
      width: `${SIZE}px`,
      height: `${SIZE}px`,
      borderRadius: "50%",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      boxShadow: "0 1px 4px rgba(0, 0, 0, 0.5)",
      pointerEvents: "none",
      zIndex: "10",
    });
    tile.appendChild(badge);
  }
  if (badge.dataset.state === look.key) {
    return;
  }
  badge.dataset.state = look.key;
  badge.style.background = look.bg;
  badge.setAttribute("aria-label", look.label);
  const svg = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="${look.fg}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${look.glyph}</svg>`;
  badge.innerHTML = look.inner
    ? `<div style="width:${SIZE - 2 * RING}px;height:${SIZE - 2 * RING}px;border-radius:50%;background:${look.inner};display:flex;align-items:center;justify-content:center">${svg}</div>`
    : svg;
}

export interface HomeBadgeDeps {
  /** The client download's store (default: the plugin's one, `installDownload`). */
  download?: Pick<InstallDownloadStore, "get" | "subscribe">;
}

export function startHomeBadge({ download = installDownload }: HomeBadgeDeps = {}): () => void {
  let doc: Document | null = null;
  let observer: MutationObserver | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let seen = new WeakSet<Element>();
  /** Download shortcuts whose missing tile was logged (once each). */
  const missingLogged = new Set<number>();

  const render = () => {
    timer = null;
    try {
      doc ??= findSP()?.document ?? null;
      if (!doc) {
        return;
      }
      // Tiles are looked for with the badge off too: one appearing still
      // starts the check "Check for updates" promises.
      const settings = settingsStore.get();
      const games = shownLinkedGames(settings);
      const tiles = games.flatMap((game) => findTiles(doc!, game.appId));
      const badgeOn = settings.settings.steamBadge;
      const { summary, checking } = steamUpdates.get();
      const state = tiles.length && badgeOn ? badgeState(summary, checking) : null;
      const looks = new Map<Element, Look>();
      if (state) {
        for (const tile of tiles) looks.set(tile, addonsLook(state));
      }
      // The download's shortcut, linked or not, shows the download in place
      // of the addons badge while it runs (S34's #413 exception).
      const current = badgeOn
        ? steamPagesDownload(settings, linkedGamesStore.get(), download.get().download)
        : null;
      const mark = downloadTileMark(current);
      if (mark && current) {
        const downloadTiles = findTiles(doc, current.appId);
        for (const tile of downloadTiles) looks.set(tile, downloadLook(mark));
        if (!downloadTiles.length && !missingLogged.has(current.appId)) {
          // Steam's default art (the shortcut's art failed), or no library
          // on screen: nothing to draw on.
          missingLogged.add(current.appId);
          console.warn(`wowdeck: no library tile for the download's shortcut ${current.appId}`);
        }
      }
      for (const old of Array.from(doc.querySelectorAll(`.${BADGE_CLASS}`))) {
        if (!looks.has(old.parentElement as Element)) {
          old.remove();
        }
      }
      let appeared = false;
      for (const tile of tiles) {
        if (!seen.has(tile)) {
          seen.add(tile);
          appeared = true;
        }
      }
      for (const [tile, look] of looks) {
        draw(doc, tile as HTMLElement, look);
      }
      if (appeared) {
        steamUpdates.onSurfaceShown();
      }
    } catch (err) {
      warnOnce("render failed", err);
    }
  };
  // Steam's library re-renders a lot; coalesce into one pass.
  const schedule = () => {
    timer ??= setTimeout(render, 250);
  };

  try {
    doc = findSP()?.document ?? null;
    if (doc?.body) {
      observer = new MutationObserver(schedule);
      observer.observe(doc.body, { childList: true, subtree: true });
    } else {
      warnOnce("no Steam window");
    }
  } catch (err) {
    warnOnce("observer failed", err);
  }
  // A newly shown game counts its tiles as appearing again. The badge
  // switching on or off only redraws: the tiles were seen all along.
  const shownKey = () =>
    shownLinkedGames()
      .map((g) => g.appId)
      .join(",");
  let lastShownKey = shownKey();
  const changed = () => {
    if (shownKey() !== lastShownKey) {
      lastShownKey = shownKey();
      seen = new WeakSet();
    }
    schedule();
  };
  const offSettings = settingsStore.subscribe(changed);
  const offLinkedGames = linkedGamesStore.subscribe(changed);
  const offUpdates = steamUpdates.subscribe(schedule);
  const offDownload = download.subscribe(schedule);
  schedule();

  return () => {
    observer?.disconnect();
    offSettings();
    offLinkedGames();
    offUpdates();
    offDownload();
    if (timer) {
      clearTimeout(timer);
    }
    try {
      doc?.querySelectorAll(`.${BADGE_CLASS}`).forEach((b) => b.remove());
    } catch {
      // nothing left to clean
    }
  };
}
