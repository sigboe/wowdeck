import { describe, expect, test } from "bun:test";
import { downloadTileMark } from "./installDownloadView";
import { downloadStates } from "./testSupport/downloadStates";

describe("the client download on its shortcut's library tile", () => {
  test("while it downloads, the tile shows how far it has got", () => {
    expect(downloadTileMark(downloadStates.downloading(2))).toEqual({
      state: "downloading",
      percent: 0,
      label: "Classic Era · Downloading · 0%",
    });
    expect(downloadTileMark(downloadStates.downloading())).toEqual({
      state: "downloading",
      percent: 43,
      label: "Classic Era · Downloading · 43%",
    });
    expect(downloadTileMark(downloadStates.downloading(42))).toEqual({
      state: "downloading",
      percent: 98,
      label: "Classic Era · Downloading · 98%",
    });
  });

  test("before the Agent measures anything, the tile shows the phase with an empty ring", () => {
    expect(downloadTileMark(downloadStates.preparing())).toEqual({
      state: "downloading",
      percent: null,
      label: "Classic Era · Preparing",
    });
    expect(downloadTileMark(downloadStates.registering())).toEqual({
      state: "downloading",
      percent: null,
      label: "Classic Era · Adding the installation",
    });
  });

  test("resuming, the ring keeps where the download stopped", () => {
    expect(downloadTileMark(downloadStates.resuming())).toEqual({
      state: "downloading",
      percent: 43,
      label: "Classic Era · Resuming",
    });
  });

  test("paused, the tile shows the pause and where it stopped, whoever paused it", () => {
    expect(downloadTileMark(downloadStates.pausedByPlayer())).toEqual({
      state: "paused",
      percent: 43,
      label: "Classic Era · Paused · 43%",
    });
    expect(downloadTileMark(downloadStates.pausedForGameplay())?.state).toBe("paused");
    expect(downloadTileMark(downloadStates.waitingForCard())?.state).toBe("paused");
  });

  test("ended in the handoff, the tile says it couldn't download", () => {
    expect(downloadTileMark(downloadStates.handoff())).toEqual({
      state: "handoff",
      percent: null,
      label: "Couldn't start the download",
    });
  });

  test("finished, cancelled or no download leaves the tile its usual badge", () => {
    expect(downloadTileMark(downloadStates.finished())).toBeNull();
    expect(downloadTileMark(downloadStates.cancelled())).toBeNull();
    expect(downloadTileMark(null)).toBeNull();
  });
});
