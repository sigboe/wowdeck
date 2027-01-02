/** Which read errors are the drive's own, so they say nothing about what is on it. */

/** What reading a drive that is going away fails with. */
const DRIVE_GONE = new Set(["EIO", "ENODEV", "ENXIO", "ESTALE", "ESHUTDOWN"]);

/** For a read's catch: `otherwise`, or the error when the drive itself failed. */
export function unlessDriveGone<T>(otherwise: T): (err: unknown) => T {
  return (err) => {
    if (DRIVE_GONE.has((err as { code?: string }).code ?? "")) throw err;
    return otherwise;
  };
}
