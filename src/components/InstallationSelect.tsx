import { FaEyeSlash } from "react-icons/fa";
import { toastError } from "../toast";
import { useRef, useState, useSyncExternalStore } from "react";
import { DropdownItem, type DropdownItemProps } from "@decky/ui";
import { installationSwitchBlocked, type AddonSession } from "../addonSession";
import { STEAM, descriptionStyle, statusTagStyle } from "../steamTheme";
import { availabilityTag } from "../installationAvailability";
import type { Installation } from "../types";

type Props = Omit<DropdownItemProps, "rgOptions" | "selectedOption" | "onChange" | "disabled"> & {
  showHidden?: boolean;
  session: Pick<AddonSession, "get" | "subscribe" | "selectInstallation" | "updateInstallation">;
};

/** The Unhide entry's value: never an installation id, which is 12 hex digits. */
const UNHIDE = "wowdeck:unhide";

/**
 * The active-installation dropdown My Addons, Get Addons and Options share.
 * It reads the installations and when switching is blocked from the addon
 * session, so all three are off together and say why. A pick from a menu
 * opened before that goes to the session, which refuses it.
 */
export function InstallationSelect({
  session,
  description,
  showHidden = false,
  ...dropdown
}: Props) {
  const pending = useRef(false);
  const [saving, setSaving] = useState(false);
  const state = useSyncExternalStore(session.subscribe, session.get, session.get);
  const blocked = installationSwitchBlocked(state);
  const selected = state.installations.find((i) => i.id === state.selectedId);
  // A hidden active installation still shows its list here, with Unhide
  // last (#338): a menu holding only Unhide left no way to switch.
  const offerUnhide = selected?.hidden === true && !showHidden;
  const unhide = () => {
    if (!selected || pending.current) return;
    pending.current = true;
    setSaving(true);
    void session
      .updateInstallation(selected.id, { hidden: false })
      .catch((e) => toastError("Couldn't unhide installation", e))
      .finally(() => {
        pending.current = false;
        setSaving(false);
      });
  };
  return (
    <DropdownItem
      {...dropdown}
      rgOptions={[
        ...state.installations
          .filter((i) => showHidden || !i.hidden || i.id === state.selectedId)
          .map((i) => ({
            data: i.id,
            label: <LiveOptionLabel installation={i} session={session} />,
          })),
        ...(offerUnhide ? [{ data: UNHIDE, label: `Unhide ${selected.displayName}` }] : []),
      ]}
      selectedOption={state.selectedId}
      onChange={(option) =>
        option.data === UNHIDE ? unhide() : void session.selectInstallation(option.data as string)
      }
      disabled={saving || !!blocked}
      description={
        blocked ? (
          <>
            {description}
            <div style={descriptionStyle}>{blocked}</div>
          </>
        ) : (
          description
        )
      }
    />
  );
}

/**
 * An installation's label that follows the session. Steam builds an open
 * menu from the options it was given, and the panel that gave them is gone
 * while it's open (G4), so a card taken out or put back with the menu open
 * changes only a label that reads the session itself.
 */
export function LiveOptionLabel({
  installation,
  session,
}: {
  installation: Installation;
  session: Pick<AddonSession, "get" | "subscribe">;
}) {
  const live = useSyncExternalStore(
    session.subscribe,
    () => session.get().installations.find((i) => i.id === installation.id) ?? installation,
    () => installation,
  );
  return <>{installationOptionLabel(live)}</>;
}

/**
 * An installation's name in the menu and on the button. An unavailable one
 * (its folder out of reach) is greyed with a status tag, the way Steam shows
 * a row that's off (S23), and stays choosable: it can still be removed.
 * Every installation picker labels its options with it. The tag is styled
 * inline and spaced by margin: the open menu lives in the Big Picture
 * window, without our stylesheet, and its flex row drops a bare " ".
 */
export function installationOptionLabel(i: Installation) {
  const tag = availabilityTag(i);
  const hidden = i.hidden && <FaEyeSlash title="Hidden installation" />;
  if (!tag && !hidden) {
    return i.displayName;
  }
  return (
    <>
      {tag ? <span style={{ color: STEAM.textDisabled }}>{i.displayName}</span> : i.displayName}
      {hidden && <> {hidden}</>}
      {tag && <span style={statusTagStyle}>{tag}</span>}
    </>
  );
}
