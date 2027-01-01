/**
 * The ForeverWowCraft source's engine side (project-owned): the consent that
 * turns it on, the state its destination shows, and the replacement of the
 * scanner's old name, and the routes the helper (Helper.ts) fetched and the
 * scans it sent, with the identity it sends under.
 */
import { join } from "node:path";
import type {
  ForeverWowCraftDiagnostics,
  ForeverWowCraftReplaceResult,
  ForeverWowCraftRoutes,
  ForeverWowCraftScans,
  ForeverWowCraftState,
  GameRunning,
  ProviderInfo,
  WtfBackupInfo,
} from "../../api/contracts";
import { PROVIDER_ID } from "../../api/providers";
import type { AddonService } from "../addons/AddonService";
import { scanAddonFolder } from "../addons/AddonScanner";
import { isDeveloperCopy } from "../addons/folderOwnership";
import { InstallError, NotFoundError, ValidationError } from "../errors";
import { isDirectory } from "../fs/safe-fs";
import { getAddonsPath } from "../installation/InstallationDetector";
import type { InstallationService } from "../installation/InstallationService";
import type { AddonFolder, WowInstallation } from "../models";
import type { ProviderRegistry } from "../providers/provider-registry";
import type { StateStore } from "../storage/StateStore";
import { WowClientType } from "../types";
import { WtfBackupError } from "../wtf/errors";
import { wtfPathFor } from "../wtf/WtfPaths";
import { FWC_SCANNER_FOLDER, FWC_SCANNER_ID } from "./ForeverWowCraftProvider";
import { findOldScanner, OLD_SCANNER_FOLDER, prepareCarry, type Carry } from "./oldScanner";

export interface ForeverWowCraftDeps {
  store: Pick<StateStore, "settings" | "updateSettings">;
  registry: Pick<ProviderRegistry, "setEnabled" | "usable">;
  installations: Pick<InstallationService, "list" | "availabilityOf">;
  addons: Pick<AddonService, "addonList" | "install" | "removeEach">;
  /** ForeverWowCraft's state moved: the engine emits foreverwowcraft.changed. */
  changed: () => void;
  /** Whether WoW runs (WtfBackupService.gameStatus). */
  gameStatus: () => Promise<GameRunning>;
  /** Back up the installation's WTF folder (the WTF backup, kind "auto"). */
  backupWtf: (installation: WowInstallation) => Promise<Pick<WtfBackupInfo, "fileName">>;
  /** Epoch milliseconds, for the consent's stamp. */
  now?: () => number;
  /** An installation's routes, as the helper last left them (ForeverWowCraftHelper.routes). */
  routes: (installationId: string) => Promise<ForeverWowCraftRoutes>;
  /** An installation's scans, as the helper last left them (ForeverWowCraftHelper.scans). */
  scans: (installationId: string) => Promise<ForeverWowCraftScans>;
  /** Whether WoWDeck has an identity at the pipe, and forgetting it (ForeverWowCraftHelper). */
  identity: { has: () => boolean; forget: () => boolean };
}

const NO_CARRY: Carry = {
  count: 0,
  commit: async () => {},
  undo: async () => {},
  finish: async () => {},
  discard: async () => {},
};

export class ForeverWowCraft {
  constructor(private deps: ForeverWowCraftDeps) {}

  /** Whether the player accepted the consent dialog. */
  consented(): boolean {
    return this.deps.store.settings.foreverWowCraftConsentAt !== null;
  }

  /**
   * Store the consent and turn the source on. Accepting again keeps the
   * first stamp.
   */
  async acceptConsent(): Promise<ProviderInfo[]> {
    if (!this.consented()) {
      this.deps.store.updateSettings({ foreverWowCraftConsentAt: (this.deps.now ?? Date.now)() });
    }
    const providers = await this.deps.registry.setEnabled(PROVIDER_ID.ForeverWowCraft, true);
    this.deps.changed();
    return providers;
  }

  /** The destination's state for an installation (foreverwowcraft.state). */
  async state(installationId?: string): Promise<ForeverWowCraftState> {
    const installations = this.deps.installations.list();
    const installation = installations.find((i) => i.id === installationId);
    const consented = this.consented();
    const identity = this.deps.identity.has();
    if (!installations.some((i) => i.clientType === WowClientType.Forever)) {
      return { consented, client: "noForever", scanner: null, oldScanner: null, routes: null, scans: null, identity };
    }
    if (installation?.clientType !== WowClientType.Forever) {
      return { consented, client: "otherClient", scanner: null, oldScanner: null, routes: null, scans: null, identity };
    }
    const { addons } = await this.deps.addons.addonList(installation);
    const scanner =
      addons.find((a) => a.providerId === PROVIDER_ID.ForeverWowCraft && a.folderName === FWC_SCANNER_FOLDER) ?? null;
    const old = await this.#oldScanner(installation);
    return {
      consented,
      client: "forever",
      scanner,
      oldScanner: old ? { version: old.tocs.find((t) => t.version)?.version ?? null } : null,
      routes: await this.deps.routes(installation.id),
      scans: await this.deps.scans(installation.id),
      identity,
    };
  }

