/**
 * CurseForgeProvider with the real CurseForgeAuthService, wired as
 * engine.ts wires them: a request's outcome counts for the key it was
 * sent with, whichever key is in use when its answer arrives.
 */

import { beforeEach, describe, expect, test } from "bun:test";
import { CurseForgeAuthService } from "../src/wow/providers/curseforge/CurseForgeKeyAuth";
import { CurseForgeProvider } from "../src/wow/providers/curseforge/CurseForgeProvider";
import { NetworkClient, NetworkError, type RequestOptions } from "../src/wow/net/network";

/** One request waiting for the test to answer it. */
interface Sent {
  key: string | undefined;
  ok(): void;
  fail(status?: number): void;
}

let sent: Sent[];
let userKey: string;
let auth: CurseForgeAuthService;
let provider: CurseForgeProvider;

beforeEach(() => {
  sent = [];
  userKey = "user-key";
  const net = {
    getJson: (url: string, options: RequestOptions) =>
      new Promise((resolve, reject) => {
        sent.push({
          key: options.headers?.["X-Api-Key"],
          ok: () => resolve({ data: "" }),
          fail: (status) => reject(new NetworkError(`HTTP ${status}`, status, url)),
        });
      }),
  } as unknown as NetworkClient;
  auth = new CurseForgeAuthService("bundled-key", () => userKey);
  provider = new CurseForgeProvider(
    net,
    () => auth.activeKey(),
    undefined,
    (key, err) => auth.recordNormalOutcome(key, err),
  );
});

/** Ask for something; resolves once it settled, either way. */
const ask = () => provider.getDescription("1").then(() => {}, () => {});

describe("two requests out with the bundled key", () => {
  test("both rejected: the user's key is untouched and used next", async () => {
    const both = [ask(), ask()];
    expect(sent.map((s) => s.key)).toEqual(["bundled-key", "bundled-key"]);
    sent[0]!.fail(401);
    sent[1]!.fail(401);
    await Promise.all(both);

    expect(auth.snapshot()).toMatchObject({ activeSource: "user", bundledStatus: "invalid", userStatus: "unvalidated" });
    void ask();
    expect(sent[2]!.key).toBe("user-key");
  });

  test("one rejected, then one timed out: the bundled key stays rejected", async () => {
    const both = [ask(), ask()];
    sent[0]!.fail(401);
    await both[0];
    sent[1]!.fail();
    await both[1];
    expect(auth.snapshot()).toMatchObject({ activeSource: "user", bundledStatus: "invalid", userStatus: "unvalidated" });
  });

  test("one rejected, then one answered: the user's key isn't called valid", async () => {
    const both = [ask(), ask()];
    sent[0]!.fail(401);
    await both[0];
    sent[1]!.ok();
    await both[1];
    expect(auth.snapshot().userStatus).toBe("unvalidated");
  });
});

test("a rejection of a user key replaced meanwhile doesn't count for the new one", async () => {
  auth.setBundledCheckResult(false);
  const asked = ask();
  expect(sent[0]!.key).toBe("user-key");
  userKey = "new-key";
  sent[0]!.fail(401);
  await asked;
  expect(auth.snapshot()).toMatchObject({ activeSource: "user", userStatus: "unvalidated" });
});

test("a rejected user key is still marked invalid", async () => {
  auth.setBundledCheckResult(false);
  const asked = ask();
  sent[0]!.fail(401);
  await asked;
  expect(auth.snapshot()).toMatchObject({ activeSource: "none", userStatus: "invalid" });
});

test("the user's key being the bundled one too, a rejection counts for both", async () => {
  userKey = "bundled-key";
  const asked = ask();
  sent[0]!.fail(401);
  await asked;
  expect(auth.snapshot()).toMatchObject({ activeSource: "none", bundledStatus: "invalid", userStatus: "invalid" });
});
