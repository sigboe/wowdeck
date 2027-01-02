import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  DialogButton,
  Field,
  Focusable,
  PanelSection,
  PanelSectionRow,
  Spinner,
  ToggleField,
} from "@decky/ui";
import { FaEllipsisH, FaFilter, FaSync } from "react-icons/fa";
import type { Addon } from "../types";
import {
  addonActions,
  addonRowDescription,
  canQuickUpdate,
  isNeverTouched,
  filterAddons,
  isLibrary,
  isUnneededLibrary,
  isUnmanaged,
  rowQuickAction,
  sortAddons,
} from "../addonRow";
import { checkProgressFacts, RECOVERY_NOTE, updateAllRow } from "../text";
import { toastError } from "../toast";
import { UpdateAllRow } from "./UpdateAllRow";
import { STEAM, descriptionStyle } from "../steamTheme";
import { MY_ADDONS_FIRST_ROW, QAM_VIEW } from "../qamState";
import { myAddonsFirstStop } from "../myAddonsFirstStop";
import { addonSession } from "../session";
import { recoveryNeededFor } from "../addonSession";
import { settingsStore } from "../settings";
import { useRemovedRowFocus } from "../firstFocus";
import { forgetFocus, rememberedFocus } from "../focusMemory";
import { FocusSlot, focusTarget, useRefocusWhenLost, useRestoreFocus } from "./FocusSlot";
import { runAddonAction, showAddonMenu } from "./addonMenu";
import { openFilterAddonsModal } from "./FilterAddonsModal";
import { channelTag } from "../releaseChannel";
import { checkProgress } from "../checkProgress";
import { FactLine } from "./FactLine";

interface Props {
  addons: Addon[];
  loading: boolean;
  /** Focus the last used row again on mount, or the first button (guide S21). */
  restoreRows: boolean;
  /** More than one installation: Update all offers "all installations" (WF-13). */
  multipleInstallations: boolean;
}

const VIEW = QAM_VIEW.installed;

/** An addon row's key in the focus memory. */
const rowKey = (addon: Addon) => `addon:${addon.id}`;

/**
 * My Addons in Steam's list model (guide S14-S16): every addon is ONE focus
 * stop, a native QAM row (Field) with name, provider and version. A opens
 * Details, X updates when an update is offered, and the Menu button (or the
 * on-screen ⋯ for touch) opens Steam's context menu with every action. This
 * replaces the four-button rows and the fixed-column/MAINTAIN_X navigation they
 * needed. Not yet verified on a Deck.
 */
