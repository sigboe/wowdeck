import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  DialogButton,
  Field,
  GamepadButton,
  ModalRoot,
  Navigation,
  type GamepadEvent,
} from "@decky/ui";
import { showModal } from "../popupFocus";
import { canScroll } from "../scrollEdge";
import type { DetailsResult, SearchResult } from "../types";
import { engine } from "../engineLink";
import { useLazyResource } from "../useLazyResource";
import { dependencyNote, headerFacts, type DependencyNote } from "../detailsHeader";
import { gameVersionTagList, type VersionTag } from "../gameVersionTags";
import { providerLabel } from "../addonRow";
import { FactLine } from "./FactLine";
import {
  relationshipCount,
  relationshipGroups,
  type RelationshipGroup,
  type Relationships,
} from "../relationships";
import { wowdeckSharedStyleCss } from "../sharedStyles";
import {
  STEAM,
  STEAM_FONT,
  descriptionStyle,
  DETAILS_CARD_COLOURS,
  DETAILS_CARD_GRADIENT,
} from "../steamTheme";
import { registerDirectionalNav, registerShoulderNav, swipeDirection } from "../shoulderNav";
import { registerDirectScroll, scrollTweenTarget } from "../valveScroll";
import { GALLERY, moveSideways, moveVertically, turnPage, type DetailsPlace } from "../gallery";
import {
  detailsGalleryCss,
  GalleryFullScreen,
  GalleryRow,
  type GalleryLoads,
} from "./DetailsGallery";
import { playMoveSound } from "../steamDom/navSound";
import { holdBrowseSessionForModal } from "../browseSessionState";
import { activeInstallationId, addonSession } from "../session";
import type { AddonSessionState } from "../addonSession";
import type { DetailsActions } from "../resultActions";
import { SafeMarkdown } from "./SafeMarkdown";
import { clearModalDimming, stripModalChrome } from "../steamDom/modalChrome";
import { dayMonth } from "../text";
import type { TradeSkillMasterNewsItem } from "../../backend/src/api/contracts";
import type { DetailsExtras } from "../detailsExtras";

type Section = "news" | "description" | "changelog" | "relationships" | "gallery";

const SECTIONS: { id: Section; label: string }[] = [
  // TradeSkillMaster news, only when the opener read some (#510).
  { id: "news", label: "News" },
  { id: "description", label: "Description" },
  { id: "changelog", label: "Changelog" },
  { id: "gallery", label: "Gallery" },
  // Only when there is something to show (WF-11; CurseForge's website tab).
  { id: "relationships", label: "Relationships" },
];

/**
 * Steam's news view (DEVICE, read-only CDP): on the Deck a page is 683 px of
 * 854 (80 %): a 635 px card plus 24 px each side, so the neighbouring cards
 * peek in at both edges. Pages start below Steam's 40 px top bar and run to
 * the bottom of the screen, behind the footer legend (which has its own blur);
 * the page scroller keeps `scroll-padding: 68px 0 56px`. The card is at most
 * 640 px. A page is never wider than its card plus padding (688 px), so on a
 * bigger screen the neighbours still show at the sides (owner, 2026-10-15:
 * an 80 %-wide page at 1080p pushed them off screen).
 */
const PAGE_WIDTH = "min(80vw, 688px)";
const STAGE_TOP_PX = 40;

const DETAILS_STAGE_CSS = `
.wowdeck-details-stage { position: fixed; inset: 0; z-index: 1; }
.wowdeck-details-backdrop {
  position: fixed; inset: 0; overflow: hidden;
  backdrop-filter: blur(5px) brightness(0.65) saturate(0.7);
}
.wowdeck-details-track {
  position: absolute; top: ${STAGE_TOP_PX}px; left: 0; bottom: 0;
  display: flex; width: max-content;
  transform: translateX(calc((100vw - ${PAGE_WIDTH}) / 2 - var(--wowdeck-page-index, 0) * ${PAGE_WIDTH}));
  transition: transform 260ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
.wowdeck-details-page {
  width: ${PAGE_WIDTH}; height: 100%; box-sizing: border-box;
  padding: 24px; overflow-y: auto; scrollbar-width: none; font-weight: 300;
  scroll-padding: 68px 0 56px;
}
.wowdeck-details-card {
  max-width: 640px; margin: 0 auto 40px; overflow: hidden; position: relative;
  background-color: ${DETAILS_CARD_COLOURS[0]};
  background-image: ${DETAILS_CARD_GRADIENT};
}
.wowdeck-details-card.ring { outline: 2px solid rgba(255, 255, 255, 0.6); outline-offset: 2px; }
.wowdeck-details-header {
  padding: 16px 24px 12px;
  box-shadow: rgba(0, 0, 0, 0.2) 0 0 15px;
  background-image: radial-gradient(at center bottom, rgba(255, 255, 255, 0.1) 10%, rgba(255, 255, 255, 0) 80%);
}
.wowdeck-details-body { padding: 24px; min-height: 160px; font-size: 14px; line-height: 19px; color: rgb(207, 210, 211); }
.wowdeck-details-dots { position: absolute; bottom: 52px; left: 0; right: 0; display: flex; justify-content: center; gap: 6px; pointer-events: none; }
.wowdeck-details-dots span { width: 6px; height: 6px; border-radius: 50%; background: rgba(255, 255, 255, 0.3); }
.wowdeck-details-dots span.on { background: rgba(255, 255, 255, 0.9); }
`;

