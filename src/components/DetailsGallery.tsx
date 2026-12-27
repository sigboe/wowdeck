/**
 * The Details modal's Gallery (GLOSSARY "Gallery", #512): one row of large
 * 16:9 images like the media row of Steam's store page in Game Mode, and its
 * full screen, which shows the same images one per screen width inside the
 * Details modal. Both are drawn from the modal's state (the selected image,
 * which images failed); the page `Field` stays the one focus target and the
 * modal moves the selection (docs/ui/focus.md §6.4), so nothing here is
 * focusable and there is no counter, dots or arrows.
 *
 * Measures from the store row (owner-local research, kaptan 2026-12-27):
 * 16:9 tiles on black, images fitted whole, a 12 px gap, and, while the images
 * have focus, Steam's focus ring on the selected tile and a badge for the
 * screenshot's title that slides in and fades after 4.6 s. Sizes are
 * proportions of the row, never Deck pixels.
 */
import { useLayoutEffect, useRef, useState } from "react";
import type { SearchResultScreenshot } from "../types";
import { galleryRowOffset } from "../gallery";
import { STEAM } from "../steamTheme";

/** Tile width as a share of the row's: the next image peeks in. Tuned on the Deck. */
export const GALLERY_TILE_SHARE = 0.85;
const GAP_PX = 12;
/** Room for Steam's focus ring (2 px wide, 2 px off the tile). */
const RING_ROOM_PX = 4;
/** Steam's step: about 180 ms, ease-out. */
const STEP = "transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1)";

/** The Gallery's CSS; full screen starts `stageTopPx` down, below Steam's top bar as the pages do. */
export const detailsGalleryCss = (stageTopPx: number): string => `
/* The ring sits 2 px outside a tile: the row clips only beyond that, its content box unchanged. */
.wowdeck-gallery-row {
  position: relative; overflow: hidden;
  padding: ${RING_ROOM_PX}px; margin: -${RING_ROOM_PX}px;
}
.wowdeck-gallery-track { display: flex; gap: ${GAP_PX}px; transition: ${STEP}; }
.wowdeck-gallery-tile {
  position: relative; flex: none; aspect-ratio: 16 / 9; background: #000;
  cursor: pointer; overflow: hidden;
}
.wowdeck-gallery-row.focused .wowdeck-gallery-tile.selected { outline: 2px solid rgba(255, 255, 255, 0.6); outline-offset: 2px; }
.wowdeck-gallery-tile img, .wowdeck-gallery-slide img {
  position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain;
}
.wowdeck-gallery-tile img.full, .wowdeck-gallery-slide img.full { opacity: 0; transition: opacity 150ms; }
.wowdeck-gallery-tile img.full.loaded, .wowdeck-gallery-slide img.full.loaded { opacity: 1; }
.wowdeck-gallery-error {
  position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
  text-align: center; padding: 12px; color: ${STEAM.text}; font-size: 14px; background: ${STEAM.row};
}
.wowdeck-gallery-badge {
  position: absolute; left: 0; bottom: 0; max-width: calc(100% - 16px);
  padding: 4px 8px; font-size: 14px; font-weight: 500; color: ${STEAM.text};
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  border-start-end-radius: 4px; pointer-events: none;
  background: linear-gradient(135deg, #21272c94, #2a2c2f4d); backdrop-filter: blur(10px);
  animation: wowdeck-gallery-badge 4.6s ease-in-out forwards;
}
@keyframes wowdeck-gallery-badge {
  0% { opacity: 0; transform: translateY(110%); }
  6.5% { opacity: 1; transform: none; }
  93.5% { opacity: 1; transform: none; }
  100% { opacity: 0; transform: none; }
}
.wowdeck-gallery-full {
  position: absolute; top: ${stageTopPx}px; left: 0; right: 0; bottom: 0; z-index: 2;
  background: #000; overflow: hidden;
}
.wowdeck-gallery-full-track { display: flex; height: 100%; transition: ${STEP}; }
.wowdeck-gallery-slide { position: relative; flex: none; width: 100%; height: 100%; }
`;

/** Which images failed to load, and how often each was retried (a retry reloads it). */
export interface GalleryLoads {
  failed: ReadonlySet<number>;
  retries: Readonly<Record<number, number>>;
  fail: (index: number) => void;
}