export function InstalledView({ addons, loading, restoreRows, multipleInstallations }: Props) {
  // Module scope (addonSession.ts): a context menu or modal unmounts the
  // panel (G4) while the action it started keeps running.
  const state = useSyncExternalStore(addonSession.subscribe, addonSession.get);
  const { busy, updatingAll, showIgnored, filter, addonsUnverified, addonList } = state;
  // Until the list is read, nothing here counts or judges it (#539).
  const read = addonList === "read";
  const reading = loading || addonList === "waiting";
  // Recovery required (#107): the engine refuses addon changes here, so they're off.
  const locked = recoveryNeededFor(state) !== null;
  const { settings } = useSyncExternalStore(settingsStore.subscribe, settingsStore.get);
  // Where a running check is, whichever surface started it (#398): shown after 2 s.
  const progress = useSyncExternalStore(checkProgress.subscribe, () => checkProgress.get().line);
  const showLibraries = !settings.hideLibraries;
  const showUnmanaged = !settings.hideUnmanaged;

  const updates = useMemo(() => addons.filter((a) => canQuickUpdate(a)), [addons]);
  const shown = useMemo(
    () =>
      addons.filter(
        (a) =>
          (showIgnored || !a.ignored) &&
          // An unneeded library stays in view: hiding it is how they pile up unseen.
          (showLibraries ||
            !isLibrary(a) ||
            isUnneededLibrary(a, { unverified: addonsUnverified })) &&
          (showUnmanaged || !isUnmanaged(a)),
      ),
    [addons, showIgnored, showLibraries, showUnmanaged, addonsUnverified],
  );
  // Stays reachable with nothing to update here while ≡ can still update the
  // other installations.
  const canUpdateAll = (updates.length > 0 && !locked) || multipleInstallations;
  // Reachable for ≡ alone: looks switched off, and A says why (#544).
  const switchedOff = locked && multipleInstallations;
  // Left on Update all, which is greyed out by now: start as with no row
  // remembered. Before the rows are built, so none of them is preferred.
  useState(() => {
    if (!canUpdateAll && !updatingAll && rememberedFocus(VIEW) === "updateAll") forgetFocus(VIEW);
  });
  const firstStop = myAddonsFirstStop({
    updateAll: (canUpdateAll && !switchedOff) || updatingAll !== null,
    listKnown: addonList !== "waiting",
    reading,
  });
  const visible = useMemo(() => sortAddons(filterAddons(shown, filter)), [shown, filter]);
  useRemovedRowFocus(
    VIEW,
    restoreRows,
    read ? visible.map(rowKey) : null,
    (key) => addons.some((a) => rowKey(a) === key),
    firstStop,
  );
  useRestoreFocus(VIEW, restoreRows, firstStop);

  const topRef = useRef<HTMLDivElement | null>(null);
  // Update all swaps the toolbar, its spinner row and its bar in one place.
  const updateRow = updatingAll ? updateAllRow(updatingAll.progress, updatingAll.scope) : null;
  useRefocusWhenLost(
    VIEW,
    topRef,
    !updateRow ? "toolbar" : updateRow.percent === null ? "spinner" : "bar",
  );

  const { actions } = addonSession;

  return (
    <>
      {/* Steam's row separator (10 % white), above the heading instead of on the
          floating pane, and below the toolbar above the first addon (owner). */}
      <div ref={topRef} style={SEPARATOR} />
      <PanelSection
        title={
          // A filter says so in the heading, not in an extra row (WF-06).
          !read
            ? "Installed"
            : filter
              ? `Installed (${visible.length} of ${addons.length})`
              : `Installed (${addons.length})`
        }
      >
        <PanelSectionRow>
          {updateRow ? (
            // Under the button's focus id: focus waits on the row while the
            // run goes, and goes back to the button when it returns.
            <FocusSlot view={VIEW} id="updateAll">
              <UpdateAllRow view={updateRow} />
            </FocusSlot>
          ) : (
            <Focusable flow-children="row" style={{ display: "flex", gap: "8px", margin: "4px 0" }}>
              <DialogButton
                style={{ minWidth: 0, width: "auto", flex: "none", padding: "10px 16px" }}
                // Glyph only: the accessible name says what it does.
                aria-label="Check for updates"
                disabled={reading}
                onClick={() => void addonSession.refreshFromProviders()}
                onOKActionDescription="Check for updates"
                {...focusTarget(VIEW, MY_ADDONS_FIRST_ROW.refresh)}
              >
                {reading ? <Spinner style={{ width: "1em" }} /> : <FaSync />}
              </DialogButton>
              <DialogButton
                // Glyph only (owner): the filter lives in a dialog, and the
                // glyph turns Steam blue while one is on (WF-06).
                style={{
                  minWidth: 0,
                  width: "auto",
                  flex: "none",
                  padding: "10px 16px",
                  ...(filter ? { color: STEAM.primary } : {}),
                }}
                aria-label={filter ? `Filter: ${filter}` : "Filter"}
                onClick={() => openFilterAddonsModal(filter, addonSession.setFilter)}
                onOKActionDescription={filter ? `Filter: ${filter}` : "Filter"}
                {...(filter
                  ? {
                      onSecondaryButton: () => addonSession.setFilter(""),
                      onSecondaryActionDescription: "Show all",
                    }
                  : {})}
                {...focusTarget(VIEW, "filter")}
              >
                <FaFilter />
              </DialogButton>
              <DialogButton
                // Steam's own class for a disabled button gives its look (sp.css,
                // 2026-10-27); `disabled` would drop A, and the class alone
                // drops taps. Without the class only the look is lost (G13).
                className={switchedOff ? "Disabled" : undefined}
                style={{
                  minWidth: 0,
                  flex: 1,
                  ...(switchedOff ? { pointerEvents: "auto" } : {}),
                }}
                disabled={!canUpdateAll}
                onClick={() =>
                  locked
                    ? // A toast body takes no full stop (C03).
                      toastError("Couldn't update addons", RECOVERY_NOTE.replace(/\.$/, ""))
                    : void actions.updateAll("installation")
                }
                {...(multipleInstallations
                  ? {
                      onMenuButton: () => void actions.updateAll("all"),
                      onMenuActionDescription: "Update all installations",
                    }
                  : {})}
                {...focusTarget(VIEW, "updateAll")}
              >
                {updates.length > 0
                  ? `Update all (${updates.length})`
                  : read
                    ? "All up to date"
                    : "Update all"}
              </DialogButton>
            </Focusable>
          )}
        </PanelSectionRow>
        {progress && !updateRow && (
          // Information only, so no focus stop (S40); wraps between facts (S33).
          <PanelSectionRow>
            <FactLine
              facts={checkProgressFacts(progress).map((fact, i) =>
                i === 0 ? `Checking ${fact}` : fact,
              )}
              style={{ ...descriptionStyle, margin: "0 0 4px" }}
            />
          </PanelSectionRow>
        )}
        <div style={{ ...SEPARATOR, margin: "4px 0 0" }} />

        {addonList === "failed" && !loading && (
          <PanelSectionRow>
            <div role="alert" style={{ ...descriptionStyle, color: STEAM.danger }}>
              Couldn&apos;t load addons. Check for updates to try again.
            </div>
          </PanelSectionRow>
        )}
        {visible.length === 0 && read && !loading && (
          <PanelSectionRow>
            <div style={descriptionStyle}>
              {filter
                ? `No addons match “${filter}”. Change the filter to see more.`
                : "No addons yet. Find some in Get Addons."}
            </div>
          </PanelSectionRow>
        )}

        {visible.map((addon) => (
          <PanelSectionRow key={addon.id}>
            <AddonRow
              addon={addon}
              busy={!!busy[addon.id]}
              locked={locked}
              unverified={addonsUnverified}
            />
          </PanelSectionRow>
        ))}

        {addons.some((a) => isLibrary(a)) && (
          <PanelSectionRow>
            <FocusSlot view={VIEW} id="showLibraries">
              <ToggleField
                label="Show libraries"
                description={
                  <span style={descriptionStyle}>
                    Addons installed only because another needs them
                  </span>
                }
                checked={showLibraries}
                onChange={(on) => void settingsStore.save({ hideLibraries: !on })}
              />
            </FocusSlot>
          </PanelSectionRow>
        )}
        {addons.some((a) => isUnmanaged(a)) && (
          <PanelSectionRow>
            <FocusSlot view={VIEW} id="showUnmanaged">
              <ToggleField
                label="Show unmanaged addons"
                description={
                  <span style={descriptionStyle}>
                    Installed manually, so WoWDeck Addon Manager doesn&apos;t update them
                  </span>
                }
                checked={showUnmanaged}
                onChange={(on) => void settingsStore.save({ hideUnmanaged: !on })}
              />
            </FocusSlot>
          </PanelSectionRow>
        )}
        {addons.some((a) => a.ignored) && (
          <PanelSectionRow>
            <FocusSlot view={VIEW} id="showIgnored">
              <ToggleField
                label="Show ignored addons"
                checked={showIgnored}
                onChange={addonSession.setShowIgnored}
              />
            </FocusSlot>
          </PanelSectionRow>
        )}
      </PanelSection>
    </>
  );
}

