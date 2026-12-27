/**
 * Where the Details modal is (GLOSSARY "Gallery"): the page on show, what has
 * focus on it, and the Gallery's selected image. Pure, so the modal's input
 * handlers and its "can the D-pad move?" answer to Steam share one source of
 * truth. Focus decides what Left/Right mean, as in Steam's store, where the
 * media row sits in a vertical page: on the page's card they turn the page,
 * in the Gallery's images they step the row, which stops at both ends. So a
 * long row never stands between two pages.
 */
import { nextSelectableId } from "./shoulderNav";

export const GALLERY = "gallery";

export interface DetailsPlace<P extends string> {
  page: P;
  /**
   * What has focus: the page's card, or on the Gallery its images in the row
   * or in full screen.
   */
  focus: "card" | "images" | "fullScreen";
  /** The Gallery's selected image, kept while other pages are on show. */
  image: number;
}

/**
 * LB/RB: the neighbouring page with focus on its card, clamped. Nothing in
 * full screen. Returns `place` itself when nothing changes.
 */
export function turnPage<P extends string>(
  place: DetailsPlace<P>,
  direction: -1 | 1,
  pages: readonly P[],
): DetailsPlace<P> {
  if (place.focus === "fullScreen") {
    return place;
  }
  const page = nextSelectableId(place.page, direction, pages);
  return page === place.page ? place : { ...place, page, focus: "card" };
}

/**
 * D-pad Left/Right and sideways swipes: turn the page from its card, step
 * the selected image from the images (the ends stop). Returns `place` itself
 * when nothing changes, so `place === moveSideways(...)` means Steam should
 * ring its bell.
 */
export function moveSideways<P extends string>(
  place: DetailsPlace<P>,
  direction: -1 | 1,
  pages: readonly P[],
  imageCount: number,
): DetailsPlace<P> {
  if (place.focus === "card") {
    return turnPage(place, direction, pages);
  }
  const image = place.image + direction;
  return image >= 0 && image < imageCount ? { ...place, image } : place;
}

/**
 * D-pad Up/Down on the Gallery: Down from the card enters the images, Up from
 * the images goes back to the card. Returns `place` itself when focus stays.
 */
export function moveVertically<P extends string>(
  place: DetailsPlace<P>,
  direction: -1 | 1,
): DetailsPlace<P> {
  if (place.page !== GALLERY) {
    return place;
  }
  if (direction === 1 && place.focus === "card") {
    return { ...place, focus: "images" };
  }
  if (direction === -1 && place.focus === "images") {
    return { ...place, focus: "card" };
  }
  return place;
}

/**
 * The row's horizontal offset in px: the selected tile centred, clamped like
 * a scroller, so the first tile sits flush with the row's start, the last
 * flush with its end, and a row that fits never moves.
 */
export function galleryRowOffset({
  rowWidth,
  tileWidth,
  gap,
  count,
  index,
}: {
  rowWidth: number;
  tileWidth: number;
  gap: number;
  count: number;
  index: number;
}): number {
  const total = count * tileWidth + Math.max(0, count - 1) * gap;
  if (total <= rowWidth) {
    return 0;
  }
  const centred = rowWidth / 2 - (index * (tileWidth + gap) + tileWidth / 2);
  return Math.min(0, Math.max(rowWidth - total, centred));
}
