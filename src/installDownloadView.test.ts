import { describe, expect, test } from "bun:test";
import type { InstallDownload } from "../backend/src/api/contracts";
import { downloadTileMark } from "./installDownloadView";

/** Classic Era downloading on kaptan (spike #366): 4.4 GB once the Agent knows the total. */
const DOWNLOADING: InstallDownload = {
  appId: 3838588476,
  versionUid: "wow_classic_era",
  folder: "/home/deck/Games/World of Warcraft",
  phase: "downloading",
  percent: 42.6,
  bytes: { done: 1_870_000_000, total: 4_400_000_000 },
  bytesPerSecond: 12_400_000,
  secondsLeft: 205,
  playable: false,
  error: null,
  installationId: null,
  pausedBy: null,
};
const at = (changes: Partial<InstallDownload>): InstallDownload => ({ ...DOWNLOADING, ...changes });

describe("the client download on its shortcut's library tile", () => {
  test("while it downloads, the tile shows how far it has got", () => {
    expect(downloadTileMark(at({ percent: 0 }))).toEqual({
      state: "downloading",
      percent: 0,
      label: "Classic Era · Downloading · 0%",
    });
    expect(downloadTileMark(DOWNLOADING)).toEqual({
      state: "downloading",
      percent: 42,
      label: "Classic Era · Downloading · 42%",
    });
    expect(downloadTileMark(at({ percent: 99.9 }))).toEqual({
      state: "downloading",
      percent: 99,
      label: "Classic Era · Downloading · 99%",
    });
  });

  test("before the Agent measures anything, the tile shows the phase with an empty ring", () => {
    expect(downloadTileMark(at({ phase: "preparing", percent: 0, bytes: null }))).toEqual({
      state: "downloading",
      percent: null,
      label: "Classic Era · Preparing",
    });
    expect(downloadTileMark(at({ phase: "registering", percent: 100 }))).toEqual({
      state: "downloading",
      percent: null,
      label: "Classic Era · Adding the installation",
    });
  });

  test("resuming, the ring keeps where the download stopped", () => {
    expect(downloadTileMark(at({ phase: "resuming", percent: 36.68 }))).toEqual({
      state: "downloading",
      percent: 36,
      label: "Classic Era · Resuming",
    });
  });

  test("paused, the tile shows the pause and where it stopped, whoever paused it", () => {
    expect(downloadTileMark(at({ phase: "paused", pausedBy: "player" }))).toEqual({
      state: "paused",
      percent: 42,
      label: "Classic Era · Paused · 42%",
    });
    expect(downloadTileMark(at({ phase: "paused", pausedBy: "gameplay" }))?.state).toBe("paused");
  });

  test("ended in the handoff, the tile says it couldn't download", () => {
    expect(
      downloadTileMark(
        at({ phase: "handoff", error: { code: "agent_lost", message: "lost" }, percent: 61 }),
      ),
    ).toEqual({ state: "handoff", percent: null, label: "Couldn't start the download" });
  });

  test("finished, cancelled or no download leaves the tile its usual badge", () => {
    expect(
      downloadTileMark(at({ phase: "finished", percent: 100, installationId: "ea10c2ff0f95" })),
    ).toBeNull();
    expect(downloadTileMark(at({ phase: "cancelled" }))).toBeNull();
    expect(downloadTileMark(null)).toBeNull();
  });
});
