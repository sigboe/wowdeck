# WoWDeck runs Blizzard's own installer and Agent

Accepted 2026-12-01, for Install WoW (spike #366).

Until now WoWDeck has executed nothing it downloaded. Addon content is
data (AGENTS.md rule 6), and the player put every Blizzard program on the
machine there. Install WoW changes that. To set up Battle.net and download
a WoW client without the player's hands, the engine runs two Blizzard
programs inside a Proton prefix, `Battle.net-Setup.exe` and the `Agent.exe`
that setup puts in place.

The rules:

- WoWDeck fetches only Blizzard's own installer, only over HTTPS and only
  from `downloader.battle.net`. Everything else Battle.net needs comes
  from that installer and from Blizzard's servers.
- The engine runs those programs only through Proton, and only in the prefix
  of a Battle.net that Install WoW set up or that the player chose.
- WoWDeck never runs anything else it downloaded. The rule for addons is
  unchanged.
- WoWDeck doesn't check Authenticode signatures. On Linux that would mean a
  new dependency, and HTTPS from Blizzard's host gives the same assurance
  in practice. Revisit if Blizzard changes where the installer is hosted.

The alternative was to tell players to install Battle.net themselves. That
is the pain Install WoW exists to remove.
