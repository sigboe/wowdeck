/**
 * Every registered provider, what it declares it can do, and the requests
 * the contract suite (provider-contract.test.ts) makes of it. record.ts makes
 * the same requests against the real services to record the cassettes, so
 * the two never drift apart.
 */

import { realpathSync } from "node:fs";
import type { NetworkClient } from "../../src/wow/net/network";
import type { WowInstallation } from "../../src/wow/models";
import { WowClientType } from "../../src/wow/types";
import { AddonProvider, type DiscoverList } from "../../src/wow/providers/addon-provider";
import { CurseForgeProvider } from "../../src/wow/providers/curseforge/CurseForgeProvider";
import { FileProvider } from "../../src/wow/providers/file/FileProvider";
import { GitHubProvider } from "../../src/wow/providers/github/GitHubProvider";
import { ForeverWowCraftProvider } from "../../src/wow/fwc/ForeverWowCraftProvider";
import { TukUiAddonProvider } from "../../src/wow/providers/tukui/TukUiAddonProvider";
import { WowInterfaceProvider } from "../../src/wow/providers/wowinterface/WowInterfaceProvider";
import { WowUpHubProvider } from "../../src/wow/providers/wowup-hub/WowUpHubProvider";
import { TradeSkillMasterAuth, TradeSkillMasterProvider } from "../../src/wow/tsm/TradeSkillMasterAuth";
import { ProviderRegistry } from "../../src/wow/providers/provider-registry";
import { ZipProvider } from "../../src/wow/providers/zip/ZipProvider";

export type Capability =
  | "search"
  | "urlImport"
  | "getById"
  | "getAll"
  | "discover"
  | "description"
  | "changelog"
  | "categories";

/** Credentials for recording only; replay never needs them, since cassettes keep no headers. */
export interface Credentials {
  curseForgeKey?: string;
  githubToken?: string;
}

export interface ProviderScenario {
  /** Directory under fixtures/providers/ holding the cassette; none for a provider that never asks the network. */
  fixture?: string;
  make(network: NetworkClient, credentials: Credentials): AddonProvider;
  capabilities: Capability[];
  /** Session-backed results are exercised by the local endpoint/RPC suite. */
  sessionRequired?: boolean;
  /** The catalog search text, or the link for a URL import. */
  query?: string;
  addonId: string;
  /** An id the source does not have, for getAll's `gone`. */
  missingId?: string;
  /** The installation every request is made for; Retail when absent. */
  installation?: WowInstallation;
}

export const installation: WowInstallation = {
  id: "retail",
  clientType: WowClientType.Retail,
  location: "/wow/_retail_",
  label: "_retail_",
  displayName: "Retail",
  selected: false,
  defaultAddonChannelType: 0,
  source: "detected",
};

/** The hub has lists of its own for Forever (and Forever Beta). */
export const foreverInstallation: WowInstallation = {
  ...installation,
  id: "forever",
  clientType: WowClientType.Forever,
  location: "/wow/_forever_",
  label: "_forever_",
  displayName: "Forever",
};

const HUB_URL = "https://hub.wowup.io";
const ARCHIVE = realpathSync(`${import.meta.dir}/../fixtures/archives/addon.7z`);

