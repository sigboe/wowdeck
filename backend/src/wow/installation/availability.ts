/**
 * Whether an installation's folder can be reached right now (GLOSSARY:
 * Unavailable installation). Worked out from the version folder (the
 * installation's location), never from AddOns: a present version folder
 * without AddOns is an ordinary empty install. Never stored.
 */

import type { InstallationAvailability } from "../../api/contracts";
import { isDirectory } from "../fs/safe-fs";
import { systemClock, type Clock } from "../utils/clock";

/** Where removable drives mount (SteamOS: /run/media/<user>/<label>, older builds /run/media/mmcblk0p1). */
export const REMOVABLE_MEDIA_ROOT = "/run/media";

/**
 * How long a folder gets to answer. A card pulled without unmounting can
 * leave a dead mount whose stat blocks; past this the folder counts as
 * unreachable, so no answer waits on it.
 */
export const AVAILABILITY_TIMEOUT_MS = 2_000;

/** What a probe reads the folder with and how long it waits; the real filesystem and clock unless tests say otherwise. */
export interface AvailabilityProbeOptions {
  isDirectory?: (path: string) => Promise<boolean>;
  clock?: Clock;
  timeoutMs?: number;
  /** The removable media folder: an unreachable folder under it reads as not inserted (default /run/media). */
  removableMedia?: string;
}

/** The availability of the folder at a location. */
export interface AvailabilityProbe {
  (location: string): Promise<InstallationAvailability>;
  /** The removable media folder it tells a card from any other folder by; Find WoW looks for cards there too. */
  readonly removableMedia: string;
}

/**
 * A probe: any error reaching the folder (missing, not a folder, a dead
 * mount) or no answer within the timeout counts as unreachable.
 */
export function availabilityProbe(options: AvailabilityProbeOptions = {}): AvailabilityProbe {
  const read = options.isDirectory ?? isDirectory;
  const clock = options.clock ?? systemClock;
  const timeoutMs = options.timeoutMs ?? AVAILABILITY_TIMEOUT_MS;
  const removableMedia = (options.removableMedia ?? REMOVABLE_MEDIA_ROOT).replace(/\/+$/, "");
  const probe = async (location: string): Promise<InstallationAvailability> => {
    let timer: unknown;
    const timedOut = new Promise<false>((resolve) => {
      timer = clock.setTimeout(() => resolve(false), timeoutMs);
    });
    const reached = await Promise.race([read(location).catch(() => false), timedOut]);
    clock.clearTimeout(timer);
    if (reached) {
      return "available";
    }
    return location.startsWith(`${removableMedia}/`) ? "notInserted" : "unavailable";
  };
  return Object.assign(probe, { removableMedia });
}

/** The probe on the real filesystem and clock. */
export const availabilityOf: AvailabilityProbe = availabilityProbe();
