import { RowSpinner } from "./RowGlyph";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { openFilePicker } from "@decky/api";
import { DialogButton, Field, Focusable, PanelSectionRow, Spinner, TextField } from "@decky/ui";
import type { ArchivePreview, Installation, ProviderInfo, SearchResult } from "../types";
import { engine } from "../engineLink";
import { installationLabel, searchHelperText } from "../search";
import { browseFocusView, popupOpening } from "../browseSessionState";
import { sourceOffNotice, zeroCapabilityScreen } from "../sourceAccess";
import {
  type ListDestinationId,
  browseRequests,
  listDestination,
  searchDestination,
  setUrl,
  urlDestination,
} from "../browseDestinations";
import {
  FILE_FOCUS,
  conflictWarning,
  fileImport,
  installArchive,
  installBlocked,
  installLabel,
  installedLabel,
  removeConflicting,
  takeOwedFocus,
  takeoverWarning,
} from "../fileImportState";
import { requestFocus } from "../focusMemory";
import { confirmRemoveAddon } from "./confirmRemove";
import { toastError } from "../toast";
import { Warning, WarningLine } from "./Warning";
import { browseArchive } from "../archivePicker";
import { hasMore } from "../loadMore";
import { activeInstallationId, addonSession } from "../session";
import { resultActions, type ResultActionsDeps } from "../resultActions";
import { resultKey, recoveryNeededFor } from "../addonSession";
import { settingsStore } from "../settings";
import { STEAM, descriptionStyle } from "../steamTheme";
import { AddonResultRow } from "./AddonResultRow";
import { ZeroCapabilityScreen } from "./ZeroCapabilityScreen";
import { FocusSlot, focusTarget } from "./FocusSlot";
import { revealRemembered } from "../focusMemory";
import { openAddonDetailsModal, resultDetails } from "./AddonDetailsModal";
import { showAddonMenu } from "./addonMenu";
import { showChoiceMenu } from "./choiceMenu";
import { requireInstallation } from "./requireInstallation";
import { hideOnScreenKeyboard } from "../steamDom/virtualKeyboard";

/**
 * The four browse destinations (Search, Latest, Popular, Manual Install) and
 * their result rows: the one browse code path, rendered in the QAM's Get
 * Addons pane (UI-02 rev 2). Everything here is chrome-agnostic; the QAM tab
 * owns the destination list and the pane around it.
 */

/**
 * What Get Addons needs to act on its sources (GetAddonsTab owns them): the
 * list, and the one way out of a source problem — the jump to Options, the
 * only place a source is turned on (the zero-capability screen's button and
 * Manual Install's off-source notice under a link result).
 */
export interface SourceControls {
  openInstallations: () => void;
  providers: ProviderInfo[];
  /** The sources have loaded (or failed to): the capability decision is final. */
  loaded: boolean;
  /** Open Options' sources section, marking these provider ids. */
  openSources: (marked: readonly string[]) => void;
}

export function Status({ text, tone }: { text: string; tone?: "error" | "warning" | "positive" }) {
  const color =
    tone === "error"
      ? STEAM.danger
      : tone === "warning"
        ? STEAM.warning
        : tone === "positive"
          ? STEAM.positive
          : STEAM.textMuted;
  return <div style={{ ...descriptionStyle, color }}>{text}</div>;
}

/**
 * Opening a result's menus: Release channel, or an installed addon's own
 * actions. A menu hides the QAM window; that is not a close.
 */
const resultDeps = (onFindInstallations: () => void): ResultActionsDeps => ({
  requireInstallation: () => requireInstallation(onFindInstallations),
  actions: addonSession.actions,
  showChannelMenu: (choices, pick) => {
    popupOpening();
    showChoiceMenu("Release channel", choices, undefined, pick);
  },
  showAddonMenu: (addon, actions, anchor) =>
    showAddonMenu(addon, actions, anchor, { fromBrowse: true }),
  autoUpdate: () => settingsStore.get().settings.autoUpdate,
});

