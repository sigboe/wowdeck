/** RPC handlers: The installation list (InstallationService). */

import type { HandlerTable } from "../../bridge/jsonl";
import type { AddonService } from "../../wow/addons/AddonService";
import type { InstallationService } from "../../wow/installation/InstallationService";
import { getClientTypeForGameType } from "../../wow/utils/gametype";

/** What the installation handlers use. */
export interface InstallationsDeps {
  installationService: Pick<
    InstallationService,
    "update" | "listed" | "find" | "select" | "addManual" | "inspect" | "remove" | "list" | "require"
  >;
  service: Pick<AddonService, "recovery" | "recoveryStatuses" | "retryRecovery" | "verifyRecovery">;
  /** The home installation detection scans. */
  homeDir: string;
}

export function installationsHandlers({ installationService, service, homeDir }: InstallationsDeps) {
  return {
    "installations.update": async (params) => ({ installation: await installationService.update(params.installationId, params) }),

    "installations.list": async () => ({ installations: await installationService.listed() }),

    // Find WoW installations: unlike the startup scan, it brings back removed installations it finds.
    "installations.detect": async () => installationService.find(homeDir),

    "installations.select": async (params) => ({ installation: await installationService.select(params.installationId) }),

    "installations.add": async (params) => ({
      installations: await installationService.addManual(params.path, {
        displayName: params.displayName,
        clientType: params.clientType === undefined ? undefined : getClientTypeForGameType(params.clientType),
      }),
    }),

    "installations.inspect": async (params) => ({ found: await installationService.inspect(params.path) }),

    "installations.remove": async (params) => {
      await installationService.remove(params.installationId);
      return { installationId: params.installationId };
    },

    "installations.recoveryStatus": async () => ({
      installations: await service.recoveryStatuses(),
      stateFile: service.recovery.stateFile(),
    }),

    "installations.recoveryDetails": async (params) =>
      service.recovery.details(installationService.require(params.installationId)),

    "installations.retryRecovery": async (params) => service.retryRecovery(params.installationId),

    "installations.verifyRecovery": async (params) => service.verifyRecovery(params.installationId),
  } satisfies Partial<HandlerTable>;
}
