/** RPC handlers: the ForeverWowCraft source's consent and its destination's state. */

import type { HandlerTable } from "../../bridge/jsonl";
import type { ForeverWowCraft } from "../../wow/fwc/ForeverWowCraft";

/** What the ForeverWowCraft handlers use. */
export interface ForeverWowCraftHandlerDeps {
  fwc: Pick<ForeverWowCraft, "acceptConsent" | "state">;
}

export function foreverWowCraftHandlers({ fwc }: ForeverWowCraftHandlerDeps) {
  return {
    "foreverwowcraft.state": async (params) => fwc.state(params.installationId),
    "foreverwowcraft.acceptConsent": async () => ({ providers: await fwc.acceptConsent() }),
  } satisfies Partial<HandlerTable>;
}
