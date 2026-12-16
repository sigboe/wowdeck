/// <reference types="bun-types" />
import { describe, expect, test } from "bun:test";
import type { BridgeMethodMap, RecoveryRelease } from "../backend/src/api/contracts";
import type { StagedUpdate, UpdateRequestResult } from "./pluginUpdate";
import {
  chooseRecoveryBuild,
  createRecoveryStore,
  RECOVERY_CHECK_FAILED,
  RECOVERY_STAGE_FAILED,
  recoveryRow,
} from "./recoveryStore";
import { createFakeEngine } from "./testSupport/fakeEngine";

type Releases = BridgeMethodMap["recover_releases"]["result"];
type Stage = BridgeMethodMap["recover_stage"]["result"];

const digest = (c: string) => `sha256:${c.repeat(64)}`;
const release = (tag: string, over: Partial<RecoveryRelease> = {}): RecoveryRelease => ({
  tag,
  draft: false,
  zip: {
    url: `https://github.com/sigboe/wowdeck/releases/download/${tag}/WoWDeck.zip`,
    digest: digest("a"),
  },
  ...over,
});
const zipOf = (tag: string) =>
  `https://github.com/sigboe/wowdeck/releases/download/${tag}/WoWDeck.zip`;

const LISTS: Releases = {
  current: "1.5.2",
  latest: [release("v1.5.2")],
  releases: [
    release("v1.6.0-beta.3"),
    release("v1.6.0-test.4"),
    release("v1.5.2"),
    release("v1.6.0-beta.2"),
  ],
  retryAt: null,
};

function harness(
  releases: Releases | Error | (() => Releases) = LISTS,
  stage: Stage | Error | ((url: string, version: string, digest: string) => Stage) = {
    ok: true,
    artifact: "file:///tmp/.wowdeck-recovery-x.zip",
    version: "1.5.2",
    sha256: "a".repeat(64),
  },
  handed: UpdateRequestResult = { success: true },
) {
  const fake = createFakeEngine({}, { recover_releases: releases, recover_stage: stage } as never);
  const requests: StagedUpdate[] = [];
  const store = createRecoveryStore({
    bridge: fake.bridge,
    requestUpdate: async (staged) => {
      requests.push(staged);
      return handed;
    },
  });
  return { fake, store, requests };
}

describe("chooseRecoveryBuild", () => {
  test("Stable offers the newest release and never a pre-release GitHub called latest", () => {
    expect(chooseRecoveryBuild("stable", [release("v1.5.2")])?.version).toBe("1.5.2");
    expect(chooseRecoveryBuild("stable", [release("v1.6.0-beta.3")])).toBeNull();
  });

  test("Beta offers the newest of stable and beta, never a test, PR or draft build", () => {
    expect(chooseRecoveryBuild("beta", LISTS.releases!)?.version).toBe("1.6.0-beta.3");
    expect(
      chooseRecoveryBuild("beta", [
        release("v1.6.0-beta.4", { draft: true }),
        release("v1.6.1-pr.12"),
        release("v1.5.2"),
      ])?.version,
    ).toBe("1.5.2");
    expect(
      chooseRecoveryBuild("beta", [release("v1.6.0"), release("v1.6.0-beta.9")])?.version,
    ).toBe("1.6.0");
  });

  test("a release with no WoWDeck.zip, or none GitHub digested, has nothing to install", () => {
    expect(chooseRecoveryBuild("stable", [release("v1.5.2", { zip: null })])).toEqual({
      version: "1.5.2",
      zip: null,
    });
    expect(
      chooseRecoveryBuild("stable", [
        release("v1.5.2", { zip: { url: zipOf("v1.5.2"), digest: null } }),
      ])?.zip,
    ).toBeNull();
  });
});

