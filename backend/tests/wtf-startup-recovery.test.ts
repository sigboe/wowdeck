import { expect, test } from "bun:test";
import { WtfStartupRecovery } from "../src/wow/wtf/WtfStartupRecovery";
import type { WowInstallation } from "../src/wow/models";

const card = { id: "card" } as WowInstallation;

/** A recovery whose WTF slot is held while `busy`; `reachable` says which folders are there. */
function recovery(state: { busy: boolean; out: Set<string> }) {
  const healed: string[] = [];
  const startup = new WtfStartupRecovery({
    recover: async (installation) => {
      if (state.busy) return false;
      healed.push(installation.id);
      return true;
    },
    reachable: async (installations) => installations.filter((i) => !state.out.has(i.id)),
    busy: () => state.busy,
  });
  return { startup, healed };
}

test("a card back while another installation's job holds the slot is healed when that job ends", async () => {
  const state = { busy: false, out: new Set(["card"]) };
  const { startup, healed } = recovery(state);
  await startup.atStartup([card]);

  state.out.clear();
  state.busy = true;
  await startup.resume(card);
  expect(healed).toEqual([]);

  state.busy = false;
  await startup.jobEnded();
  expect(healed).toEqual(["card"]);
  // Healed once: a later job ending or a return does nothing more.
  await startup.jobEnded();
  await startup.resume(card);
  expect(healed).toEqual(["card"]);
});

test("a recovery held off runs before the next WTF job on that installation", async () => {
  const state = { busy: true, out: new Set<string>() };
  const { startup, healed } = recovery(state);
  await startup.atStartup([card]);
  expect(healed).toEqual([]);

  state.busy = false;
  await startup.ready("card");
  expect(healed).toEqual(["card"]);
});

test("a held-off recovery whose card is out again waits for it to be back", async () => {
  const state = { busy: true, out: new Set<string>() };
  const { startup, healed } = recovery(state);
  await startup.atStartup([card]);

  state.busy = false;
  state.out.add("card");
  await startup.jobEnded();
  expect(healed).toEqual([]);

  state.out.clear();
  await startup.resume(card);
  expect(healed).toEqual(["card"]);
});

test("a job that ends while an attempt it held off is still settling: the next job still waits for the recovery", async () => {
  const state = { busy: false, out: new Set(["card"]) };
  const healed: string[] = [];
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  const startup = new WtfStartupRecovery({
    // Sees the slot taken, then settles after the job has ended.
    recover: async (installation) => {
      const held = state.busy;
      await gate;
      if (held) return false;
      healed.push(installation.id);
      return true;
    },
    reachable: async (installations) => installations.filter((i) => !state.out.has(i.id)),
    busy: () => state.busy,
  });
  await startup.atStartup([card]);

  state.out.clear();
  state.busy = true;
  const back = startup.resume(card);
  state.busy = false;
  const ended = startup.jobEnded();
  const ready = startup.ready("card");
  open();
  await Promise.all([back, ended, ready]);
  expect(healed).toEqual(["card"]);
});
