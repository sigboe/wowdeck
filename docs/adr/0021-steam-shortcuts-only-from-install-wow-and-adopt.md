# WoWDeck creates Steam shortcuts only through Install WoW and adopt

Accepted 2026-12-01. Amended by ADR 0025 for shortcuts on a card.

So far WoWDeck has only read Steam's shortcuts. We built linking and the
Play button (#257, ADR 0016) to write no launch option, shortcut or Steam
file. Install WoW needs a Steam shortcut before anything else, because the
shortcut owns the Proton prefix that Battle.net installs into.
Adopting a card also needs one, because a shortcut lives on a machine's
internal storage and never moves with the card.

WoWDeck therefore creates shortcuts through Steam's own client API, and in
exactly two cases:

- Install WoW, after the player has confirmed, when it sets up a new
  Battle.net.
- Adopt, when the player inserts a card that carries WoWDeck's marker into
  a machine with no shortcut for it.

Each shortcut gets the name and curated artwork of the branding the player
chose. Proton Experimental is fixed. Launch options don't override the
prefix. Everything else stays read-only. That covers shortcuts the player
made, their names, artwork and launch options, and every other Steam setting.

We considered depending on another Decky plugin that adds non-Steam games,
and rejected it. Players would need a second plugin, and WoWDeck would be
coupled to how that plugin behaves. Steam's API is already reachable from
our frontend.

The install run (#441, 2026-12-08). The engine now sets up a new
Battle.net inside its install run, but the shortcut still comes from the
frontend, since only Steam's client can make or remove one. The wizard
creates it before it starts the run and passes the run its app id. When
the run reports that the setup failed, or never took the run, the wizard
removes the shortcut, as it did when it ran the setup itself. A handoff
keeps it, because Battle.net is set up in it.