  /** The scanner under its old name; none while the installation can't be reached: its folder isn't read. */
  async #oldScanner(installation: WowInstallation): Promise<AddonFolder | undefined> {
    return (await this.deps.installations.availabilityOf(installation)) === "available" ? findOldScanner(installation) : undefined;
  }

  /** ForeverWowCraft in diagnostics: on or off, the identity's presence, and each Forever installation's routes and scans. */
  async diagnostics(): Promise<ForeverWowCraftDiagnostics> {
    const forever = this.deps.installations.list().filter((i) => i.clientType === WowClientType.Forever);
    return {
      enabled: !!this.deps.registry.usable(PROVIDER_ID.ForeverWowCraft),
      identity: this.deps.identity.has(),
      installations: await Promise.all(
        forever.map(async (i) => ({
          installationId: i.id,
          routes: await this.deps.routes(i.id),
          scans: await this.deps.scans(i.id),
        })),
      ),
    };
  }

  /** Forget WoWDeck's identity at the pipe (foreverwowcraft.forgetIdentity). */
  forgetIdentity(): { forgotten: boolean } {
    const forgotten = this.deps.identity.forget();
    this.deps.changed();
    return { forgotten };
  }

  /**
   * Replace the scanner's old name (foreverwowcraft.replaceOldScanner), as
   * the official helper does: back up WTF; prepare each account's saved
   * file under the new name; install the scanner unless a copy is on disk;
   * swap the saved files in; remove the old folder. A failure after the
   * backup puts the saved files back and leaves the old folder; the backup
   * stays.
   */
  async replaceOldScanner(installationId: string): Promise<ForeverWowCraftReplaceResult> {
    const installation = this.deps.installations.list().find((i) => i.id === installationId);
    if (!installation) {
      throw new NotFoundError("installation", installationId);
    }
    if (installation.clientType !== WowClientType.Forever) {
      throw new ValidationError("The scanner is for World of Warcraft: Forever");
    }
    if (!this.deps.registry.usable(PROVIDER_ID.ForeverWowCraft)) {
      throw new ValidationError("Turn ForeverWowCraft on first");
    }
    if (!(await this.#oldScanner(installation))) {
      throw new ValidationError(`There's no ${OLD_SCANNER_FOLDER} to replace`);
    }
    if ((await this.deps.gameStatus()) === "running") {
      throw new WtfBackupError("game_running", "Close World of Warcraft first. It rewrites the saved scans when you log out.");
    }

    const wtfPath = wtfPathFor(installation.location);
    const hasWtf = await isDirectory(wtfPath);
    const backup = hasWtf ? await this.deps.backupWtf(installation) : null;
    const carry = hasWtf ? await prepareCarry(wtfPath) : NO_CARRY;
    try {
      await this.#installScanner(installation);
      await carry.commit();
      try {
        await this.#removeOldFolder(installation);
      } catch (err) {
        await carry.undo();
        throw err;
      }
    } catch (err) {
      await carry.discard();
      throw err;
    } finally {
      this.deps.changed();
    }
    await carry.finish();
    return { backupFileName: backup?.fileName ?? null, carried: carry.count };
  }

  /** Install the scanner, unless a copy is on disk already (adopted, or a developer's: left alone). */
  async #installScanner(installation: WowInstallation): Promise<void> {
    const addonsPath = getAddonsPath(installation);
    if (await scanAddonFolder(FWC_SCANNER_FOLDER, join(addonsPath, FWC_SCANNER_FOLDER))) {
      return;
    }
    const { operation } = await this.deps.addons.install({
      intent: "install",
      providerId: PROVIDER_ID.ForeverWowCraft,
      externalId: FWC_SCANNER_ID,
      installation,
    });
    if (operation.status === "failed") {
      throw new InstallError(operation.error ?? "Couldn't install the scanner", operation.addonId ?? undefined);
    }
  }

  /** Remove the old folder through the addon service, managed or not; never a developer copy or more than it. */
  async #removeOldFolder(installation: WowInstallation): Promise<void> {
    const [removal] = await this.deps.addons.removeEach(
      installation,
      (folderName) => folderName === OLD_SCANNER_FOLDER,
      (owned, onDisk) => {
        if (onDisk.some(isDeveloperCopy)) {
          throw new ValidationError("Cannot remove a developer addon");
        }
        if (owned.some((name) => name !== OLD_SCANNER_FOLDER)) {
          throw new ValidationError(`${OLD_SCANNER_FOLDER} also owns other folders. Remove it from My Addons.`);
        }
      },
    );
    if (removal?.status !== "removed") {
      throw new InstallError(removal?.error ?? `Couldn't remove ${OLD_SCANNER_FOLDER}`);
    }
  }
}