/** Details for a result, following the session's state while it is open. */
const openResultDetails = (r: SearchResult, onFindInstallations: () => void) => {
  const deps = resultDeps(onFindInstallations);
  openAddonDetailsModal({ ...resultDetails(r), live: (state) => resultActions(state, r, deps) });
};

/**
 * Result rows with one install path. Whether a result is installing lives in
 * the addon session, so it survives Details, menus and a remounted QAM.
 */
export function ResultList({
  results,
  view,
  onFindInstallations,
}: {
  results: SearchResult[];
  view?: string;
  onFindInstallations: () => void;
}) {
  // My Addons' list says what is installed, however it got there.
  const state = useSyncExternalStore(addonSession.subscribe, addonSession.get);
  return (
    <>
      {results.map((r) => {
        const key = resultKey(r);
        const { pending, tags, installLabel, onInstall, rowMenu } = resultActions(
          state,
          r,
          resultDeps(onFindInstallations),
        );
        return (
          <PanelSectionRow key={key}>
            <AddonResultRow
              memory={view ? focusTarget(view, key) : undefined}
              result={r}
              installing={pending}
              tags={tags}
              installLabel={installLabel}
              onInstall={() => void onInstall()}
              menu={rowMenu}
              onDetails={() => openResultDetails(r, onFindInstallations)}
            />
          </PanelSectionRow>
        );
      })}
    </>
  );
}