interface ModalProps {
  result: DetailsResult;
  /**
   * The X action, the tag line and the channel menu, read from the addon
   * session while the modal is open: `resultActions` for a provider result,
   * `installedActions` for an installed addon, a constant for anything else
   * (a source picked in Find online source). One mode: X, Menu and the tags
   * follow the session for every caller, so an action started in another
   * view shows here too.
   */
  live: (state: AddonSessionState) => DetailsActions;
  closeModal?: () => void;
  /** Called when the modal unmounts (openAddonDetailsModal's session hold). */
  releaseHold?: () => void;
  /**
   * Optional hero banner shown above the header, Steam-news style
   * (a 635:214 image). Nothing is rendered when absent — no caller
   * supplies one yet; the prop exists so a per-game banner can be added
   * later without reshaping the modal.
   */
  bannerUrl?: string | null;
  /** Required dependencies line under the status line (WF-11); none when null. */
  dependencies?: DependencyNote | null;
  /** The Relationships page's content; the page exists only when this has entries. */
  relationships?: Relationships | null;
  /**
   * TradeSkillMaster news (GLOSSARY), read by the opener before the modal
   * opens, so the pages never change while it is open. The News page, first,
   * exists only when this has items.
   */
  news?: TradeSkillMasterNewsItem[] | null;
  /** No Changelog page: the addon never has releases (the Plans library). */
  withoutChangelog?: boolean;
  /** The installation Details is about (the Changelog's); the active one when absent. */
  installationId?: string;
}

/**
 * The identity block of the details header: logo, name, the facts line
 * and the tag line below it (provider, game-version flavors, status
 * tags), and the dependencies line — the modal's own header content, shared
 * with the widened QAM's detail pane (UI-02 ticket 03, glossary "Identity
 * strip"). It owns no chrome: the modal wraps it in .wowdeck-details-header
 * under the per-page headline, the pane in its own strip.
 */
