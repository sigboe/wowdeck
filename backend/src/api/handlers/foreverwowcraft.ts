/**
 * RPC handlers: the ForeverWowCraft source's consent, its destination's
 * state and the replacement of the scanner's old name.
 */

import type { HandlerTable } from "../../bridge/jsonl";
import type { ForeverWowCraft } from "../../wow/fwc/ForeverWowCraft";

/** What the ForeverWowCraft handlers use. */
export interface ForeverWowCraftHandlerDeps {
  fwc: Pick<ForeverWowCraft, "acceptConsent" | "state" | "replaceOldScanner">;
}

export function foreverWowCraftHandlers({ fwc }: ForeverWowCraftHandlerDeps) {
  return {
    "foreverwowcraft.state": async (params) => fwc.state(params.installationId),
    "foreverwowcraft.acceptConsent": async () => ({ providers: await fwc.acceptConsent() }),
    "foreverwowcraft.replaceOldScanner": async (params) => fwc.replaceOldScanner(params.installationId),
  } satisfies Partial<HandlerTable>;
}
