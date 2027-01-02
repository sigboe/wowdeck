/**
 * Install WoW's live check of a WoW client on Blizzard's patch service
 * (GLOSSARY: Patch product): is the client still served, or retired?
 *
 * The versions endpoint answers a pipe-separated table (Blizzard's "BPSV"):
 * a header line of `Name!TYPE:size` columns, `## seqn = <n>` comment lines,
 * then one row per region:
 *
 *   Region!STRING:0|BuildConfig!HEX:16|…|VersionsName!String:0|…
 *   ## seqn = 4168581
 *   us|5604ce35…|…|1.15.9.70576|…
 *
 * What "retired" means, from the answers recorded on 2026-12-02
 * (backend/tests/fixtures/install/patch-versions):
 * - A product the service no longer knows answers 404 "No matched data for
 *   selector" (`wow_classic_era_beta`, an ended beta; `wow_forever`, which
 *   was never a patch product).
 * - A product it still knows but serves no build for answers 200 with the
 *   header and seqn and no region row (`wowe3`).
 * Both are retired. A product is live when at least one region row names
 * a build: a non-empty BuildConfig and VersionsName.
 * Products Blizzard has closed to players but still publishes builds for
 * (`wowz`, Season of Mastery, still answered 1.14.4) count as live: the
 * patch service has no other signal. Only the five clients the client
 * table marks installable are ever asked about, so this never offers one.
 *
 * Anything else is no answer at all, never "retired": a dropped
 * connection, a timeout, a 5xx or 429 after NetworkClient's retries,
 * another 4xx, or a 200 whose body isn't a versions table (a captive
 * portal's page). The caller fails rather than guess.
 */

import { NetworkError, type NetworkClient } from "../net/network";

/** The US patch service over HTTPS; the Agent's own `us.patch.battle.net:1119` is plain HTTP. */
export const PATCH_VERSIONS_URL = (product: string) =>
  `https://us.version.battle.net/v2/products/${encodeURIComponent(product)}/versions`;

/** A versions answer was about 1.2 KB in December 2026. */
const MAX_BYTES = 256 * 1024;
const TIMEOUT_MS = 15_000;
/**
 * The same for one try of a check whether there is a connection at all
 * (ClientDownloadRunner's #unreachable): with NetworkClient's two retries
 * the player waits at most about 20 s for it, not 46 s.
 */
export const CONNECTION_TIMEOUT_MS = 6_000;

export type PatchStatus = "live" | "retired";

/** The patch service gave no usable answer for `product`. */
export class PatchServiceUnreachable extends Error {
  constructor(
    readonly product: string,
    /** Why, for the log: never a URL. */
    readonly why: string,
  ) {
    super(`Blizzard's patch service gave no answer for ${product}: ${why}`);
    this.name = "PatchServiceUnreachable";
  }
}

/** One region's row of a versions table. */
export interface VersionsRow {
  region: string;
  /** The build config's hash on Blizzard's CDN; empty when the row names no build. */
  buildConfig: string;
  versionsName: string;
}

/** A versions answer's region rows; null when it isn't a versions table. */
export function parseVersionsTable(text: string): VersionsRow[] | null {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
  const header = lines[0]?.split("|").map((column) => column.split("!")[0]);
  if (!header) return null;
  const region = header.indexOf("Region");
  const build = header.indexOf("BuildConfig");
  const version = header.indexOf("VersionsName");
  if (region < 0 || build < 0 || version < 0) return null;
  const rows = lines.slice(1).filter((line) => !line.startsWith("#")).map((line) => line.split("|"));
  if (rows.some((row) => row.length !== header.length)) return null;
  return rows.map((row) => ({ region: row[region]!, buildConfig: row[build]!, versionsName: row[version]! }));
}

/** Live or retired, from a versions answer's text; null when it isn't a versions table. */
export function parsePatchVersions(text: string): PatchStatus | null {
  const rows = parseVersionsTable(text);
  if (!rows) return null;
  return rows.some((row) => row.buildConfig !== "" && row.versionsName !== "") ? "live" : "retired";
}

/** Ask the patch service about `product`, each try within `timeoutMs`. Throws PatchServiceUnreachable when it can't tell. */
export async function patchStatus(network: NetworkClient, product: string, timeoutMs = TIMEOUT_MS): Promise<PatchStatus> {
  let text: string;
  try {
    text = await network.getText(PATCH_VERSIONS_URL(product), { timeoutMs, maxBytes: MAX_BYTES });
  } catch (err) {
    if (err instanceof NetworkError && err.status === 404) return "retired";
    const why = err instanceof NetworkError && err.status !== undefined ? `HTTP ${err.status}` : "no connection";
    throw new PatchServiceUnreachable(product, why);
  }
  const status = parsePatchVersions(text);
  if (!status) throw new PatchServiceUnreachable(product, "not a versions table");
  return status;
}