function AddonDetailsIdentity({
  result,
  tags,
  dependencies,
}: {
  result: DetailsResult;
  tags?: string[];
  dependencies?: DependencyNote | null;
}) {
  const facts = headerFacts(result);
  // One tag line below the facts (owner, 2026-11-09): the provider label,
  // every game version's flavor and the status tags — version labels are
  // tags, never inline facts. Only version tags carry the expansion palette.
  const allTags: VersionTag[] = [
    { label: providerLabel(result.providerId), primary: null, secondary: null },
    ...gameVersionTagList(result),
    ...(tags ?? []).map((label) => ({ label, primary: null, secondary: null })),
  ];
  return (
    <div style={{ display: "flex", gap: "12px", alignItems: "center" }}>
      {result.thumbnailUrl && (
        <img
          src={result.thumbnailUrl}
          alt=""
          style={{
            width: "48px",
            height: "48px",
            borderRadius: "6px",
            objectFit: "cover",
            flexShrink: 0,
          }}
        />
      )}
      <div style={{ minWidth: 0 }}>
        <div style={{ fontWeight: 500, fontSize: STEAM_FONT.body }}>{result.name}</div>
        <div style={{ color: STEAM.textMuted, fontSize: STEAM_FONT.small, margin: "2px 0" }}>
          {/* Wraps only between facts (owner, 2026-10-16). */}
          <FactLine facts={facts} />
        </div>
        <div style={{ margin: "2px 0" }}>
          {allTags.map((t) => (
            <span
              key={t.label}
              className="wowdeck-status-tag"
              style={
                t.primary && t.secondary ? { background: t.primary, color: t.secondary } : undefined
              }
            >
              {t.label}
            </span>
          ))}
        </div>
        {dependencies && (
          <div
            style={{
              color: STEAM.textMuted,
              fontSize: STEAM_FONT.small,
              marginTop: "2px",
            }}
          >
            {dependencies.text}
            {dependencies.missing && (
              <span style={{ color: STEAM.warning }}> · {dependencies.missing}</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Addon Details modal (openAddonDetailsModal below): Get Addons results and
 * My Addons rows.
 *
 * Modelled on Steam's own news-item modal (§8.4b of
 * docs/ui/device-notes.md): a header (icon, name, tag line),
 * then one "page" at a time — Description, Changelog, Gallery — each with
 * its title as the headline. LB/RB and D-pad/stick Left/Right switch pages
 * (clamped, disabled pages skipped); on the Gallery, Down enters its images,
 * where Left/Right step them (src/gallery.ts). The actions live on the controller
 * buttons: Y = View on <provider>, X = Install, Menu = Release channel
 * (providers with channels), B = close.
 *
 * Description/Changelog are fetched lazily, once per section per modal
 * instance (useLazyResource) — loading/error/empty are three *distinct* rendered
 * states, not collapsed into one: a thrown NetworkError must not render
 * the same as "this addon genuinely has no changelog". Gallery needs no
 * fetch at all — screenshots already arrive on the SearchResult from the
 * same list request that produced this row.
 *
 * Wrapped in Decky's own ModalRoot rather than a bespoke overlay: it
 * supplies the backdrop, the controller/B-button + visible close icon,
 * and the focus-trap that keeps gamepad navigation from reaching
 * anything behind the modal.
 *
 * Y and X live only in Steam's footer legend (DEVICE): the page is a
 * `Field focusable`, so focus sits on the element that carries the legend
 * props. Both actions close the modal; X is absent when `installLabel` is
 * null.
 */
export function AddonDetailsModal({
  result,
  live,
  closeModal,
  releaseHold,
  bannerUrl,
  dependencies,
  relationships,
  news,
  withoutChangelog = false,
  installationId,
}: ModalProps) {
  // Carousel pages. Gallery exists only when the result has screenshots,
  // News only with news; Description/Changelog can't be known to be empty in
  // advance (lazy-fetched per provider), so they keep their empty-state text.
  const relCount = relationshipCount(relationships);
  const newsCount = news?.length ?? 0;
  const pages = SECTIONS.filter(
    (p) =>
      (p.id !== "news" || newsCount > 0) &&
      (p.id !== "changelog" || !withoutChangelog) &&
      (p.id !== GALLERY || result.screenshots.length > 0) &&
      (p.id !== "relationships" || relCount > 0),
  );
  // The page on show, what has focus on it and the Gallery's selected image. The
  // ref mirrors the state for the raw-input handlers, registered once, and
  // takes each change at once, so two presses in one frame both count.
  const [place, setPlaceState] = useState<DetailsPlace<Section>>({
    page: pages[0]!.id,
    focus: "card",
    image: 0,
  });
  const placeRef = useRef(place);
  const setPlace = (next: DetailsPlace<Section>) => {
    placeRef.current = next;
    setPlaceState(next);
  };
  const section = place.page;
  const fullScreen = place.focus === "fullScreen";
  const shotCount = result.screenshots.length;
  // The X action this modal is running (closing when it ends), and an action
  // on this addon pending anywhere (the session's).
  const [running, setRunning] = useState(false);
  const session = useSyncExternalStore(addonSession.subscribe, addonSession.get, addonSession.get);
  const { installLabel, tags, channelMenu, onInstall, pending } = live(session);
  const installing = running || pending;

  const {
    value: description,
    loading: descLoading,
    error: descError,
  } = useLazyResource(() =>
    engine
      .rpc("addons.getDescription", {
        providerId: result.providerId,
        externalId: result.externalId,
      })
      .then((r) => r.description),
  );
  const {
    value: changelog,
    loading: cngLoading,
    error: cngError,
  } = useLazyResource(
    withoutChangelog
      ? null
      : () =>
          engine.rpc("addons.getChangelog", {
            installationId: installationId ?? activeInstallationId(),
            providerId: result.providerId,
            externalId: result.externalId,
          }),
  );
  // With no changelog, the page the source says to read release notes on.
  const notesUrl = !changelog?.changelog ? (changelog?.notesUrl ?? null) : null;

  // Names for a provider's dependency ids, fetched once (the ids alone are
  // what the search result carries).
  const providerRels = relationships?.kind === "provider" && relCount > 0 ? relationships : null;
  const { value: relNames, error: relError } = useLazyResource(
    providerRels &&
      (() =>
        engine
          .rpc("addons.lookup", {
            installationId: activeInstallationId(),
            providerId: providerRels.providerId,
            externalIds: providerRels.items.map((i) => i.externalId),
          })
          .then((r) => r.addons)),
  );
  const selectableIds = pages.map((p) => p.id);
  const activeIndex = Math.max(0, selectableIds.indexOf(section));

  // Images whose full image failed (an error tile in the row and in full
  // screen), and a retry count per image: a retry clears the mark and reloads.
  const [failed, setFailed] = useState<ReadonlySet<number>>(() => new Set());
  const [retries, setRetries] = useState<Record<number, number>>({});
  const loads: GalleryLoads = {
    failed,
    retries,
    fail: (i) => setFailed((f) => new Set(f).add(i)),
  };
  const retryImage = (i: number) => {
    setFailed((f) => {
      const next = new Set(f);
      next.delete(i);
      return next;
    });
    setRetries((r) => ({ ...r, [i]: (r[i] ?? 0) + 1 }));
  };

  /**
   * Moves to `next`, with Steam's move sound when focus moved within the
   * page (into, along or out of the Gallery's images); Steam sounds A and B.
   */
  const go = (next: DetailsPlace<Section>) => {
    const prev = placeRef.current;
    if (next === prev) {
      return;
    }
    if (
      next.page === prev.page &&
      (next.focus === "fullScreen") === (prev.focus === "fullScreen")
    ) {
      playMoveSound();
    }
    setPlace(next);
  };
  /** D-pad Left/Right: turn the page from its card, step the image in the Gallery's images. */
  const sideways = (direction: -1 | 1) =>
    go(moveSideways(placeRef.current, direction, selectableIds, shotCount));
  const openFullScreen = () => go({ ...placeRef.current, focus: "fullScreen" });
  /** B: back to the same image in the row, also when A on the card opened it. */
  const closeFullScreen = () => go({ ...placeRef.current, focus: "images" });
  /**
   * A tap in the row: the selected tile does what A does, another tile is
   * selected. The row peeking in beside another page only shows the Gallery.
   */
  const tapTile = (i: number) => {
    const p = placeRef.current;
    if (p.page !== GALLERY || i !== p.image) {
      go({ page: GALLERY, focus: "images", image: i });
    } else if (failed.has(i)) {
      retryImage(i);
    } else {
      openFullScreen();
    }
  };

  // LB/RB turn the page and D-pad/stick Left/Right move sideways, reusing
  // the plugin's raw-input helpers and their clamp-not-wrap convention.
  // No conflict with the top-level TopNav handler: opening this modal
  // unmounts the whole QAM panel underneath it (see openAddonDetailsModal),
  // which tears down that registration for as long as this one is open.
  // The Gallery's full screen is part of this modal, so these handlers own
  // it too: LB/RB do nothing there (turnPage) and Left/Right stop at the ends.
  const stageRef = useRef<HTMLDivElement>(null);
  const pageEls = useRef<Partial<Record<Section, HTMLDivElement | null>>>({});
  // Touch paging (PC-06): the track moves by transform, not by scrolling, so a
  // sideways swipe is read from the touch itself and turns the page the same
  // way L1/R1 do (same transition). One that starts on the Gallery's row steps
  // its images instead. One finger only.
  const touchStart = useRef<{ x: number; y: number; onRow: boolean } | null>(null);
  const onTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    const onRow = !!(e.target as Element).closest(".wowdeck-gallery-row");
    touchStart.current = e.touches.length === 1 && t ? { x: t.clientX, y: t.clientY, onRow } : null;
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    const start = touchStart.current;
    const t = e.changedTouches[0];
    touchStart.current = null;
    if (!start || !t) {
      return;
    }
    const direction = swipeDirection(t.clientX - start.x, t.clientY - start.y);
    if (direction === 0) {
      return;
    }
    const p = placeRef.current;
    if (p.focus === "fullScreen") {
      sideways(direction);
    } else if (start.onRow && p.page === GALLERY) {
      const from = p.focus === "images" ? p : { ...p, focus: "images" as const };
      go(moveSideways(from, direction, selectableIds, shotCount));
    } else {
      go(turnPage(p, direction, selectableIds));
    }
  };
  useEffect(() => {
    const shoulder = (direction: -1 | 1) =>
      go(turnPage(placeRef.current, direction, selectableIds));
    const offShoulder = registerShoulderNav(
      () => shoulder(-1),
      () => shoulder(1),
    );
    const offDirectional = registerDirectionalNav(
      () => sideways(-1),
      () => sideways(1),
    );
    return () => {
      offShoulder();
      offDirectional();
    };
    // selectableIds' membership only ever depends on the fixed SECTIONS
    // list plus this one result's screenshot, relationship and news counts,
    // which never change for the lifetime of a single modal instance.
  }, [result.screenshots.length, relCount, newsCount, withoutChangelog]);

  useEffect(() => {
    stripModalChrome(stageRef.current);
    return clearModalDimming(stageRef.current);
  }, []);

  // Releases the browse-session hold taken before showModal (PC-09): every way
  // the modal closes unmounts it.
  useEffect(() => releaseHold, []);

  // News-style scrolling: every page is its own vertical scroller, so a
  // neighbouring page keeps its scroll position (DEVICE, §8.4b-2). Raw
  // Up/Down scrolls the way Valve's gamepad-scroll regions do
  // (docs/valve-bpm-scrolling.md §3.3): 30 % of the page per press as a
  // 300–500 ms sine tween, held after 400 ms then every 50 ms, each repeat
  // retargeting from the running tween's target at linear timing — so a held
  // D-pad glides at constant speed (the gallery included).
  // Full screen doesn't scroll the page behind it.
  useEffect(() => {
    return registerDirectScroll(() => (fullScreen ? null : (pageEls.current[section] ?? null)));
  }, [section, fullScreen]);

  const install = async () => {
    if (installing) {
      return;
    }
    setRunning(true);
    try {
      await onInstall();
    } finally {
      setRunning(false);
      closeModal?.();
    }
  };

  const viewOnSource = () => {
    // Only ever opens a URL the provider itself gave us on this exact
    // result (never constructed from addon name/id), using @decky/ui's
    // officially-exported Navigation helper rather than window.open
    // (unavailable/unsupported in this runtime).
    if (result.websiteUrl) {
      Navigation.NavigateToExternalWeb(result.websiteUrl);
      closeModal?.();
    }
  };

  const viewLabel = `View on ${providerLabel(result.providerId)}`;

  /** A link the engine gave (a news item's, a source's notes page) in Steam's browser. */
  const openLink = (url: string) => {
    Navigation.NavigateToExternalWeb(url);
    closeModal?.();
  };

  // A on the News page: the post of the item at the screen's vertical
  // centre, the nearest one with a link.
  const openCentredPost = () => {
    const page = pageEls.current.news;
    if (!page) {
      return;
    }
    const mid = window.innerHeight / 2;
    let best: { link: string; dist: number } | null = null;
    page.querySelectorAll<HTMLElement>("[data-news-link]").forEach((item) => {
      const r = item.getBoundingClientRect();
      const dist = mid < r.top ? r.top - mid : mid > r.bottom ? mid - r.bottom : 0;
      if (!best || dist < best.dist) {
        best = { link: item.dataset.newsLink!, dist };
      }
    });
    if (best) {
      openLink((best as { link: string }).link);
    }
  };
  const newsHasLinks = !!news?.some((n) => n.link);

  // Carried by the page `Field`, the one focus target, so the
  // Y/X actions show in Steam's footer on every page.
  const legendProps = {
    onOptionsActionDescription: result.websiteUrl ? viewLabel : undefined,
    onOptionsButton: result.websiteUrl ? viewOnSource : undefined,
    onSecondaryActionDescription: installLabel
      ? installing
        ? `${installLabel}…`
        : installLabel
      : undefined,
    onSecondaryButton: installLabel ? install : undefined,
    onMenuActionDescription: channelMenu && !installing ? "Release channel" : undefined,
    onMenuButton: channelMenu && !installing ? () => channelMenu(() => closeModal?.()) : undefined,
  };

  // The page is one focus target, so Steam treats every D-pad press as a
  // failed move and rings its "can't move" bell, even while we scroll. Like
  // Steam's own ScrollPanel: return true (handled, no sound) while the page
  // can still scroll, page or step the Gallery that way, or enter or leave its
  // images; false at the edge, so Steam's navigation runs, finds nothing and
  // rings once (guide S29). Held presses at
  // an edge are swallowed: one bell per press. Scrolling and paging themselves
  // stay with the direct-scroll and directional handlers above. The Up/Down
  // test reads the scroll TWEEN's target, not the live scrollTop (which lags
  // behind the running animation): at the target's edge a press must ring at
  // once, not after the last tween settles (§3.1's target trick). Left/Right
  // read the rendered `place`, the state before this press, as the page
  // answer always has (D-3b): the raw handlers move `placeRef` but haven't
  // re-rendered yet.
  const onGamepadDirection = (evt: GamepadEvent): boolean => {
    const { button, is_repeat } = evt.detail;
    let canMove: boolean;
    if (button === GamepadButton.DIR_UP || button === GamepadButton.DIR_DOWN) {
      // Into or out of the Gallery's images, on a fresh press only: a held
      // one just scrolls. The press scrolls the page too, as on every page.
      const next = moveVertically(placeRef.current, button === GamepadButton.DIR_UP ? -1 : 1);
      if (next !== placeRef.current && !is_repeat) {
        go(next);
        return true;
      }
      // Full screen never scrolls: Up/Down only ring.
      const page = fullScreen ? null : pageEls.current[section];
      canMove =
        !!page &&
        canScroll(button === GamepadButton.DIR_UP ? "up" : "down", {
          scrollTop: scrollTweenTarget(page),
          scrollHeight: page.scrollHeight,
          clientHeight: page.clientHeight,
        });
    } else if (button === GamepadButton.DIR_LEFT || button === GamepadButton.DIR_RIGHT) {
      const direction = button === GamepadButton.DIR_LEFT ? -1 : 1;
      canMove = moveSideways(place, direction, selectableIds, shotCount) !== place;
    } else {
      return false;
    }
    return canMove || !!is_repeat;
  };

  // The page's A action: the Gallery opens full screen (Retry on a failed
  // image, nothing else in full screen), News opens a post, an empty
  // Changelog opens the source's notes page.
  const okAction =
    section === GALLERY
      ? failed.has(place.image)
        ? { onOKActionDescription: "Retry", onOKButton: () => retryImage(place.image) }
        : fullScreen
          ? // No A entry in the footer, as on Valve's store tiles (DEVICE: without
            // a description Steam names A "Select").
            { onOKActionDescription: "" }
          : { onOKActionDescription: "Full screen", onOKButton: openFullScreen }
      : section === "news" && newsHasLinks
        ? { onOKActionDescription: "Read the post", onOKButton: openCentredPost }
        : section === "changelog" && notesUrl
          ? { onOKActionDescription: linkLabel(notesUrl), onOKButton: () => openLink(notesUrl) }
          : {};

  return (
    <ModalRoot onCancel={closeModal} closeModal={closeModal} bAllowFullSize>
      <style>{wowdeckSharedStyleCss() + DETAILS_STAGE_CSS + detailsGalleryCss(STAGE_TOP_PX)}</style>
      <Field
        focusable
        highlightOnFocus={false}
        padding="none"
        bottomSeparator="none"
        childrenLayout="below"
        childrenContainerWidth="max"
        className="wowdeck-details-stage"
        {...legendProps}
        // B in full screen goes back to the row; the Field takes it before
        // ModalRoot, which would close Details (as the Install WoW wizard's Back).
        {...(fullScreen
          ? { onCancelButton: closeFullScreen, onCancelActionDescription: "Back" }
          : {})}
        onGamepadDirection={onGamepadDirection as (evt: GamepadEvent) => void}
        {...okAction}
      >
        <div
          ref={stageRef}
          className="wowdeck-root wowdeck-details-backdrop"
          onTouchStart={onTouchStart}
          onTouchEnd={onTouchEnd}
          onTouchCancel={() => (touchStart.current = null)}
        >
          <div
            className="wowdeck-details-track"
            style={{ ["--wowdeck-page-index" as string]: activeIndex }}
          >
            {pages.map((p) => (
              <div
                key={p.id}
                ref={(el) => {
                  pageEls.current[p.id] = el;
                }}
                className="wowdeck-details-page"
              >
                <div
                  className={
                    p.id !== section
                      ? "wowdeck-details-card"
                      : place.focus === "card"
                        ? "wowdeck-details-card on ring"
                        : "wowdeck-details-card on"
                  }
                >
                  {bannerUrl && p.id === "description" && (
                    <img
                      src={bannerUrl}
                      alt=""
                      style={{
                        display: "block",
                        width: "100%",
                        aspectRatio: "635 / 214",
                        objectFit: "cover",
                      }}
                      onError={(e) => {
                        (e.currentTarget as HTMLImageElement).style.display = "none";
                      }}
                    />
                  )}
                  <div className="wowdeck-details-header">
                    <AddonDetailsIdentity result={result} tags={tags} dependencies={dependencies} />
                    <div
                      style={{
                        // Steam's news headline: 24 px / 500, 36 px line (§8.4b-2).
                        fontSize: "24px",
                        fontWeight: 500,
                        lineHeight: "36px",
                        marginTop: "12px",
                      }}
                    >
                      {p.label}
                    </div>
                  </div>
                  <div className="wowdeck-details-body">
                    {p.id === "news" && news && <NewsSection news={news} onLink={openLink} />}
                    {p.id === "description" && (
                      <DetailsText
                        loading={descLoading}
                        error={descError}
                        text={description}
                        emptyLabel="No description available."
                      />
                    )}
                    {p.id === "changelog" && (
                      <DetailsText
                        loading={cngLoading}
                        error={cngError}
                        text={changelog?.changelog ?? null}
                        emptyLabel="No changelog available."
                        emptyLink={notesUrl ? { url: notesUrl, onOpen: openLink } : undefined}
                      />
                    )}
                    {p.id === "relationships" && relationships && (
                      <RelationshipsSection
                        groups={relationshipGroups(relationships, relNames)}
                        loading={relationships.kind === "provider" && !relNames && !relError}
                        error={relError}
                      />
                    )}
                    {p.id === GALLERY && (
                      <GalleryRow
                        screenshots={result.screenshots}
                        selected={place.image}
                        focused={section === GALLERY && place.focus === "images"}
                        loads={loads}
                        onTapTile={tapTile}
                      />
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
          <div className="wowdeck-details-dots">
            {pages.map((p) => (
              <span key={p.id} className={p.id === section ? "on" : undefined} />
            ))}
          </div>
          {fullScreen && section === GALLERY && (
            <GalleryFullScreen
              screenshots={result.screenshots}
              selected={place.image}
              loads={loads}
            />
          )}
        </div>
      </Field>
    </ModalRoot>
  );
}

/**
 * The Relationships page (WF-11): dependencies grouped as on CurseForge's
 * website, each with what it means here, a thumbnail when the provider has
 * one, and whether it is installed (or missing, for an installed addon).
 * Read-only, like the other pages: the page is one focus target.
 */
function RelationshipsSection({
  groups,
  loading,
  error,
}: {
  groups: RelationshipGroup[];
  loading: boolean;
  error: string | null;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
      {loading && <span style={descriptionStyle}>Loading…</span>}
      {error && (
        <span style={{ ...descriptionStyle, color: STEAM.danger }}>
          Couldn't load the names. Try again later.
        </span>
      )}
      {groups.map((g) => (
        <div key={g.title}>
          <div style={{ fontSize: "19px", fontWeight: "bold" }}>{g.title}</div>
          <div style={{ ...descriptionStyle, margin: "2px 0 8px" }}>{g.note}</div>
          {g.rows.map((r) => (
            <div
              key={r.key}
              style={{ display: "flex", alignItems: "center", gap: "12px", padding: "6px 0" }}
            >
              {r.thumbnailUrl ? (
                <img
                  src={r.thumbnailUrl}
                  alt=""
                  style={{ width: "32px", height: "32px", borderRadius: "2px", objectFit: "cover" }}
                />
              ) : (
                <span style={{ width: "32px", height: "32px", flexShrink: 0 }} />
              )}
              <span style={{ flex: 1, minWidth: 0 }}>{r.name}</span>
              {r.tag && (
                <span
                  className="wowdeck-status-tag"
                  style={r.tag === "Missing" ? { color: STEAM.warning } : undefined}
                >
                  {r.tag}
                </span>
              )}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/** "Open tradeskillmaster.com": a link button's label, from the URL the engine gave. */
function linkLabel(url: string): string {
  try {
    return `Open ${new URL(url).host.replace(/^www\./, "")}`;
  } catch {
    return "Open website";
  }
}

/**
 * A pointer-only link button inside a page: the page is the one focus
 * target (S9), so its A action opens the same link from the controller.
 */
function PageLink({
  url,
  onOpen,
  label,
}: {
  url: string;
  onOpen: (url: string) => void;
  label: string;
}) {
  return (
    <DialogButton
      focusable={false}
      style={{ minWidth: 0, width: "auto", marginTop: "12px", padding: "8px 16px" }}
      onClick={() => onOpen(url)}
    >
      {label}
    </DialogButton>
  );
}

/**
 * The News page (#510): TradeSkillMaster's news items, newest first, each
 * its title, date and text as plain text (never Markdown or HTML: the engine
 * already removed TSM's markup), and a button for its post when it has an
 * https link. Read-only, like the other pages.
 */
function NewsSection({
  news,
  onLink,
}: {
  news: TradeSkillMasterNewsItem[];
  onLink: (url: string) => void;
}) {
  const now = new Date();
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "24px" }}>
      {news.map((n, i) => (
        <div key={`${n.publishedAt}:${i}`} data-news-link={n.link ?? undefined}>
          <div style={{ fontSize: "19px", fontWeight: "bold" }}>{n.title}</div>
          <div style={{ ...descriptionStyle, margin: "2px 0 8px" }}>
            {dayMonth(new Date(n.publishedAt * 1000), now)}
          </div>
          <div style={{ whiteSpace: "pre-line", overflowWrap: "anywhere" }}>{n.text}</div>
          {n.link && <PageLink url={n.link} onOpen={onLink} label="Read the post" />}
        </div>
      ))}
    </div>
  );
}

/**
 * One section's text (description / changelog) in the three states anything
 * lazily fetched can be in (modal comment above; shared with the detail
 * pane's body, UI-02 ticket 03).
 */
function DetailsText({
  loading,
  error,
  text,
  emptyLabel,
  emptyLink,
}: {
  loading: boolean;
  error: string | null;
  text: string | null;
  emptyLabel: string;
  /** Where to read instead, offered in the empty state (the source's notes page). */
  emptyLink?: { url: string; onOpen: (url: string) => void };
}) {
  if (loading) {
    return <span style={{ ...descriptionStyle }}>Loading…</span>;
  }
  if (error) {
    return (
      <span style={{ ...descriptionStyle, color: STEAM.danger }}>
        Couldn't load this page. Try again later.
      </span>
    );
  }
  if (!text) {
    return (
      <>
        <span style={{ ...descriptionStyle }}>{emptyLabel}</span>
        {emptyLink && (
          <div>
            <PageLink
              url={emptyLink.url}
              onOpen={emptyLink.onOpen}
              label={linkLabel(emptyLink.url)}
            />
          </div>
        )}
      </>
    );
  }
  // GitHub READMEs/release notes and WowInterface descriptions are real
  // Markdown — rendered here via renderMarkdownToSafeHtml (marked +
  // DOMPurify, see src/markdown.ts), never raw/unsanitized: this is
  // third-party text from an arbitrary repo or addon listing, not
  // something this project authored.
  //
  // Links inside the rendered HTML are pointer-only (U-18): Steam's own
  // news view has the same limit, so there is deliberately no gamepad
  // links row. No scroll container here: the whole modal page scrolls.
  return <SafeMarkdown markdown={text} />;
}

/** What a caller gives: the modal wires its own closing and session hold. */
export type OpenAddonDetailsModalProps = Omit<ModalProps, "closeModal" | "releaseHold">;

/**
 * Details of a provider result (Get Addons, Find online source): the
 * required-dependency count and the Relationships page come from the
 * provider's own answer.
 */
export function resultDetails(
  result: SearchResult,
): Pick<OpenAddonDetailsModalProps, "result" | "dependencies" | "relationships"> {
  return {
    result,
    dependencies: dependencyNote({ count: result.requiredDependencies ?? 0 }),
    relationships: {
      kind: "provider",
      providerId: result.providerId,
      items: result.relationships ?? [],
    },
  };
}

/**
 * Opens the Details modal for one addon result. The element's `closeModal`
 * needs the `Close` that `showModal` returns only afterwards, so it reads it
 * through a closure. `bHideMainWindowForPopouts: false` restores showModal's
 * default, which passing our own props object replaces. Any modal unmounts
 * the QAM panel underneath (guide G4); the state that must survive lives in
 * module stores.
 */
/** A Details still reading its extras: a second press meanwhile opens no second modal. */
let readingExtras = false;

export function openAddonDetailsModal(
  props: OpenAddonDetailsModalProps,
  /** More pages' content read first (detailsExtras); the modal opens once it is in. */
  extras: DetailsExtras | Promise<DetailsExtras> = {},
): void {
  if (extras instanceof Promise && readingExtras) {
    return;
  }
  let modalResult: { Close(): void } | undefined;
  const close = () => modalResult?.Close();
  // Taken before showModal, and before any read: showing the modal hides
  // the QAM, and that hide must find the hold already in place (PC-09).
  const releaseHold = holdBrowseSessionForModal();
  const show = (more: DetailsExtras) => {
    const element = (
      <AddonDetailsModal {...props} {...more} closeModal={close} releaseHold={releaseHold} />
    );
    modalResult = showModal(element, window, {
      strTitle: props.result.name,
      bHideMainWindowForPopouts: false,
    });
  };
  if (extras instanceof Promise) {
    readingExtras = true;
    // No modal if the read fails: the hold goes with it.
    void extras.then(show, releaseHold).finally(() => {
      readingExtras = false;
    });
  } else {
    show(extras);
  }
}
