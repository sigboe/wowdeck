import type { HandlerTable } from "../../bridge/jsonl";
import type { HandlerDeps } from "./deps";

/** Install WoW (GLOSSARY). */
export function installHandlers({ shortcutReadBack }: Pick<HandlerDeps, "shortcutReadBack">) {
  return {
    "install.shortcut": async ({ appId }) => ({ shortcut: await shortcutReadBack.find(appId) }),
  } satisfies Partial<HandlerTable>;
}
