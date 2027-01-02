/**
 * A card's own Battle.net at the card's mount (ADR 0025): the one place its
 * paths are worked out. Its prefix is `<card>/WoWDeck/prefix`; its
 * shortcut starts the launcher there, with a launch option that sets the
 * prefix; the prefix's W: drive links to the card's root, so the card's
 * Agent sees a folder on the card as `W:/<its path on the card>` at any
 * mount path; and Battle.net's DefaultInstallPath names the card's WoW
 * folder through it. Nothing on the card names the mount path.
 *
 * The card module (Cards) hands these out: for a recorded card at its
 * recorded mount, and for a card a new Battle.net goes on.
 */

import { mkdir, readFile, rm, symlink, writeFile } from "../fs/disk";
import { dirname, isAbsolute, join, relative } from "node:path";
import { EngineError } from "../../bridge/jsonl";
import { agentFolder, BATTLE_NET_CONFIG, BATTLE_NET_DIR } from "../install/InstallCommon";
import { isRecord } from "../install/Shapes";
import { unlessDriveGone } from "./DriveGone";

/** The prefix part of a launch option: `STEAM_COMPAT_DATA_PATH="…"`, or unquoted. */
const COMPAT_DATA_PATH = /STEAM_COMPAT_DATA_PATH=(?:"[^"]*"|\S*)/;

/** What a card Battle.net's shortcut starts (install.launcher). */
export interface CardLauncher {
  exe: string;
  startDir: string;
  launchOptions: string;
}

export class CardBattleNet {
  constructor(
    /** Where the card is mounted. */
    readonly mount: string,
  ) {}

  /** The card Battle.net's prefix. */
  get prefix(): string {
    return join(this.mount, "WoWDeck", "prefix");
  }

  /** The launch option that sets the shortcut's prefix to the card's. */
  get launchOptions(): string {
    return `STEAM_COMPAT_DATA_PATH="${this.prefix}" %command%`;
  }

  /** Battle.net's launcher in the card's prefix, its folder, and the launch option. */
  get launcher(): CardLauncher {
    const startDir = join(this.prefix, ...BATTLE_NET_DIR);
    return { exe: join(startDir, "Battle.net Launcher.exe"), startDir, launchOptions: this.launchOptions };
  }

  /**
   * The launch option `saved` with its prefix part set to this card's,
   * whatever else the player added kept as it is. Without a prefix part,
   * the card's goes in front of Steam's command.
   */
  launchOptionsOver(saved: string): string {
    const part = `STEAM_COMPAT_DATA_PATH="${this.prefix}"`;
    if (COMPAT_DATA_PATH.test(saved)) return saved.replace(COMPAT_DATA_PATH, () => part);
    if (saved.includes("%command%")) return `${part} ${saved}`;
    return saved.trim() ? `${this.launchOptions} ${saved.trim()}` : this.launchOptions;
  }

  /** A host folder on the card as the card's Agent sees it, on the W: drive; null for a folder off the card. */
  onWDrive(folder: string): string | null {
    const onCard = relative(this.mount, folder);
    return onCard && !onCard.startsWith("..") && !isAbsolute(onCard) ? `W:/${onCard}` : null;
  }

  /**
   * Make a fresh card prefix the card's own: its W: drive a relative link to
   * the card's root (`pfx/dosdevices` → `prefix` → `WoWDeck` → the card),
   * and Battle.net's DefaultInstallPath naming `wowFolder` through it
   * (spike #367 wrote it before setup, and Battle.net kept it).
   */
  async prepare(wowFolder: string): Promise<void> {
    try {
      const dosdevices = join(this.prefix, "pfx", "dosdevices");
      await mkdir(dosdevices, { recursive: true });
      await rm(join(dosdevices, "w:"), { force: true });
      await symlink("../../../..", join(dosdevices, "w:"));
      const config = join(this.prefix, ...BATTLE_NET_CONFIG);
      await mkdir(dirname(config), { recursive: true });
      const settings = { Client: { Install: { DefaultInstallPath: agentFolder(wowFolder, this) } } };
      await writeFile(config, `${JSON.stringify(settings, null, 4)}\n`);
    } catch {
      throw new EngineError("prefix_failed", "Couldn't prepare the card's prefix");
    }
  }

  /**
   * The folder on the card its Battle.net's DefaultInstallPath names
   * (`W:/…`); null for none or one off the card. Throws when the drive fails.
   */
  async installFolder(): Promise<string | null> {
    const text = await readFile(join(this.prefix, ...BATTLE_NET_CONFIG), "utf8").catch(unlessDriveGone(null));
    if (text === null) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return null;
    }
    const client = isRecord(parsed) ? parsed.Client : null;
    const install = isRecord(client) ? client.Install : null;
    const path = isRecord(install) ? install.DefaultInstallPath : null;
    if (typeof path !== "string" || !/^w:[\\/]/i.test(path)) return null;
    const parts = path.slice(3).split(/[\\/]/).filter((part) => part !== "" && part !== ".");
    if (parts.length === 0 || parts.includes("..")) return null;
    return join(this.mount, ...parts);
  }
}