export const scenarios: ProviderScenario[] = [
  {
    // The catalogue comes over the session's socket; Details' text is WoWDeck's own and the installed addon's (#510).
    make: () => new TradeSkillMasterProvider(new TradeSkillMasterAuth("/unused", new ProviderRegistry())),
    capabilities: ["getById", "getAll", "description", "changelog"],
    sessionRequired: true,
    addonId: "TradeSkillMaster",
  },
  {
    fixture: "curseforge",
    // A placeholder key on replay: the provider refuses to ask without one.
    make: (network, { curseForgeKey }) => new CurseForgeProvider(network, () => curseForgeKey ?? "replay"),
    capabilities: ["search", "getById", "getAll", "discover", "description", "changelog", "categories"],
    query: "details",
    addonId: "61284", // Details! Damage Meter
    missingId: "999999999",
  },
  {
    fixture: "github",
    make: (network, { githubToken }) => new GitHubProvider(network, () => githubToken),
    capabilities: ["urlImport", "getById", "getAll", "description", "changelog"],
    query: "https://github.com/BigWigsMods/BigWigs",
    addonId: "BigWigsMods/BigWigs",
    missingId: "BigWigsMods/no-such-addon-wowdeck-fixture",
  },
  {
    // Hand-built from the scanner RPC test's synthetic releases, in the real
    // repository's shape (the helper's zip, its installer and the scanner's
    // zip side by side); recording replaces them with the real repository's.
    // Install from URL still routes to GitHub (Catalogue.resolveUrlImport);
    // asked directly, this source answers only for its own repository.
    fixture: "github/foreverwowcraft",
    make: (network, { githubToken }) =>
      new ForeverWowCraftProvider(network, () => githubToken, () => true, "WoWDeck/0.0.0 (Steam Deck)"),
    capabilities: ["urlImport", "getById", "getAll", "description", "changelog"],
    query: "https://github.com/ForeverWowCraft/ForeverWowCraft-Helper",
    addonId: "ForeverWowCraft/ForeverWowCraft-Helper",
    missingId: "ForeverWowCraft/no-such-addon-wowdeck-fixture",
    installation: foreverInstallation,
  },
  {
    fixture: "wowinterface",
    make: (network) => new WowInterfaceProvider(network),
    capabilities: ["urlImport", "getById", "getAll", "description", "changelog"],
    query: "https://www.wowinterface.com/downloads/info24449-JWRepBar.html",
    addonId: "24449", // JWRepBar
    missingId: "999999999",
  },
  {
    fixture: "tukui",
    make: (network) => new TukUiAddonProvider(network),
    capabilities: ["search", "getById", "getAll"],
    query: "elvui",
    addonId: "-2", // ElvUI
    missingId: "999999999",
  },
  {
    fixture: "wowup-hub",
    make: (network) => new WowUpHubProvider(HUB_URL, HUB_URL, network),
    capabilities: ["search", "getById", "getAll", "discover"],
    query: "elvui",
    addonId: "2797823", // ElvUI_MerathilisUI
    missingId: "999999999",
  },
  {
    fixture: "wowup-hub-forever",
    make: (network) => new WowUpHubProvider(HUB_URL, HUB_URL, network),
    capabilities: ["search", "getById", "getAll", "discover"],
    query: "questie",
    addonId: "47671", // Questie
    missingId: "999999999",
    installation: foreverInstallation,
  },
  {
    make: () => new ZipProvider(),
    capabilities: ["urlImport", "getById"],
    query: "https://example.org/files/SomeAddon-1.2.zip",
    addonId: "https://example.org/files/SomeAddon-1.2.zip",
  },
  {
    make: () => new FileProvider(),
    capabilities: ["getById"],
    addonId: ARCHIVE,
  },
];

export const DISCOVER_COUNT = 5;
export const DISCOVER_LISTS: DiscoverList[] = ["latest", "popular"];

/** The provider's own word on what it can do: the capability methods it implements, and which defaults it overrides. */
export function declaredCapabilities(provider: AddonProvider): Capability[] {
  const overrides = (method: keyof AddonProvider) => provider[method] !== AddonProvider.prototype[method];
  const all: Array<[Capability, boolean]> = [
    ["search", !!provider.searchByQuery],
    ["urlImport", !!provider.resolveUrl],
    ["getById", overrides("getById")],
    ["getAll", !!provider.getAll],
    ["discover", !!provider.getDiscoverPage],
    ["description", overrides("getDescription")],
    ["changelog", overrides("getChangelog")],
    ["categories", !!provider.getCategories],
  ];
  return all.filter(([, has]) => has).map(([capability]) => capability);
}

/** What each capability asks of the provider; the suite checks the answers. */
export const exercise: Record<Capability, (provider: AddonProvider, scenario: ProviderScenario) => Promise<unknown>> = {
  search: (p, s) => p.searchByQuery!(s.query!, on(s)),
  urlImport: (p, s) => p.resolveUrl!(s.query!, on(s)),
  getById: (p, s) => p.getById(s.addonId, on(s)),
  getAll: (p, s) => p.getAll!(on(s), [s.addonId, ...(s.missingId ? [s.missingId] : [])]),
  discover: (p, s) => Promise.all(DISCOVER_LISTS.map((list) => p.getDiscoverPage!(list, on(s), 0, DISCOVER_COUNT))),
  description: (p, s) => p.getDescription(s.addonId),
  changelog: (p, s) => p.getChangelog(s.addonId, on(s)),
  categories: (p, s) => p.getCategories!(on(s)),
};

function on(scenario: ProviderScenario): WowInstallation {
  return scenario.installation ?? installation;
}
