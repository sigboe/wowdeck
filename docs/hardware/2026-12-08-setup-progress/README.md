# Battle.net setup progress (kaptan, 2026-12-08)

Question: can the engine show Battle.net's own install progress while
Blizzard's setup runs (the run's "Install Battle.net" step)?

## What ran

One fresh Battle.net setup on kaptan through the engine's real `install.run`,
in a test shortcut (3726621377) created over CEF. No UI was driven. A watcher
read the setup log and the newest Agent log in the new prefix every 3 s.
During the install stage, WoWDeck's Agent helper was started in the same
prefix, beside the setup. The run's client download was cancelled once it
started, and the shortcut, its prefix and `~/Games/World of Warcraft` were
removed afterwards.

## Findings

Blizzard's setup writes its stages live to
`ProgramData/Battle.net/Setup/bna_2/Logs/battle.net-setup-<time>.log`
(`Bootstrapper State`, `Progress zone`). Times in both logs are UTC.

Blizzard's setup starts the Agent and asks it `GET /install/battle.net` about
twice a second. The Agent writes every answer, whole, to
`ProgramData/Battle.net/Agent/Agent.<build>/Logs/Agent-<time>.log`, within
about a second. Each answer has `progress` (0 to 1) and
`estimated_time_in_sec`:

| kaptan time | Setup stage | Agent log `progress` |
|---|---|---|
| 21:50:53 | ZONE_INSTALLCLIENT_WEB | 0.0 |
| 21:51:05 | | 0.21 |
| 21:51:17 | | 0.50 |
| 21:51:29 | | 0.80 |
| 21:51:41 | | 1.0 |
| 21:51:48 | ZONE_UPDATECLIENT_WEB | 1.0 |
| 21:51:51 | STATE_EXITING | |

About 20 s after setup ended, the run's own Agent started and wrote a new
log that begins again at 0.

The Agent helper started beside the setup got `unauthorized` from the
setup's Agent at once. The setup still finished normally.

An earlier setup the same day took 4 min 42 s, 3 min 40 s of it in the
install stage; this one took about 1 minute. At 0.2 % the Agent estimated
22 hours.

## Result

The engine reads the newest Agent log during the setup step only
(`backend/src/wow/install/SetupProgress.ts`), and shows no time left below
5 %. Calling the Agent from the helper during setup is not used.