export function SearchTab({
  sources,
  installation,
}: {
  sources: SourceControls;
  installation: Installation | null;
}) {
  const { query, results, searching, outcome } = useSyncExternalStore(
    searchDestination.subscribe,
    searchDestination.get,
  );
  // Nothing that searches by name is in use: the pane shows the same guidance
  // screen as Latest and Popular, naming the sources that can search (story
  // 20). Before the sources load there is no answer yet, so the box stays
  // usable and the engine decides.
  const screen = sources.loaded ? zeroCapabilityScreen("nameSearch", sources.providers) : null;
  if (screen) {
    return <ZeroCapabilityScreen screen={screen} onOpenSources={sources.openSources} />;
  }

  // Enter on the on-screen keyboard runs the search; close the keyboard so
  // the results it would cover show.
  const doSearch = () => {
    hideOnScreenKeyboard();
    return browseRequests.runSearch(activeInstallationId());
  };
  const helper = searchHelperText(sources.providers, installationLabel(installation));

  return (
    <>
      <PanelSectionRow>
        <Field
          label="Search addons"
          description={
            outcome.kind !== "none" ? (
              <Status text={outcome.text} tone={outcome.kind === "error" ? "error" : undefined} />
            ) : results === null ? (
              <Status text={helper} />
            ) : undefined
          }
          childrenLayout="below"
          childrenContainerWidth="max"
        >
          <Focusable flow-children="row" style={{ display: "flex", gap: "8px" }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <TextField
                value={query}
                onChange={(e) => searchDestination.patch({ query: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    void doSearch();
                  }
                }}
              />
            </div>
            <DialogButton
              style={{ minWidth: 0, width: "auto" }}
              disabled={searching || !query.trim()}
              onClick={doSearch}
            >
              {searching ? <Spinner style={{ width: "1em" }} /> : "Search"}
            </DialogButton>
          </Focusable>
        </Field>
      </PanelSectionRow>
      {results && (
        <ResultList
          results={results}
          view={browseFocusView("search")}
          onFindInstallations={sources.openInstallations}
        />
      )}
    </>
  );
}

/** A list that loads LOAD_MORE_PAGE_SIZE at a time (browseDestinations.ts). */
export function ListTab({
  onFindInstallations,
  destination,
  emptyText = "No addons found.",
  view,
}: {
  onFindInstallations: () => void;
  destination: ListDestinationId;
  emptyText?: string;
  /** Focus-memory view (browseSessionState.browseFocusView) to keep the list's place. */
  view?: string;
}) {
  const list = listDestination(destination);
  const state = useSyncExternalStore(list.subscribe, list.get);
  const { loading, error } = state;
  const listRef = useRef<HTMLDivElement>(null);
  // Index of the first row a "Load more" adds: focus goes there afterwards,
  // just below where the user was (guide S21).
  const focusAfterLoad = useRef<number | null>(null);

  useEffect(() => {
    const index = focusAfterLoad.current;
    if (loading || index === null) {
      return;
    }
    focusAfterLoad.current = null;
    const row = listRef.current?.querySelectorAll<HTMLElement>(".wowdeck-result-row")[index];
    // After Steam has added the new rows to its navigation tree; a timer, not
    // requestAnimationFrame (guide G7). Steam's own scroller then keeps the
    // scroll buffer around it.
    if (row) {
      setTimeout(() => row.focus(), 0);
    }
  }, [loading]);

  const fetchMore = () => void browseRequests.loadMore(activeInstallationId(), destination);

  const onLoadMore = () => {
    if (loading) {
      return;
    }
    focusAfterLoad.current = state.results.length;
    fetchMore();
  };

  useEffect(() => {
    if (!state.loaded) {
      fetchMore();
    }
    // Load once per reset; `list` is a stable module object.
  }, [state.loaded]);

  // The pane's scroll container survives destination swaps, so a list that is
  // shown again would open at the previous destination's offset and jump when
  // focus was restored. Reveal the remembered row (without focusing it) on
  // mount and once the first page is in.
  useEffect(() => {
    if (view) {
      revealRemembered(view);
    }
  }, [view, state.loaded]);

  const canLoadMore =
    !error && state.loaded && hasMore(state.results.length, state.totalCount, state.lastPageSize);

  return (
    <div ref={listRef}>
      <ResultList results={state.results} view={view} onFindInstallations={onFindInstallations} />
      {error && (
        <PanelSectionRow>
          <Field
            focusable
            label="Retry"
            description={<Status text={error} tone="error" />}
            // Like Load more: focus goes to the first row it brings (the Retry
            // row itself goes away).
            onClick={onLoadMore}
          />
        </PanelSectionRow>
      )}
      {!error && state.loaded && state.results.length === 0 && <Status text={emptyText} />}
      {loading && !canLoadMore && (
        <Spinner style={{ width: "1.5em", margin: "12px auto", display: "block" }} />
      )}
      {/* Stays mounted while loading (spinner inside): removing the focused
          row made Steam move focus to the top of the page. */}
      {canLoadMore && (
        <PanelSectionRow>
          <Field
            focusable
            label={loading ? "Loading…" : "Load more"}
            description={<Status text={`${state.results.length} shown`} />}
            onClick={onLoadMore}
          >
            {loading ? <RowSpinner /> : null}
          </Field>
        </PanelSectionRow>
      )}
    </div>
  );
}

export function ManualInstallTab({ sources }: { sources: SourceControls }) {
  const { url, resolving, resolved, error } = useSyncExternalStore(
    urlDestination.subscribe,
    urlDestination.get,
  );
  const resolve = () => {
    hideOnScreenKeyboard();
    return browseRequests.resolveUrl(activeInstallationId());
  };
  const view = browseFocusView("url");

  return (
    <>
      <PanelSectionRow>
        <Field
          label="From a link"
          description={
            error ? (
              <Status text={error} tone="error" />
            ) : (
              <Status text="A GitHub repository URL, owner/repository or github:owner/repository, a WoWInterface addon URL, or a direct link to a .zip, .rar or .7z file" />
            )
          }
          childrenLayout="below"
          childrenContainerWidth="max"
        >
          <Focusable flow-children="row" style={{ display: "flex", gap: "8px" }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <TextField
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    void resolve();
                  }
                }}
              />
            </div>
            <DialogButton
              style={{ minWidth: 0, width: "auto" }}
              disabled={resolving || !url.trim()}
              onClick={resolve}
            >
              {resolving ? <Spinner style={{ width: "1em" }} /> : "Look up"}
            </DialogButton>
          </Focusable>
        </Field>
      </PanelSectionRow>
      <FileImportSection view={view} onFindInstallations={sources.openInstallations} />
      {resolved && (
        <ResultList
          results={[resolved]}
          view={view}
          onFindInstallations={sources.openInstallations}
        />
      )}
      {resolved && <SourceOffNotice sources={sources} providerId={resolved.providerId} />}
    </>
  );
}

