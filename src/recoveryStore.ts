/**
 * The Recovery screen's update section (GLOSSARY: Recovery screen): the
 * newest Stable and Beta builds, and installing one over a build whose
 * engine can't start. Nothing here calls the engine. main.py reads GitHub's
 * releases (recover_releases) and stages the chosen build with the recovery
 * updater (recover_stage); the build is chosen here with the shared version
 * module, by the same rules as the engine's update check (BuildSource.ts).
 * The staged file goes to Decky's installer through the same adapter as a
 * normal update (pluginUpdate.ts requestPluginUpdate).
 *
 * Module scope (guide G4, P6): the section's state outlives the panel.
 */

import type { BridgeMethodMap, RecoveryRelease, UpdateChannel } from "../backend/src/api/contracts";
import { newestOffered, normalizeVersion } from "../backend/src/api/version";
import type { Bridge } from "./services/envelope";
import type { StagedUpdate, UpdateRequestResult } from "./pluginUpdate";
import { createStore, type Store } from "./store";
import { clockTime } from "./text";

/** The build a channel offers, as published. */
export interface RecoveryBuild {
  version: string;
  /** WoWDeck.zip and GitHub's digest of it; null when the release has none to verify. */
  zip: { url: string; digest: string } | null;
}

/** What one channel's row knows. */
export type RecoveryChannel =
  | { kind: "unknown" }
  /** Its release list couldn't be read. */
  | { kind: "failed" }
  /** No release this channel may offer. */
  | { kind: "none" }
  | { kind: "build"; build: RecoveryBuild };

export interface RecoveryState {
  checking: boolean;
  /** The installed version; null until a check says. */
  current: string | null;
  channels: Record<UpdateChannel, RecoveryChannel>;
  /** The channel whose build is being prepared; rows are disabled only then. */
  preparing: UpdateChannel | null;
  /**
   * The last install's failure, in player words; cleared by the next install,
   * and a failed check's also by the next check that answers.
   */
  error: string | null;
  /**
   * When GitHub's rate limit lets the next check through (epoch ms), after a
   * check it refused; null otherwise. Shown so players see why it failed.
   */
  retryAt: number | null;
}

export interface RecoveryDeps {
  bridge: Bridge;
  /** Hand a staged build to Decky's own installer (pluginUpdate's adapter). */
  requestUpdate(staged: StagedUpdate): Promise<UpdateRequestResult>;
}

export interface RecoveryStore extends Pick<Store<RecoveryState>, "get" | "subscribe"> {
  /** Ask for each channel's newest build; one ask at a time. */
  check(): Promise<void>;
  /** Check unless a check answered already: the section calls it when it appears. */
  ensureChecked(): Promise<void>;
  /**
   * Re-check, stage the channel's build and hand it to Decky's prompt. A
   * row stays pressable after a failed check, and pressing it checks again.
   */
  install(channel: UpdateChannel): Promise<void>;
  /** Back to the start (tests). */
  reset(): void;
}

/**
 * The releases page, opened in Steam's browser: BuildSource.ts's
 * RELEASES_PAGE, repeated because importing it would bring the engine's
 * network layer into the frontend build.
 */
export const RECOVERY_RELEASES_PAGE = "https://github.com/sigboe/wowdeck/releases";
export const RECOVERY_CHECK_FAILED = "Couldn't check for builds";

/**
 * A failed check in player words. A rate limit names when GitHub allows the
 * next check, so players see the wait is GitHub's: a check pressed sooner is
 * refused again.
 */
export function checkFailedText(retryAt: number | null): string {
  return retryAt === null
    ? RECOVERY_CHECK_FAILED
    : `${RECOVERY_CHECK_FAILED}. GitHub allows another check at ${clockTime(retryAt)}`;
}
export const RECOVERY_STAGE_FAILED = "Couldn't prepare the update";

const UNKNOWN: Record<UpdateChannel, RecoveryChannel> = {
  stable: { kind: "unknown" },
  beta: { kind: "unknown" },
};

const initial = (): RecoveryState => ({
  checking: false,
  current: null,
  channels: UNKNOWN,
  preparing: null,
  error: null,
  retryAt: null,
});

/**
 * A channel's build from its releases: the newest the channel may offer,
 * drafts left out (BuildSource.ts). Stable reads releases/latest, Beta the
 * release list, so Beta offers the newer of stable and beta.
 */
export function chooseRecoveryBuild(
  channel: UpdateChannel,
  releases: readonly RecoveryRelease[],
): RecoveryBuild | null {
  const published = releases.filter((r) => !r.draft);
  const version = newestOffered(
    channel,
    published.map((r) => r.tag),
  );
  if (version === null) return null;
  const release = published.find((r) => normalizeVersion(r.tag) === version);
  const zip = release?.zip;
  return { version, zip: zip?.digest ? { url: zip.url, digest: zip.digest } : null };
}

