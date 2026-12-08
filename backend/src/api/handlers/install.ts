import type { HandlerTable } from "../../bridge/jsonl";
import { settle } from "../../bridge/jsonl";
import type { HandlerDeps } from "./deps";

/** Install WoW (GLOSSARY): every `install.*` method. */
export function installHandlers({
  installWow,
  shortcutReadBack,
  wowFolders,
  clientSizes,
  artwork,
  cardAdopt,
  cards,
}: Pick<HandlerDeps, "installWow" | "shortcutReadBack" | "wowFolders" | "clientSizes" | "artwork" | "cardAdopt" | "cards">) {
  return {
    "install.available": async () => installWow.available(),
    "install.battleNets": () => settle(() => installWow.battleNets()),
    "install.shortcut": async ({ appId }) => ({ shortcut: await shortcutReadBack.find(appId) }),
    "install.launcher": ({ appId, card }) => settle(() => installWow.launcher(appId, card)),
    "install.cardBranding": ({ appId, branding }) => settle(() => installWow.cardBranding(appId, branding)),
    "install.adoptable": (params) => cardAdopt.adoptable(params?.findWow === true),
    "install.adopt": ({ appId, card, findWow }) => settle(() => cardAdopt.adopt(appId, card, findWow === true)),
    "install.cardsGettingReady": async () => ({ cards: cards.gettingReady() }),
    "install.cardsMoved": () => cards.moved(),
    "install.clients": () => settle(() => installWow.clients()),
    "install.wowFolders": (params) => settle(() => wowFolders.list(params?.versionUid)),
    "install.checkWowFolder": ({ folder, versionUid }) => settle(() => wowFolders.check(folder, versionUid)),
    "install.clientSize": ({ versionUid }) => settle(() => clientSizes.forClient(versionUid)),
    "install.artwork": ({ branding, slot }) => settle(() => artwork.image(branding, slot)),
    "install.icon": ({ appId, branding }) => settle(() => artwork.icon(appId, branding)),
    "install.downloadState": async () => installWow.downloadState(),
    "install.run": (request) => settle(async () => installWow.run(request)),
    "install.runState": async () => installWow.runState(),
    "install.pause": () => settle(() => installWow.pause()),
    "install.resume": () => settle(() => installWow.resume()),
    "install.cancel": () => settle(() => installWow.cancel()),
    "install.gameplay": async (report) => installWow.learn({ type: "gameplay", report }),
  } satisfies Partial<HandlerTable>;
}
