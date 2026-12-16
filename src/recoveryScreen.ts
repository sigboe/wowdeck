import { engine } from "./engineLink";
import { requestPluginUpdate } from "./pluginUpdate";
import { createRecoveryStore } from "./recoveryStore";

/** The one Recovery screen store (recoveryStore.ts), wired to main.py and Decky's installer. */
export const recoveryStore = createRecoveryStore({
  bridge: engine.bridge,
  requestUpdate: requestPluginUpdate,
});
