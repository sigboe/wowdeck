/**
 * Extracted and adapted from WowUp (GPL-3.0).
 * Upstream: wowup-electron/src/app/services/toc/toc.service.ts
 * Commit: 4fdae600d94ad7dd187a6bc93b517e657100b01a
 * Modified: yes — converted Angular service to pure functions on Bun.file;
 *   FileService dependency removed; also reads `## OptionalDeps`; every
 *   field is read for one client, by the load conditions on its lines
 *   (upstream: the title only).
 * See docs/wowup-provenance.md.
 */

import { basename } from "node:path";
import type { Toc } from "./toc";
import {
  TOC_AUTHOR,
  TOC_DEPENDENCIES,
  TOC_INTERFACE,
  TOC_NOTES,
  TOC_OPTIONAL_DEPS,
  TOC_REQUIRED_DEPS,
  TOC_TITLE,
  TOC_VERSION,
  TOC_WEBSITE,
  TOC_X_ADDON_PROVIDER,
  TOC_X_CURSE_PROJECT_ID,
  TOC_X_LOADONDEMAND,
  TOC_X_PART_OF,
  TOC_X_TUKUI_PROJECTID,
  TOC_X_TUKUI_PROJECTFOLDERS,
  TOC_X_WAGO_ID,
  TOC_X_WEBSITE,
  TOC_X_WOWI_ID,
} from "./toc";
import { bunFile } from "../fs/disk";
import type { WowClientType } from "../types";
import { isLoadConditionMet, stripLoadConditions } from "../utils/toc";

export function stripColorCode(str: string): string {
  if (!str.includes("|c")) {
    return str;
  }
  return str.replace(/(\|c[a-z0-9]{8})|(\|r)/gi, "").trim();
}

export function stripTextureCode(str: string): string {
  if (!str.includes("|T")) {
    return str;
  }
  return str.replace(/(\|T.*\|t)/g, "").trim();
}

function stripEncodedChars(value: string): string {
  return stripNewLineChars(stripTextureCode(stripColorCode(value)));
}

function stripNewLineChars(value: string): string {
  return value.replace(/\|r/g, "");
}

/** A TOC's text and the client it is read for. */
interface TocSource {
  text: string;
  clientType: WowClientType;
}

interface TocLine {
  value: string;
  /** Whether the line's load conditions hold for the client; undefined without any. */
  met: boolean | undefined;
}

function getLines(key: string, toc: TocSource): TocLine[] {
  return [...toc.text.matchAll(new RegExp(`^## ${key}:(.*?)$`, "gm"))].map(([, raw]) => ({
    value: stripEncodedChars(stripLoadConditions(raw!.trim())),
    met: isLoadConditionMet(raw!, toc.clientType),
  }));
}

/** The values that apply to the client: the first line without a condition, then each line whose conditions hold. */
function getApplying(key: string, toc: TocSource): string[] {
  const lines = getLines(key, toc);
  return [...lines.filter((l) => l.met === undefined).slice(0, 1), ...lines.filter((l) => l.met)].map((l) => l.value);
}

/** The client's value: of several lines that apply the last one, as in the game. With none, the first line's. */
function getValue(key: string, toc: TocSource): string {
  return getApplying(key, toc).at(-1) ?? getLines(key, toc)[0]?.value ?? "";
}

function getValueArray(key: string, toc: TocSource): string[] {
  const value = getValue(key, toc);
  return [...new Set(value.split(",").map((x) => x.trim()))].filter((x) => x !== "");
}

function getWebsite(toc: TocSource): string {
  return getValue(TOC_WEBSITE, toc) || getValue(TOC_X_WEBSITE, toc);
}

/** Dependency lines add up, as in the game, and one for another client is no dependency here. */
function getDependencies(key: string, toc: TocSource): string {
  return getApplying(key, toc).join(", ");
}

function getDependencyList(toc: TocSource, ...keys: string[]): string[] {
  return keys
    .flatMap((key) => getDependencies(key, toc).split(","))
    .map((dep) => dep.trim())
    .filter((dep) => !!dep);
}

/** Normalize missing tags (empty string) to undefined. */
function maybe(value: string): string | undefined {
  const stripped = stripEncodedChars(value);
  return stripped === "" ? undefined : stripped;
}

/** Parse the `## Key: value` metadata of a TOC file from raw text, as `clientType` reads it. */
export function parseTocText(tocPath: string, tocTextRaw: string, clientType: WowClientType): Toc {
  const toc: TocSource = { text: tocTextRaw.trim(), clientType };
  const dependencies = getDependencies(TOC_DEPENDENCIES, toc) || getDependencies(TOC_REQUIRED_DEPS, toc);

  return {
    fileName: basename(tocPath),
    filePath: tocPath,
    author: maybe(getValue(TOC_AUTHOR, toc)),
    curseProjectId: maybe(getValue(TOC_X_CURSE_PROJECT_ID, toc)),
    interface: getValueArray(TOC_INTERFACE, toc),
    title: maybe(getValue(TOC_TITLE, toc)),
    website: maybe(getWebsite(toc)),
    version: maybe(getValue(TOC_VERSION, toc)),
    partOf: maybe(getValue(TOC_X_PART_OF, toc)),
    wowInterfaceId: maybe(getValue(TOC_X_WOWI_ID, toc)),
    wagoAddonId: maybe(getValue(TOC_X_WAGO_ID, toc)),
    dependencies: maybe(dependencies),
    dependencyList: getDependencyList(toc, TOC_DEPENDENCIES, TOC_REQUIRED_DEPS),
    optionalDependencyList: getDependencyList(toc, TOC_OPTIONAL_DEPS),
    tukUiProjectId: maybe(getValue(TOC_X_TUKUI_PROJECTID, toc)),
    tukUiProjectFolders: maybe(getValue(TOC_X_TUKUI_PROJECTFOLDERS, toc)),
    loadOnDemand: maybe(getApplying(TOC_X_LOADONDEMAND, toc).at(-1) ?? ""),
    addonProvider: maybe(getValue(TOC_X_ADDON_PROVIDER, toc)),
    notes: maybe(getValue(TOC_NOTES, toc)),
  };
}

/** Read and parse a .toc file from disk, as `clientType` reads it. */
export async function parseTocFile(tocPath: string, clientType: WowClientType): Promise<Toc> {
  const text = await bunFile(tocPath).text();
  return parseTocText(tocPath, text, clientType);
}
