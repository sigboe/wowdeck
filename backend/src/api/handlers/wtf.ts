/** RPC handlers: WTF backup and restore (docs/wtf-backup.md): create/restore run as jobs reporting through wtf.progress / wtf.completed. */

import type { HandlerTable } from "../../bridge/jsonl";
import { WtfBackupError } from "../../wow/wtf/errors";
import type { InstallationService } from "../../wow/installation/InstallationService";
import type { WtfBackupService } from "../../wow/wtf/WtfBackupService";
import type { WtfJobRunner, WtfJobTarget } from "../../wow/wtf/WtfJobRunner";
import type { WtfStartupRecovery } from "../../wow/wtf/WtfStartupRecovery";

/** What the WTF handlers use. */
export interface WtfDeps {
  wtfService: Pick<WtfBackupService, "deleteBackup" | "gameStatus" | "importBackup" | "listBackups" | "listCopySources" | "measure">;
  wtfJobs: Pick<WtfJobRunner, "cancel" | "current" | "startCopy" | "startCopyCurrent" | "startCreate" | "startRestore">;
  /** The WTF job target for an installation. */
  wtfJobTarget: (installationId: string) => WtfJobTarget;
  installationService: Pick<InstallationService, "availabilityOf" | "list" | "reachable" | "require" | "requireAvailable">;
  /** A job waits for its installation's WTF startup recovery, which runs when a folder that was out is back. */
  wtfRecovery: Pick<WtfStartupRecovery, "ready">;
}

export function wtfHandlers({ wtfService, wtfJobs, wtfJobTarget, installationService, wtfRecovery }: WtfDeps) {
  /**
   * The target of a job that reads or writes its WTF folder: refused with
   * InstallationUnavailableError while the installation's folder can't be
   * reached (GLOSSARY: Unavailable installation), and acting only once
   * the folder's WTF startup recovery is done.
   */
  const reachableTarget = async (installationId: string): Promise<WtfJobTarget> => {
    await installationService.requireAvailable(installationService.require(installationId));
    await wtfRecovery.ready(installationId);
    return wtfJobTarget(installationId);
  };
  return {
    "wtf.list": async (params) => {
      const target = wtfJobTarget(params.installationId);
      // A folder out of reach isn't read (a dead mount doesn't time out); its stored backups still list.
      const reachable =
        (await installationService.availabilityOf(installationService.require(params.installationId))) === "available";
      const [listed, measured, gameRunning] = await Promise.all([
        wtfService.listBackups(target),
        reachable ? wtfService.measure(target) : { exists: false },
        wtfService.gameStatus(),
      ]);
      return {
        wtfExists: measured.exists,
        backupDir: listed.backupDir,
        dirAvailable: listed.dirAvailable,
        backups: listed.backups,
        totalBackupBytes: listed.totalBackupBytes,
        gameRunning,
        job: wtfJobs.current(),
      };
    },

    // create/restore return immediately: the work runs as a job (one RPC at a time is served and the bridge
    // times out after 120 s), reporting through wtf.progress / wtf.completed events.
    "wtf.create": async (params) => wtfJobs.startCreate(await reachableTarget(params.installationId)),

    "wtf.restore": async (params) =>
      wtfJobs.startRestore(await reachableTarget(params.installationId), params.fileName, {
        acceptUnknownFlavor: params.acceptUnknownFlavor === true,
        // Passed as given: absent means the service default (off for a restore, on for a copy).
        keepCurrentConfig: params.keepCurrentConfig,
      }),

    "wtf.copySources": async (params) => {
      const target = wtfJobTarget(params.installationId);
      // Current settings come only from folders that can be reached now.
      const installed = (await installationService.reachable(installationService.list())).map((i) => wtfJobTarget(i.id));
      return wtfService.listCopySources(target, installed);
    },

    "wtf.copy": async (params) => {
      const target = await reachableTarget(params.installationId);
      const { keepCurrentConfig } = params;
      if ("fileName" in params) {
        return wtfJobs.startCopy(target, params.sourceFlavor, params.fileName, {
          keepCurrentConfig,
          acceptUnknownFlavor: params.acceptUnknownFlavor === true,
        });
      }
      // Current settings: the named installation must be the named version.
      const source = params.sourceInstallationId ? await reachableTarget(params.sourceInstallationId) : null;
      if (!source || source.flavor !== params.sourceFlavor) {
        throw new WtfBackupError("not_found", "That WoW version isn't installed any more.");
      }
      return wtfJobs.startCopyCurrent(target, source, { keepCurrentConfig });
    },

    "wtf.delete": async (params) => {
      // Refused while a job runs: the service takes the job lock.
      await wtfService.deleteBackup(wtfJobTarget(params.installationId), params.fileName);
      return { fileName: params.fileName };
    },

    "wtf.import": async (params) => {
      // Refused while a job runs: the service takes the job lock.
      return wtfService.importBackup(wtfJobTarget(params.installationId), params.path);
    },

    "wtf.cancel": async (params) => wtfJobs.cancel(params.jobId),
  } satisfies Partial<HandlerTable>;
}
