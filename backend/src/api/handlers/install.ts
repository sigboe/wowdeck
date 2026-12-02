import type { HandlerTable } from "../../bridge/jsonl";
import { settle } from "../../bridge/jsonl";
import type { HandlerDeps } from "./deps";

/** Install WoW (GLOSSARY): every `install.*` method. */
export function installHandlers({ installWow, shortcutReadBack }: Pick<HandlerDeps, "installWow" | "shortcutReadBack">) {
  return {
    "install.shortcut": async ({ appId }) => ({ shortcut: await shortcutReadBack.find(appId) }),
    "install.createPrefix": ({ appId }) => settle(() => installWow.createPrefix(appId)),
  } satisfies Partial<HandlerTable>;
}
