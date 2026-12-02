import type { HandlerTable } from "../../bridge/jsonl";
import { settle } from "../../bridge/jsonl";
import type { HandlerDeps } from "./deps";

/** Install WoW (GLOSSARY: Install WoW): every `install.*` method. */
export function installHandlers({ installWow }: Pick<HandlerDeps, "installWow">) {
  return {
    "install.createPrefix": ({ appId }) => settle(() => installWow.createPrefix(appId)),
  } satisfies Partial<HandlerTable>;
}
