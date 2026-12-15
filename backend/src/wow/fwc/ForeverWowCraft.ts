/**
 * The ForeverWowCraft source's engine side (project-owned): the consent that
 * turns it on, and the state its destination shows. This ticket's state is
 * the scanner; the routes, scans and problems of the helper's port join it
 * later.
 */
import type { ForeverWowCraftState, ProviderInfo } from "../../api/contracts";
import { PROVIDER_ID } from "../../api/providers";
import type { AddonService } from "../addons/AddonService";
import type { InstallationService } from "../installation/InstallationService";
import type { ProviderRegistry } from "../providers/provider-registry";
import type { StateStore } from "../storage/StateStore";
import { WowClientType } from "../types";
import { FWC_SCANNER_FOLDER } from "./ForeverWowCraftProvider";

export interface ForeverWowCraftDeps {
  store: Pick<StateStore, "settings" | "updateSettings">;
  registry: Pick<ProviderRegistry, "setEnabled">;
  installations: Pick<InstallationService, "list">;
  addons: Pick<AddonService, "addonList">;
  /** ForeverWowCraft's state moved: the engine emits foreverwowcraft.changed. */
  changed: () => void;
  /** Epoch milliseconds, for the consent's stamp. */
  now?: () => number;
}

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
    if (!installations.some((i) => i.clientType === WowClientType.Forever)) {
      return { consented, client: "noForever", scanner: null };
    }
    if (installation?.clientType !== WowClientType.Forever) {
      return { consented, client: "otherClient", scanner: null };
    }
    const { addons } = await this.deps.addons.addonList(installation);
    const scanner =
      addons.find((a) => a.providerId === PROVIDER_ID.ForeverWowCraft && a.folderName === FWC_SCANNER_FOLDER) ?? null;
    return { consented, client: "forever", scanner };
  }
}
