/**
 * An installation as the addon session has it now. A dialog opened for an
 * installation keeps the object it was given, so a card taken out or put
 * back while it's open (installations.changed) would leave its rows and
 * actions as they were when it opened. These read the session's entry by
 * id instead, and fall back to the given one when the session doesn't list
 * it (it was removed, or a test renders the dialog on its own).
 */

import { useSyncExternalStore } from "react";
import { addonSession } from "./session";
import type { Installation } from "./types";

type Listed = { installations?: Installation[] };

const NONE: Installation[] = [];
const listed = (): Installation[] => (addonSession.get() as Listed).installations ?? NONE;

/** The session's entry for this installation, or the one given. */
export function useLiveInstallation<T extends Installation | null | undefined>(installation: T): T {
  const id = installation?.id;
  const live = useSyncExternalStore(
    addonSession.subscribe,
    () => (id === undefined ? undefined : listed().find((i) => i.id === id)),
    () => undefined,
  );
  return (live ?? installation) as T;
}

/** Each installation as the session has it now, in the order given. */
export function useLiveInstallations(installations: Installation[]): Installation[] {
  const current = useSyncExternalStore(addonSession.subscribe, listed, () => NONE);
  return installations.map((i) => current.find((c) => c.id === i.id) ?? i);
}

type Counts = { installed: number; managed: number };
type WithAddons = Listed & {
  selectedId?: string | null;
  addons?: { providerId?: string | null }[];
};

/**
 * The active installation's addon counts as the session has them now (its
 * list is read again when its card comes back); `opening` for any other
 * installation, or before the session holds a list.
 */
export function useLiveCounts(installationId: string, opening: Counts): Counts {
  const addons = useSyncExternalStore(
    addonSession.subscribe,
    () => {
      const state = addonSession.get() as WithAddons;
      return state.selectedId === installationId ? state.addons : undefined;
    },
    () => undefined,
  );
  return addons
    ? { installed: addons.length, managed: addons.filter((a) => a.providerId).length }
    : opening;
}
