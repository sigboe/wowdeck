/**
 * The reads Steam's own pages wait for: the settings, the linked games and
 * the client download. Nothing else on those pages asks for them again, so
 * one that failed at plugin load would keep WoWDeck off them. The plugin
 * asks at load, when the panel opens and on wake; a store that has its
 * answer is not read again.
 */
export function createStartupReads(stores: {
  settings: { get(): { loaded: boolean }; load(): Promise<void> };
  linkedGames: { get(): { loaded: boolean }; load(): Promise<void> };
  /** Its `load` already does nothing once read. */
  installDownload: { load(): Promise<void> };
}): () => void {
  const { settings, linkedGames, installDownload } = stores;
  return () => {
    if (!settings.get().loaded) void settings.load();
    if (!linkedGames.get().loaded) void linkedGames.load();
    void installDownload.load();
  };
}