/** The preview card's one line under the addon's name. */
function previewLine(p: ArchivePreview): string {
  const bits = [
    p.author ? `by ${p.author}` : "",
    p.version ? `version ${p.version}` : "",
    `${p.folders.length} addon folder${p.folders.length === 1 ? "" : "s"}`,
  ].filter(Boolean);
  return `${bits.join(" · ")} · ${p.fileName}`;
}

/**
 * Manual Install's From a file (spec: install-from-file): pick an archive
 * with Steam's own file picker, see what the engine found in it, install
 * with one more press. All state lives in the module store
 * (fileImportState.ts) so the picker's popup — which unmounts the whole
 * panel — interrupts nothing; every outcome renders inline here, never a
 * modal.
 */
function FileImportSection({
  view,
  onFindInstallations,
}: {
  view: string;
  onFindInstallations: () => void;
}) {
  const file = useSyncExternalStore(fileImport.subscribe, fileImport.get);
  const locked =
    recoveryNeededFor(useSyncExternalStore(addonSession.subscribe, addonSession.get)) !== null;
  const busy =
    file.phase === "picking" || file.phase === "inspecting" || file.phase === "installing";
  // A failed pick has no preview card yet, so its error takes the helper
  // line's place; a failed install keeps the card and shows it there.
  const pickFailed = file.phase === "error" && !file.preview;

  const browse = () => {
    void browseArchive(
      openFilePicker,
      (path) =>
        engine.rpc("addons.inspectArchive", { installationId: activeInstallationId(), path }),
      view,
    );
  };

  const install = () => {
    const { preview } = fileImport.get();
    if (!preview) {
      return;
    }
    const installationId = activeInstallationId();
    void installArchive(
      // The addon session owns an install it didn't start: switching waits
      // for it, and the shown list is read again when it settles.
      (pair) =>
        addonSession.installElsewhere(installationId, () =>
          engine.rpc("addons.install", { installationId, ...pair }),
        ),
      () => requireInstallation(onFindInstallations),
    );
  };

  // A settled turn asks for focus before its answer renders. Ask again after
  // the render that shows it: Install is enabled by then, and a conflict's
  // rows, one of which may hold Steam's focus, are gone (#132). On mount the
  // debt is dropped: a remount puts focus back itself (GetAddonsTab), and
  // entering Manual Install from the list must not pull focus into the pane.
  const mounted = useRef(false);
  useEffect(() => {
    const key = takeOwedFocus();
    if (mounted.current && key) {
      requestFocus(view, key);
    }
    mounted.current = true;
  }, [file]);

  const takeover = file.preview && takeoverWarning(file.preview);
  const conflict = file.preview && file.phase !== "success" ? conflictWarning(file.preview) : null;

  // A conflict row's Remove: the normal Remove flow with its confirmation,
  // then the card checks the same file again (#130). A rejection the
  // Remove flow's own toasts did not cover gets a toast here.
  const removeConflict = async (addonId: string) => {
    const recheck = (remove: () => Promise<void>, name: string) =>
      void removeConflicting(
        remove,
        (path) =>
          engine.rpc("addons.inspectArchive", { installationId: activeInstallationId(), path }),
        (key) => requestFocus(view, key),
      ).catch((e) => toastError(`Couldn't remove ${name}`, e));
    const find = () => addonSession.get().addons.find((a) => a.id === addonId);
    if (!find()) {
      // Not in the list read yet (My Addons never opened): read it first.
      try {
        await addonSession.reloadAddons();
      } catch (e) {
        toastError("Couldn't load addons", e);
        return;
      }
    }
    const addon = find();
    if (!addon) {
      // Gone already: the card's answer is out of date, check the file again.
      recheck(async () => {}, "the addon");
      return;
    }
    confirmRemoveAddon(
      addon,
      (removeLibraries) =>
        recheck(() => addonSession.actions.remove(addon, removeLibraries), addon.name),
      { holdBrowseSession: true },
    );
  };

  const installButton = file.preview && (
    <FocusSlot view={view} id={FILE_FOCUS.install}>
      <DialogButton
        style={{ minWidth: 0, width: "auto" }}
        disabled={busy || locked || installBlocked(file.preview)}
        onClick={install}
      >
        {file.phase === "installing" ? (
          <Spinner style={{ width: "1em" }} />
        ) : (
          installLabel(file.preview)
        )}
      </DialogButton>
    </FocusSlot>
  );

  return (
    <>
      <PanelSectionRow>
        <Field
          label="From a file"
          description={
            <>
              <Status
                text={
                  pickFailed && file.error
                    ? file.error
                    : "Pick a .zip, .rar or .7z archive on this Deck. Downloads, a USB stick and the SD card all work"
                }
                tone={pickFailed ? "error" : undefined}
              />
              <Status text="Only install archives from sources you trust" />
            </>
          }
          childrenLayout="below"
          childrenContainerWidth="max"
        >
          <FocusSlot view={view} id={FILE_FOCUS.browse}>
            <DialogButton style={{ minWidth: 0, width: "auto" }} disabled={busy} onClick={browse}>
              {file.phase === "picking" || (file.phase === "inspecting" && !file.preview) ? (
                <Spinner style={{ width: "1em" }} />
              ) : (
                "Browse…"
              )}
            </DialogButton>
          </FocusSlot>
        </Field>
      </PanelSectionRow>
      {file.preview && (
        <PanelSectionRow>
          <Field
            label={file.preview.name}
            description={
              <>
                <Status text={previewLine(file.preview)} />
                {takeover && file.phase !== "success" && (
                  <Warning heading={takeover.heading}>
                    <WarningLine text={takeover.detail} />
                  </Warning>
                )}
                {conflict && (
                  <Warning heading={conflict.heading}>
                    <WarningLine text={conflict.detail} />
                  </Warning>
                )}
                {file.phase === "error" && file.error && <Status text={file.error} tone="error" />}
                {file.phase === "success" && (
                  <>
                    <Status text={installedLabel(file.preview)} tone="positive" />
                    <Status text="It shows as a Local file install in My Addons and never checks for updates" />
                  </>
                )}
              </>
            }
            childrenLayout="below"
            childrenContainerWidth="max"
          >
            {/* One column whether or not the file conflicts: Install keeps
                its place in it, so a Remove that leaves one match enables
                the same Install Steam already knows instead of mounting a
                new one (#132). */}
            <Focusable
              flow-children="column"
              style={{ display: "flex", flexDirection: "column", gap: "10px" }}
            >
              {conflict?.rows.map((row) => (
                <div
                  key={row.addonId}
                  style={{ display: "flex", alignItems: "center", gap: "8px" }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ ...descriptionStyle, color: STEAM.text }}>{row.name}</div>
                    <WarningLine text={row.uses} level={1} />
                  </div>
                  <FocusSlot view={view} id={FILE_FOCUS.conflictRemove(row.addonId)}>
                    <DialogButton
                      style={{ minWidth: 0, width: "auto" }}
                      disabled={busy || locked}
                      onClick={() => void removeConflict(row.addonId)}
                    >
                      Remove
                    </DialogButton>
                  </FocusSlot>
                </div>
              ))}
              {installButton}
            </Focusable>
          </Field>
        </PanelSectionRow>
      )}
    </>
  );
}

/**
 * Under a From URL result whose source is turned off: it installs, but is not
 * checked for updates until the source is on. Said before the install, with
 * the way to fix it: the Options jump marking that source, like the
 * zero-capability screen (story 18: nothing in Get Addons turns a source on).
 */
function SourceOffNotice({ sources, providerId }: { sources: SourceControls; providerId: string }) {
  const notice = sourceOffNotice(sources.providers, providerId);
  if (!notice) {
    return null;
  }
  return (
    <PanelSectionRow>
      <Field
        focusable
        label="Open addon sources"
        description={<Status text={notice} tone="warning" />}
        onClick={() => sources.openSources([providerId])}
        onOKActionDescription="Open addon sources"
      />
    </PanelSectionRow>
  );
}
