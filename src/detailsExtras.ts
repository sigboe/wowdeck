import { engine } from "./engineLink";
import { FWC_PLANS_ID, PROVIDER_ID } from "../backend/src/api/providers";
import type { TradeSkillMasterNewsItem } from "../backend/src/api/contracts";

/** What Details shows of an addon beyond its result, decided before it opens (#510). */
export interface DetailsExtras {
  /** The News page's items; none for every addon but TradeSkillMaster. */
  news?: TradeSkillMasterNewsItem[];
  /** No Changelog page (the Plans library, which never has releases). */
  withoutChangelog?: boolean;
  /** The installation Details is about; the active one when absent. */
  installationId?: string;
}

/**
 * Read before Details opens, so its pages never change while it is open:
 * TradeSkillMaster's news of the installation Details is opened for, and
 * whether the addon has a Changelog. News that can't be read is no News
 * page: Details still opens. Only TradeSkillMaster waits for a read; every
 * other addon's answer is there at once, so its Details opens at once.
 */
export function detailsExtras(
  addon: { providerId: string; externalId: string },
  installationId: string,
): DetailsExtras | Promise<DetailsExtras> {
  if (addon.providerId === PROVIDER_ID.ForeverWowCraft && addon.externalId === FWC_PLANS_ID) {
    return { withoutChangelog: true, installationId };
  }
  if (
    addon.providerId === PROVIDER_ID.TradeSkillMaster &&
    addon.externalId === "TradeSkillMaster"
  ) {
    // A failed read is silent on purpose: nothing alerts the player to news (#510).
    return engine.rpc("tradeskillmaster.news", { installationId }).then(
      ({ news }) => ({ news, installationId }),
      () => ({ installationId }),
    );
  }
  return { installationId };
}
