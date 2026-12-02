/**
 * What the player reads about an Unavailable installation (GLOSSARY): one
 * whose folder can't be reached right now. The engine says which kind;
 * "notInserted" is a folder on a removable drive (under /run/media).
 */

import type { IconType } from "react-icons";
import { FaSdCard, FaUnlink } from "react-icons/fa";
import type { Installation, InstallationAvailability } from "./types";

type Availability = Pick<Installation, "availability">;

/** Everything shown for one kind of unavailable. */
interface UnavailableWording {
  /** The status tag beside its name (picker, Options). */
  tag: string;
  /** My Addons' row in place of the list. */
  label: string;
  /** That row's one-line description: no final period (C03). */
  description: string;
  /** Why an action that needs the folder is off. */
  reason: string;
  /** The row's glyph. */
  icon: IconType;
}

const UNAVAILABLE: Record<Exclude<InstallationAvailability, "available">, UnavailableWording> = {
  notInserted: {
    tag: "Not inserted",
    label: "Insert the card that holds this WoW",
    description: "Its addons and settings are kept until the card is back",
    reason: "Not available until the card is back",
    icon: FaSdCard,
  },
  unavailable: {
    tag: "Unavailable",
    label: "Can't reach this WoW's folder",
    description: "Its addons and settings are kept until the folder is back",
    reason: "Not available until the folder is back",
    icon: FaUnlink,
  },
};

/** What to show for an unavailable installation, or null when it's available. An older answer without availability is available. */
export function unavailableWording(installation: Availability): UnavailableWording | null {
  const { availability } = installation;
  return availability === "notInserted" || availability === "unavailable"
    ? UNAVAILABLE[availability]
    : null;
}

/** Whether the installation's folder can't be reached right now. */
export function isUnavailable(installation: Availability): boolean {
  return unavailableWording(installation) !== null;
}

/** The status tag beside an unavailable installation's name, or null when it's available. */
export function availabilityTag(installation: Availability): string | null {
  return unavailableWording(installation)?.tag ?? null;
}

/** Why an action that needs the folder is off: the card or the folder isn't there. */
export function unavailableReason(installation: Availability): string {
  return unavailableWording(installation)?.reason ?? "";
}