function channelOf(channel: UpdateChannel, releases: RecoveryRelease[] | null): RecoveryChannel {
  if (releases === null) return { kind: "failed" };
  const build = chooseRecoveryBuild(channel, releases);
  return build ? { kind: "build", build } : { kind: "none" };
}

type Answer = BridgeMethodMap["recover_releases"]["result"];

export function createRecoveryStore(deps: RecoveryDeps): RecoveryStore {
  const store = createStore<RecoveryState>(initial());
  let inFlight: Promise<void> | null = null;
  let answered = false;
  /** `error` came from a failed check, so an answering check makes it stale. */
  let errorFromCheck = false;

  const apply = (answer: Answer | null) => {
    store.patch({
      current: answer?.current ?? store.get().current,
      retryAt: answer?.retryAt ?? null,
      channels: {
        stable: channelOf("stable", answer?.latest ?? null),
        beta: channelOf("beta", answer?.releases ?? null),
      },
    });
  };

  const check = (): Promise<void> => {
    if (inFlight) return inFlight;
    store.patch({ checking: true });
    inFlight = (async () => {
      let answer: Answer | null = null;
      let listed = false;
      try {
        answer = await deps.bridge("recover_releases");
        listed = answer.latest !== null || answer.releases !== null;
        answered = listed;
      } catch {
        // A lost bridge call reads as a failed check, never as no builds.
        answer = null;
      }
      apply(answer);
      store.patch({ checking: false });
      if (listed && errorFromCheck) {
        errorFromCheck = false;
        store.patch({ error: null });
      }
    })().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };

  const install = async (channel: UpdateChannel): Promise<void> => {
    if (store.get().preparing !== null) return;
    errorFromCheck = false;
    store.patch({ preparing: channel, error: null });
    try {
      await check();
      const row = store.get().channels[channel];
      if (row.kind === "failed") {
        errorFromCheck = true;
        store.patch({ error: checkFailedText(store.get().retryAt) });
        return;
      }
      // No build, or none attached: the row says so and offers no install.
      if (row.kind !== "build" || row.build.zip === null) return;
      const { build } = row;
      const staged = await deps.bridge(
        "recover_stage",
        build.zip!.url,
        build.version,
        build.zip!.digest,
      );
      if (!staged.ok) {
        store.patch({ error: RECOVERY_STAGE_FAILED });
        return;
      }
      const handed = await deps.requestUpdate({
        artifact: staged.artifact,
        version: staged.version,
        sha256: staged.sha256,
      });
      if (!handed.success) {
        store.patch({ error: handed.error ?? RECOVERY_STAGE_FAILED });
      }
    } catch {
      store.patch({ error: RECOVERY_STAGE_FAILED });
    } finally {
      store.patch({ preparing: null });
    }
  };

  return {
    get: store.get,
    subscribe: store.subscribe,
    check,
    ensureChecked: () => (answered ? Promise.resolve() : check()),
    install,
    reset() {
      inFlight = null;
      answered = false;
      store.set(initial());
    },
  };
}

/** One channel's row in the section. */
export interface RecoveryRowView {
  label: string;
  description: string;
  /** The button's text; null when the row offers no install. */
  button: string | null;
  disabled: boolean;
}

const CHANNEL_NAMES: Record<UpdateChannel, string> = { stable: "Stable", beta: "Beta" };

export function recoveryRow(state: RecoveryState, channel: UpdateChannel): RecoveryRowView {
  const row = state.channels[channel];
  const label = CHANNEL_NAMES[channel];
  const preparing = state.preparing === channel;
  const disabled = state.preparing !== null;
  const button = (text: string) => (preparing ? "Preparing…" : text);
  switch (row.kind) {
    case "unknown":
      return {
        label,
        description: state.checking ? "Checking…" : "Not checked yet",
        button: button("Install"),
        disabled,
      };
    case "failed":
      return {
        label,
        description: state.checking ? "Checking…" : checkFailedText(state.retryAt),
        button: button("Install"),
        disabled,
      };
    case "none":
      return { label, description: "No build published", button: null, disabled };
    case "build": {
      const { version, zip } = row.build;
      if (zip === null) {
        return {
          label,
          description: `WoWDeck ${version} has no build attached`,
          button: null,
          disabled,
        };
      }
      return {
        label,
        description: `WoWDeck ${version}`,
        button: button(normalizeVersion(state.current ?? "") === version ? "Reinstall" : "Install"),
        disabled,
      };
    }
  }
}
