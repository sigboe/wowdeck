# Install WoW takes its region and language from Steam

Accepted 2026-12-03, for Install WoW (#406).

Install WoW asks the player nothing about region or language. Steam
already knows both: its UI language
(`SteamClient.Settings.GetCurrentLanguage`) and the country it places the
connection in (`SteamClient.User.GetIPCountry`). Install WoW maps the
language to Blizzard's locale and the country to Blizzard's region (us,
eu, kr or tw). A player who wants something else changes it in Battle.net
later.

**Language.** Steam languages that a WoW client offers map to that
locale. Steam has thirty languages and WoW has eleven, so the rest map to
English, Battle.net included. We only send Blizzard's installer locales
that WoW itself uses. When the chosen client's install form lacks the
locale (Classic Era has no Italian), the client downloads in English and
Battle.net keeps the locale.

**Region.** There is no China region. Install WoW downloads through
Blizzard's global patch service, and China's Battle.net runs apart from
it. A Chinese country gets tw, the region that serves Taiwan, Hong Kong
and Macau and offers Chinese clients. Europe, Russia and its neighbours,
the Middle East and Africa get eu. Korea gets kr. Everything else gets us:
the Americas, Oceania and Southeast Asia, whose realms are in region us,
and Japan and the rest of Asia.

**Where the region goes.** On kaptan (E-39) the region reached Blizzard in
two places:

- Blizzard's installer takes `--region=EU`. It then installs from
  `eu.version.battle.net`, starts Battle.net with `--setregion=EU`, and
  Battle.net saves `LastLoginRegion` EU in its config.
- The Agent downloads a client in the region its install form's patch URL
  names (`http://eu.patch.battle.net:1119/<product>`). The countries sent
  with the download and the `patch_region_hint` field don't change it. A
  form read from the us patch service downloaded in us with both set for
  eu.

No account exists yet, so the download's account and GeoIP countries are
placeholders. Each region sends the country of Blizzard's office there
(USA, France, Korea, Taiwan). We never send the player's own country.

Neither place touches Battle.net's window or its config file, so
ADR 0020 and ADR 0022 still hold.
