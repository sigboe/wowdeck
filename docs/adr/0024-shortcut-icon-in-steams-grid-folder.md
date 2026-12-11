# The shortcut's icon goes in Steam's grid folder

Accepted 2026-12-04, for Install WoW (#411).

Install WoW gives each shortcut it creates the icon of the chosen
branding's artwork set (ADR 0021). Steam refuses the icon in
`SetCustomArtworkForApp`, which takes the other four images. The icon goes
in through `SetShortcutIcon(appid, path)` instead, and Steam saves that path
in the shortcut's `icon` in `shortcuts.vdf`. So the file has to stay on disk
somewhere Steam can read it.

We first saved it in WoWDeck's data folder. On kaptan that failed: Jovian
NixOS keeps Decky's data in `/var/lib/decky-loader`, and the Steam client
runs in a pressure-vessel container that doesn't mount that folder. Steam
saved the path but never loaded the file, and its menu showed an empty icon
(E-43, 2026-12-04). On SteamOS the container mounts `/home` whole, so
`~/homebrew/data` would have worked there.

The engine therefore saves the icon as `<appid>_icon.png` in the
`config/grid` folder of the Steam user whose `shortcuts.vdf` has the
shortcut, next to the art Steam itself writes for that shortcut. Steam can
always read that folder. The decky-steamgriddb plugin (v1.8.1) saves
shortcut icons by the same name in the same place. The engine replaces the
file atomically and writes nothing else in Steam's userdata. It never
guesses a user: when no user's `shortcuts.vdf` has the appid, or more
than one user's has it, it saves nothing and the shortcut keeps Steam's
default icon. The frontend still sets the icon through `SetShortcutIcon`, never
by editing `shortcuts.vdf`, and waits until `shortcuts.vdf` holds the path.

The icon shows only after Steam next restarts. Steam loads a shortcut's
icon when it starts, and `SetShortcutIcon` on a shortcut created in the
running session saves the path but doesn't load the file. A same-name
rename, as decky-steamgriddb uses, doesn't load it either. Kaptan and a
SteamOS Deck behave the same (E-43, 2026-12-04). Install WoW says nothing
about it and never offers a restart: restarting Steam would stop the
Battle.net download, which runs as a Steam shortcut. The other four images
show at once, and the icon follows at the next Steam restart or reboot.

This is the one file WoWDeck writes into Steam's userdata. Everything else
there stays read-only.
