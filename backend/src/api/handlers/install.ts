import type { HandlerTable } from "../../bridge/jsonl";
import { settle } from "../../bridge/jsonl";
import type { HandlerDeps } from "./deps";

/** Install WoW (GLOSSARY): every `install.*` method. */
export function installHandlers({ installWow, shortcutReadBack }: Pick<HandlerDeps, "installWow" | "shortcutReadBack">) {
  return {
    "install.available": async () => installWow.available(),
    "install.battleNets": () => settle(() => installWow.battleNets()),
    "install.shortcut": async ({ appId }) => ({ shortcut: await shortcutReadBack.find(appId) }),
    "install.createPrefix": ({ appId }) => settle(() => installWow.createPrefix(appId)),
    "install.launcher": ({ appId }) => settle(() => installWow.launcher(appId)),
    "install.setupBattleNet": ({ appId, lang }) => settle(() => installWow.setupBattleNet(appId, lang)),
    "install.clients": () => settle(() => installWow.clients()),
    "install.setupJob": async () => ({ job: installWow.setupJob() }),
  } satisfies Partial<HandlerTable>;
}