describe("the recovery store", () => {
  test("a check lists each channel's version; the installed one reads Reinstall", async () => {
    const { store } = harness();
    await store.ensureChecked();
    expect(recoveryRow(store.get(), "stable")).toEqual({
      label: "Stable",
      description: "WoWDeck 1.5.2",
      button: "Reinstall",
      disabled: false,
    });
    expect(recoveryRow(store.get(), "beta")).toMatchObject({
      description: "WoWDeck 1.6.0-beta.3",
      button: "Install",
    });
  });

  test("a failed check says so and leaves the rows pressable; pressing checks again", async () => {
    let calls = 0;
    const { store, fake, requests } = harness(() => {
      calls += 1;
      if (calls === 1) throw new Error("offline");
      return LISTS;
    });
    await store.ensureChecked();
    expect(recoveryRow(store.get(), "stable")).toEqual({
      label: "Stable",
      description: RECOVERY_CHECK_FAILED,
      button: "Install",
      disabled: false,
    });
    await store.install("stable");
    expect(calls).toBe(2);
    expect(fake.log).toContain(
      `recover_stage ${JSON.stringify([zipOf("v1.5.2"), "1.5.2", digest("a")])}`,
    );
    expect(requests).toEqual([
      { artifact: "file:///tmp/.wowdeck-recovery-x.zip", version: "1.5.2", sha256: "a".repeat(64) },
    ]);
    expect(store.get().error).toBeNull();
  });

  test("a check GitHub's rate limit refused says when the next check is allowed", async () => {
    const reset = new Date(2026, 11, 16, 15, 19).getTime();
    const { store, requests } = harness({
      current: "1.5.2",
      latest: null,
      releases: null,
      retryAt: reset,
    });
    await store.ensureChecked();
    const text = "Couldn't check for builds. GitHub allows another check at 15:19";
    expect(recoveryRow(store.get(), "stable")).toMatchObject({
      description: text,
      button: "Install",
    });
    expect(recoveryRow(store.get(), "beta").description).toBe(text);
    await store.install("stable");
    expect(store.get().error).toBe(text);
    expect(requests).toEqual([]);
  });

  test("a check that answers clears the rate limit's time", async () => {
    let limited = true;
    const { store } = harness(() =>
      limited ? { current: "1.5.2", latest: null, releases: null, retryAt: 1 } : LISTS,
    );
    await store.check();
    expect(store.get().retryAt).toBe(1);
    limited = false;
    await store.check();
    expect(store.get().retryAt).toBeNull();
    expect(recoveryRow(store.get(), "stable").description).toBe("WoWDeck 1.5.2");
  });

  test("a check that answers clears a failed check's message, never a failed install's", async () => {
    let offline = false;
    const { store } = harness(
      () => {
        if (offline) throw new Error("offline");
        return LISTS;
      },
      { ok: false, message: "x" },
    );
    await store.check();
    offline = true;
    await store.install("stable");
    expect(store.get().error).toBe(RECOVERY_CHECK_FAILED);
    await store.check();
    expect(store.get().error).toBe(RECOVERY_CHECK_FAILED);
    offline = false;
    await store.check();
    expect(store.get().error).toBeNull();
    await store.install("stable");
    expect(store.get().error).toBe(RECOVERY_STAGE_FAILED);
    await store.check();
    expect(store.get().error).toBe(RECOVERY_STAGE_FAILED);
  });

  test("a check whose lists both fail is not remembered, so the section asks again", async () => {
    const { store, fake } = harness({
      current: "1.5.2",
      latest: null,
      releases: null,
      retryAt: null,
    });
    await store.ensureChecked();
    await store.ensureChecked();
    expect(fake.log.filter((l) => l === "recover_releases")).toHaveLength(2);
  });

  test("installing re-checks the channel and hands the staged build to Decky's installer", async () => {
    const { store, fake, requests } = harness(LISTS, (_url, version, d) => ({
      ok: true,
      artifact: "file:///tmp/.wowdeck-recovery-y.zip",
      version,
      sha256: d.replace("sha256:", ""),
    }));
    await store.ensureChecked();
    await store.install("beta");
    expect(fake.log.filter((l) => l === "recover_releases")).toHaveLength(2);
    expect(requests).toEqual([
      {
        artifact: "file:///tmp/.wowdeck-recovery-y.zip",
        version: "1.6.0-beta.3",
        sha256: "a".repeat(64),
      },
    ]);
    expect(store.get().preparing).toBeNull();
  });

  test("only the preparing row reads Preparing…, and every row waits for it", async () => {
    let finish!: (s: Stage) => void;
    const { store } = harness(
      LISTS,
      () => new Promise<Stage>((resolve) => (finish = resolve)) as unknown as Stage,
    );
    const running = store.install("stable");
    await new Promise((r) => setTimeout(r, 0));
    expect(recoveryRow(store.get(), "stable")).toMatchObject({
      button: "Preparing…",
      disabled: true,
    });
    expect(recoveryRow(store.get(), "beta")).toMatchObject({ button: "Install", disabled: true });
    await store.install("beta"); // ignored while one is preparing
    finish({ ok: false, message: "The update could not be prepared" });
    await running;
    expect(store.get().error).toBe(RECOVERY_STAGE_FAILED);
    expect(recoveryRow(store.get(), "beta").disabled).toBe(false);
  });

  test("a download or package that fails verification never reaches Decky's prompt", async () => {
    const { store, requests } = harness(LISTS, {
      ok: false,
      message: "The update could not be prepared",
    });
    await store.install("stable");
    expect(requests).toEqual([]);
    expect(store.get().error).toBe("Couldn't prepare the update");
  });

  test("a lost bridge call during staging reads as a failed install", async () => {
    const { store, requests } = harness(LISTS, new Error("Python Exception"));
    await store.install("stable");
    expect(requests).toEqual([]);
    expect(store.get().error).toBe(RECOVERY_STAGE_FAILED);
  });

  test("a channel whose newest release has no WoWDeck.zip offers no install", async () => {
    const { store, fake, requests } = harness({
      ...LISTS,
      latest: [release("v1.5.3", { zip: null })],
    });
    await store.ensureChecked();
    expect(recoveryRow(store.get(), "stable")).toMatchObject({
      description: "WoWDeck 1.5.3 has no build attached",
      button: null,
    });
    expect(recoveryRow(store.get(), "beta").button).toBe("Install");
    await store.install("stable");
    expect(fake.log.some((l) => l.startsWith("recover_stage"))).toBe(false);
    expect(requests).toEqual([]);
  });

  test("a channel with no release it may offer says so", async () => {
    const { store } = harness({
      current: null,
      latest: [],
      releases: [release("v1.6.0-test.4")],
      retryAt: null,
    });
    await store.ensureChecked();
    expect(recoveryRow(store.get(), "beta")).toMatchObject({
      description: "No build published",
      button: null,
    });
  });

  test("Decky's installer missing shows its manual-update message", async () => {
    const manual =
      "Decky's plugin installer is not available in this version. Update manually from the releases page.";
    const { store } = harness(undefined, undefined, { success: false, error: manual });
    await store.install("stable");
    expect(store.get().error).toBe(manual);
  });

  test("a new install clears the last one's error", async () => {
    let fail = true;
    const { store } = harness(LISTS, () =>
      fail
        ? { ok: false, message: "x" }
        : {
            ok: true,
            artifact: "file:///tmp/.wowdeck-recovery-z.zip",
            version: "1.5.2",
            sha256: "a".repeat(64),
          },
    );
    await store.install("stable");
    expect(store.get().error).toBe(RECOVERY_STAGE_FAILED);
    fail = false;
    await store.install("stable");
    expect(store.get().error).toBeNull();
  });
});
