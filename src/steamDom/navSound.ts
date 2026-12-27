/**
 * Depends on: Steam's `window.SteamUIStore.GamepadUIAudio.PlayNavSound(sound)`,
 * the call Steam's own controls make for their navigation sounds, with
 * `ESteamUISound.BasicNav = 24` (the plain "focus moved" sound). INFERRED
 * from Steam's client code (kaptan's SteamUI bundle, 2026-12-27: `window.
 * SteamUIStore = …`, `get GamepadUIAudio()`, `i[i.BasicNav=24]`); not yet
 * heard on a Deck.
 * Fails as: no sound; nothing else changes.
 */

/** Steam's ESteamUISound.BasicNav. */
const BASIC_NAV = 24;

interface GamepadUIAudioReach {
  GamepadUIAudio?: { PlayNavSound?: (sound: number) => void } | null;
}

/** Steam's move sound, as when focus moves to the next item (the Gallery's steps, #512). */
export function playMoveSound(): void {
  try {
    const audio = (window as { SteamUIStore?: GamepadUIAudioReach | null }).SteamUIStore
      ?.GamepadUIAudio;
    if (typeof audio?.PlayNavSound === "function") {
      audio.PlayNavSound(BASIC_NAV);
    }
  } catch (err) {
    console.warn("wowdeck: can't play Steam's move sound", err);
  }
}