/** The full image over its thumbnail, shown once it has loaded. Keyed by retry, so a retry reloads. */
function FullImage({ shot, onFail }: { shot: SearchResultScreenshot; onFail: () => void }) {
  const [loaded, setLoaded] = useState(false);
  return (
    <img
      className={loaded ? "full loaded" : "full"}
      src={shot.url}
      alt={shot.title ?? ""}
      onLoad={() => setLoaded(true)}
      onError={onFail}
    />
  );
}

/**
 * One image: the thumbnail, with the full image on top for the selected
 * image and its neighbours (or whenever there is no thumbnail, or it failed),
 * or the error tile once the full image failed. Never a blank tile.
 */
function Shot({
  shot,
  index,
  selected,
  loads,
}: {
  shot: SearchResultScreenshot;
  index: number;
  selected: number;
  loads: GalleryLoads;
}) {
  const [thumbnailFailed, setThumbnailFailed] = useState(false);
  if (loads.failed.has(index)) {
    return <div className="wowdeck-gallery-error">Couldn't load this image.</div>;
  }
  const thumbnail = thumbnailFailed ? null : shot.thumbnailUrl;
  const near = Math.abs(index - selected) <= 1;
  return (
    <>
      {thumbnail && <img src={thumbnail} alt="" onError={() => setThumbnailFailed(true)} />}
      {(near || !thumbnail) && (
        <FullImage key={loads.retries[index] ?? 0} shot={shot} onFail={() => loads.fail(index)} />
      )}
    </>
  );
}

/** The Gallery page's row. A tap on a tile is the modal's (select it, or open full screen). */
export function GalleryRow({
  screenshots,
  selected,
  focused,
  loads,
  onTapTile,
}: {
  screenshots: SearchResultScreenshot[];
  selected: number;
  /** The images have focus (not the page's card): the ring and the title badge show. */
  focused: boolean;
  loads: GalleryLoads;
  onTapTile: (index: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [rowWidth, setRowWidth] = useState(0);
  useLayoutEffect(() => {
    const measure = () =>
      setRowWidth(Math.max(0, (ref.current?.clientWidth ?? 0) - 2 * RING_ROOM_PX));
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  const tileWidth = rowWidth * GALLERY_TILE_SHARE;
  const offset = galleryRowOffset({
    rowWidth,
    tileWidth,
    gap: GAP_PX,
    count: screenshots.length,
    index: selected,
  });
  const title = !focused || loads.failed.has(selected) ? null : screenshots[selected]?.title;
  return (
    <div ref={ref} className={focused ? "wowdeck-gallery-row focused" : "wowdeck-gallery-row"}>
      <div className="wowdeck-gallery-track" style={{ transform: `translateX(${offset}px)` }}>
        {screenshots.map((s, i) => (
          <div
            key={`${s.url}:${i}`}
            data-gallery-tile={i}
            className={i === selected ? "wowdeck-gallery-tile selected" : "wowdeck-gallery-tile"}
            style={{ width: `${tileWidth}px` }}
            onClick={() => onTapTile(i)}
          >
            <Shot shot={s} index={i} selected={selected} loads={loads} />
            {/* Keyed by the selection: the badge slides in again on each step. */}
            {i === selected && title && (
              <div key={`badge:${selected}`} className="wowdeck-gallery-badge">
                {title}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * The Gallery's full screen: black from below Steam's top bar to the bottom
 * of the screen, one image per screen width, fitted whole, sliding like the
 * row. Taps do nothing here.
 */
export function GalleryFullScreen({
  screenshots,
  selected,
  loads,
}: {
  screenshots: SearchResultScreenshot[];
  selected: number;
  loads: GalleryLoads;
}) {
  return (
    <div className="wowdeck-gallery-full">
      <div
        className="wowdeck-gallery-full-track"
        style={{ transform: `translateX(${-selected * 100}%)` }}
      >
        {screenshots.map((s, i) => (
          <div key={`${s.url}:${i}`} data-gallery-slide={i} className="wowdeck-gallery-slide">
            <Shot shot={s} index={i} selected={selected} loads={loads} />
          </div>
        ))}
      </div>
    </div>
  );
}
