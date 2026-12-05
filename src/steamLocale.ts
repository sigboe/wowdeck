/**
 * What Steam says about the player's language and country, which Install
 * WoW sets up in (blizzardLocale.ts, #406). The one place that reads
 * them; tests fake this module (`SteamLocaleSource`).
 *
 * G13, both undocumented SteamClient calls, LIVE on kaptan 2026-12-03
 * (Steam client of that day, SharedJSContext):
 * - `SteamClient.Settings.GetCurrentLanguage()` resolves to Steam's UI
 *   language by its API name (`english`, `german`, `schinese`, …; the
 *   thirty `GetAvailableLanguages()` lists).
 * - `SteamClient.User.GetIPCountry()` resolves to the ISO 3166-1 alpha-2
 *   country Steam places the connection in (`NO`).
 * Either missing, failing or not answering within READ_MS reads as null,
 * which blizzardLocale.ts turns into English and region us.
 */

export interface SteamLocale {
  /** Steam's UI language, its API name; null when Steam didn't say. */
  language: string | null;
  /** Steam's country for this connection, ISO alpha-2 upper case; null when Steam didn't say. */
  country: string | null;
}

export interface SteamLocaleSource {
  read(): Promise<SteamLocale>;
}

/** How long a Steam answer may take before it reads as unknown. */
const READ_MS = 3000;

interface SteamLocaleClient {
  Settings?: { GetCurrentLanguage?: () => Promise<unknown> };
  User?: { GetIPCountry?: () => Promise<unknown> };
}

/** One Steam answer as a non-empty string, else null (missing, failed, too slow, or not a string). */
async function answer(call: (() => Promise<unknown>) | undefined): Promise<string | null> {
  if (!call) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), READ_MS)));
  try {
    const value = await Promise.race([call(), late]);
    return typeof value === "string" && value !== "" ? value : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export const steamLocale: SteamLocaleSource = {
  async read() {
    const steam = (globalThis as { SteamClient?: SteamLocaleClient }).SteamClient;
    const settings = steam?.Settings;
    const user = steam?.User;
    const [language, country] = await Promise.all([
      answer(settings?.GetCurrentLanguage && (() => settings.GetCurrentLanguage!())),
      answer(user?.GetIPCountry && (() => user.GetIPCountry!())),
    ]);
    return { language, country: country?.toUpperCase() ?? null };
  },
};
