/**
 * Discovery formats adapted from tsm/wow/accounts.py, saved_variables.py and
 * game_versions.py, tsm-app-linux (MIT), commit 1908e34930f742a3a9ce754faf4e1839431fff3a.
 * See docs/tsm-provenance.md and THIRD_PARTY_NOTICES.md. Files are data, never Lua code.
 */
import { lstat, readdir, readFile } from "../fs/disk";
import { basename, join } from "node:path";
import type { WowInstallation } from "../models";
import { readTradeSkillMasterAsync, safePathAsync, savedVariables } from "./SavedVariables";

const versions: Record<string, { folder: string; prefix: string }> = {
  Retail: { folder: "_retail_", prefix: "" },
  Wrath: { folder: "_classic_", prefix: "BCC-" },
  "Classic Era": { folder: "_classic_era_", prefix: "Classic-" },
  "Classic Era - Hardcore": { folder: "_classic_era_", prefix: "HC-" },
  "Season of Discovery": { folder: "_classic_era_", prefix: "SoD-" },
  "Classic Era - Fresh": { folder: "_anniversary_", prefix: "Fresh-" },
  Forever: { folder: "_forever_", prefix: "Forever-" },
};
export const realmFolders = Object.fromEntries(Object.entries(versions).map(([name, v]) => [name, v.folder]));
export function regionKey(version: string, region: string): string | undefined {
  return versions[version] ? versions[version].prefix + region.toUpperCase() : undefined;
}
export function realmKey(name: string, faction: string): string {
  return faction.toUpperCase() === "ALL" ? name : name + "-" + faction[0]!.toUpperCase() + faction.slice(1).toLowerCase();
}
export function matchesFlavor(i: WowInstallation, version: string): boolean {
  return realmFolders[version] === basename(i.location) || (i.clientType === 0 && version === "Retail");
}
async function directories(path: string): Promise<string[]> {
  if (!(await safePathAsync(path))) return [];
  try { return (await readdir(path, { withFileTypes: true })).filter((e) => e.isDirectory() && e.name !== "SavedVariables").map((e) => e.name).sort(); }
  catch { return []; }
}
async function text(path: string): Promise<string> {
  if (!(await safePathAsync(path))) return "";
  try { const st = await lstat(path); return st.isFile() && st.size <= 16 * 1024 * 1024 ? await readFile(path, "utf8") : ""; }
  catch { return ""; }
}
export interface CharacterRealm {
  installationId: string; name: string; region: string; faction: string;
  recent: number; retail: boolean;
}
export async function discoverCharacters(installations: WowInstallation[]): Promise<CharacterRealm[]> {
  const result: CharacterRealm[] = [];
  for (const i of installations) {
    const retail = i.clientType === 0;
    const wtf = join(i.location, "WTF");
    const portal = (await text(join(wtf, "Config.wtf"))).match(/SET\s+portal\s+"([a-z]+)"/i)?.[1]?.toLowerCase();
    for (const account of await directories(join(wtf, "Account"))) {
      const root = join(wtf, "Account", account);
      const times = new Map<string, number>();
      for (const realm of await directories(root)) {
        for (const character of await directories(join(root, realm))) {
          try { const st = await lstat(join(root, realm, character)); times.set(realm, Math.max(times.get(realm) ?? 0, st.mtimeMs)); }
          catch { /* Character disappeared during scan. */ }
        }
      }
      if (retail) {
        if (portal) for (const [name, recent] of times) result.push({ installationId: i.id, name, region: portal, faction: "ALL", recent, retail });
      } else {
        const helperFile = await savedVariables.readAsync(join(root, "SavedVariables/TradeSkillMaster_AppHelper.lua"));
        const helper = helperFile.status === "ok" ? helperFile.globals.TradeSkillMaster_AppHelperDB : undefined;
        const saved = await readTradeSkillMasterAsync(join(root, "SavedVariables/TradeSkillMaster.lua"));
        const helperRegion = helper && typeof helper === "object" ? helper.region : undefined;
        const region = typeof helperRegion === "string" ? helperRegion.split("-").find((s: string) => /^(eu|us|kr|tw|cn)$/i.test(s))?.toLowerCase() : undefined;
        const scopeKeys = saved.status === "ok" ? saved.db._scopeKeys : undefined;
        const scopes = scopeKeys && typeof scopeKeys === "object" ? scopeKeys.factionrealm : undefined;
        if (!region || !scopes || typeof scopes !== "object") continue;
        for (const scope of Object.values(scopes)) {
          if (typeof scope !== "string") continue;
          const match = scope.match(/^(Horde|Alliance) - (.+)$/);
          if (!match) continue;
          result.push({ installationId: i.id, name: match[2]!, region, faction: match[1]!.toUpperCase(), recent: times.get(match[2]!) ?? Math.max(0, ...times.values()), retail });
        }
      }
    }
  }
  return result.sort((a, b) => b.recent - a.recent || Number(b.retail) - Number(a.retail) || a.name.localeCompare(b.name) || a.faction.localeCompare(b.faction));
}
