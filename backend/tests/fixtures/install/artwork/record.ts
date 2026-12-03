/**
 * Records what install.artwork reads from SteamGridDB's CDN, into
 * cassette.json beside this file. Needs the network, so it is never part
 * of `make test`:
 *
 *   cd backend && bun tests/fixtures/install/artwork/record.ts
 *
 * Three answers, all verbatim:
 * 1. Battle.net's pinned logo (ArtworkCatalogue.ts), the catalogue's
 *    smallest file (about 32 KB), as base64;
 * 2. Battle.net's pinned icon, the 256×256 PNG install.icon saves (#411),
 *    as base64;
 * 3. the CDN's answer for a file that isn't there: a logo path with a
 *    made-up hash. Its status is kept; the test answers a pinned URL with
 *    it, which is how a vanished file looks.
 *
 * No API key is involved: the CDN serves its files to anyone.
 */

import { join } from "node:path";
import { ARTWORK_CATALOGUE } from "../../../../src/wow/install/ArtworkCatalogue";
import { NetworkClient, NetworkError } from "../../../../src/wow/net/network";
import type { Cassette, Interaction } from "../../../providers/cassette";

export const PRESENT = ARTWORK_CATALOGUE["battle-net"].main!.logo.url;
export const ICON = ARTWORK_CATALOGUE["battle-net"].main!.icon.url;
export const VANISHED = "https://cdn2.steamgriddb.com/logo/00000000000000000000000000000000.png";

if (import.meta.main) {
  const network = new NetworkClient();
  const interactions: Interaction[] = [];
  for (const url of [PRESENT, ICON]) {
    const bytes = await network.getBytes(url);
    interactions.push({ method: "GET", url, status: 200, response: Buffer.from(bytes).toString("base64") });
  }
  try {
    await network.getBytes(VANISHED);
    throw new Error(`${VANISHED} answered; pick another made-up hash`);
  } catch (err) {
    if (!(err instanceof NetworkError) || err.status === undefined) throw err;
    interactions.push({ method: "GET", url: VANISHED, status: err.status });
  }
  const cassette: Cassette = { recordedAt: new Date().toISOString().slice(0, 10), interactions };
  await Bun.write(join(import.meta.dir, "cassette.json"), `${JSON.stringify(cassette, null, 2)}\n`);
}
