import { afterEach, describe, expect, test } from "bun:test";
import { steamLocale } from "./steamLocale";

const env = globalThis as { SteamClient?: unknown };
const before = env.SteamClient;

afterEach(() => {
  env.SteamClient = before;
});

describe("what Steam says about the player's language and country", () => {
  test("reads Steam's UI language and its country, as kaptan's Steam answered them", async () => {
    env.SteamClient = {
      Settings: { GetCurrentLanguage: async () => "german" },
      User: { GetIPCountry: async () => "NO" },
    };

    expect(await steamLocale.read()).toEqual({ language: "german", country: "NO" });
  });

  test("a country in lower case reads in upper case", async () => {
    env.SteamClient = {
      Settings: { GetCurrentLanguage: async () => "english" },
      User: { GetIPCountry: async () => "no" },
    };

    expect((await steamLocale.read()).country).toBe("NO");
  });

  test("a call Steam lacks, one that fails, or an empty answer reads as unknown", async () => {
    env.SteamClient = {
      Settings: {
        GetCurrentLanguage: async () => {
          throw new Error("gone");
        },
      },
      User: { GetIPCountry: async () => "" },
    };
    expect(await steamLocale.read()).toEqual({ language: null, country: null });

    env.SteamClient = undefined;
    expect(await steamLocale.read()).toEqual({ language: null, country: null });
  });
});