const SEPARATOR = { height: "1px", background: "rgba(255, 255, 255, 0.1)", margin: "0 16px 12px" };

function AddonRow({
  addon,
  busy,
  locked,
  unverified,
}: {
  addon: Addon;
  busy: boolean;
  /** Addon changes are off: the installation is recovery required. */
  locked: boolean;
  /** The engine's stored information, not checked against the folders. */
  unverified: boolean;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  // Pause/Resume and the PAUSED tag only mean something with auto-update on.
  const { autoUpdate } = useSyncExternalStore(settingsStore.subscribe, settingsStore.get).settings;
  const memory = focusTarget(VIEW, rowKey(addon));
  const desc = addonRowDescription(addon, { unverified });
  // Rows that are never updated read like a row that is switched off (S23).
  const greyed = addon.ignored || isUnmanaged(addon);
  const quick = locked ? null : rowQuickAction(addon);
  // A git checkout or Raider.IO client folder is listed for information only (no actions, no menu).
  const inert = isNeverTouched(addon);

  const openMenu = (target?: EventTarget | null) =>
    showAddonMenu(addon, addonActions(addon, busy || locked, autoUpdate), target ?? ref.current);

  return (
    <Field
      focusable
      preferredFocus={memory.preferredFocus}
      onGamepadFocus={memory.onGamepadFocus}
      ref={(el: HTMLDivElement | null) => {
        ref.current = el;
        memory.ref(el);
      }}
      label={
        // Ignored rows in Steam's disabled grey (guide S23): what Steam does to a
        // row that is switched off, plus a status tag so it reads at a glance.
        greyed ? <span style={{ color: STEAM.textDisabled }}>{addon.name}</span> : addon.name
      }
      description={
        <span
          style={greyed ? { ...descriptionStyle, color: STEAM.textDisabled } : descriptionStyle}
        >
          {unverified && <span className="wowdeck-status-tag">Unverified</span>}
          {addon.ignored && <span className="wowdeck-status-tag">Ignored</span>}
          {isUnmanaged(addon) && <span className="wowdeck-status-tag">Unmanaged</span>}
          {/* Its source is turned off or not set up: no checks, no updates. */}
          {addon.sourceOff && <span className="wowdeck-status-tag">Source off</span>}
          {isLibrary(addon) && <span className="wowdeck-status-tag">Library</span>}
          {addon.newlyUpdated && <span className="wowdeck-status-tag">Updated</span>}
          {autoUpdate && addon.autoUpdatePaused && (
            <span className="wowdeck-status-tag">Paused</span>
          )}
          {channelTag(addon.channel) && (
            <span className="wowdeck-status-tag">{channelTag(addon.channel)}</span>
          )}
          {desc.base}
          {desc.newVersion && <span style={{ color: STEAM.positive }}> → {desc.newVersion}</span>}
          {desc.flags && ` · ${desc.flags}`}
        </span>
      }
      onClick={
        inert ? undefined : () => (addon.providerId ? runAddonAction(addon, "details") : openMenu())
      }
      onOKActionDescription={inert ? undefined : addon.providerId ? "Details" : "Options"}
      onSecondaryButton={quick && !busy ? () => runAddonAction(addon, quick.id) : undefined}
      onSecondaryActionDescription={quick?.label}
      onMenuButton={inert ? undefined : () => openMenu()}
      onMenuActionDescription={inert ? undefined : "Options"}
    >
      {inert ? null : busy ? (
        <Spinner style={{ width: "1.2em" }} />
      ) : (
        // Pointer/touch way into the same menu; not a focus stop of its own (S14).
        <DialogButton
          focusable={false}
          aria-label="Options"
          style={{ minWidth: 0, width: "auto", padding: "6px 12px" }}
          onClick={(e) => {
            e.stopPropagation();
            openMenu(e.currentTarget);
          }}
        >
          <FaEllipsisH />
        </DialogButton>
      )}
    </Field>
  );
}
