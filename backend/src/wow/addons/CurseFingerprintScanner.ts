/**
 * Extracted and adapted from WowUp (GPL-3.0).
 * Upstream: wowup-electron/app/curse-folder-scanner.ts
 *          wowup-electron/native/curse.cc (computeHash, murmur2)
 * Commit: 89a0981a
 * Modified: yes — lodash/rxjs/electron-log removed (native equivalents,
 *   bounded concurrency); the native murmur2 addon is plain TypeScript,
 *   run over a file in chunks rather than whole (two passes: the hash's
 *   seed needs the length without whitespace first); paths are POSIX.
 * See docs/wowup-provenance.md.
 *
 * CurseForge's fingerprint of one addon folder: the files WoW loads (the
 * folder's TOCs, what they include, recursively, and Bindings.xml) each
 * hashed with murmur2 over their bytes minus whitespace, then the sorted
 * hashes joined as decimal text and hashed again. CurseForge answers
 * `POST /v1/fingerprints/1` with the release whose module has it.
 */

import { basename, dirname, extname, join } from "node:path";
import { bunFile, open } from "../fs/disk";
import type { AddonFolder, AddonScanResult } from "../models";
import { mapLimit, readDirRecursive } from "./FingerprintScanner";

const INVALID_PATH_CHARS = [
  "|", "\0", "\u0001", "\u0002", "\u0003", "\u0004", "\u0005", "\u0006", "\b", "\t", "\n", "\v", "\f", "\r",
  "\u000e", "\u000f", "\u0010", "\u0011", "\u0012", "\u0013", "\u0014", "\u0015", "\u0016", "\u0017", "\u0018",
  "\u0019", "\u001a", "\u001b", "\u001c", "\u001d", "\u001e", "\u001f",
];

// Upstream's regexes, as getters there: each use starts from a fresh one.
const tocFileComments = () => /\s*#.*$/gim;
const tocFileIncludes = () => /^\s*((?:(?<!\.\.).)+\.(?:xml|lua))\s*$/gim;
const tocFile = /^([^/]+)[\\/]\1([-|_](mainline|bcc|tbc|classic|vanilla|wrath|wotlkc|cata|mists|forever|camelot))?\.toc$/i;
const bindingsXml = /^[^/\\]+[/\\]Bindings\.xml$/im;
const bindingsXmlIncludes = () => /<(?:Include|Script)\s+file=["']((?:(?<!\.\.).)+)["']\s*\/>/gis;
const bindingsXmlComments = () => /<!--.*?-->/gims;

/** As FingerprintScanner: a hash read holds at most this much of a file. */
const HASH_CHUNK_BYTES = 256 * 1024;
const MULTIPLIER = 1540483477;

/**
 * curse.cc's computeHash, fed the bytes in pieces after their length
 * without whitespace (9, 10, 13, 32). The state stays in int32 locals for
 * the byte loop: property access per byte ran it at 25 MB/s.
 */
class Murmur2 {
  private hash: number;
  private word = 0;
  private shift = 0;

  constructor(normalizedLength: number) {
    this.hash = 1 ^ normalizedLength;
  }

  update(bytes: Uint8Array): void {
    let hash = this.hash;
    let word = this.word;
    let shift = this.shift;
    for (let i = 0, n = bytes.length; i < n; i++) {
      const byte = bytes[i]!;
      if (byte === 9 || byte === 10 || byte === 13 || byte === 32) {
        continue;
      }
      word |= byte << shift;
      shift += 8;
      if (shift === 32) {
        const k = Math.imul(word, MULTIPLIER);
        hash = Math.imul(hash, MULTIPLIER) ^ Math.imul(k ^ (k >>> 24), MULTIPLIER);
        word = 0;
        shift = 0;
      }
    }
    this.hash = hash;
    this.word = word;
    this.shift = shift;
  }

  digest(): number {
    let hash = this.hash;
    if (this.shift > 0) {
      hash = Math.imul(hash ^ this.word, MULTIPLIER);
    }
    const mixed = Math.imul(hash ^ (hash >>> 13), MULTIPLIER);
    return (mixed ^ (mixed >>> 15)) >>> 0;
  }
}

function countNonWhitespace(bytes: Uint8Array): number {
  let count = 0;
  for (let i = 0, n = bytes.length; i < n; i++) {
    const byte = bytes[i]!;
    if (byte !== 9 && byte !== 10 && byte !== 13 && byte !== 32) {
      count++;
    }
  }
  return count;
}

/** CurseForge's murmur2 of the bytes, given in any number of pieces. */
export function curseMurmur2(chunks: Uint8Array[]): number {
  const murmur = new Murmur2(chunks.reduce((sum, chunk) => sum + countNonWhitespace(chunk), 0));
  for (const chunk of chunks) {
    murmur.update(chunk);
  }
  return murmur.digest();
}

/** Each chunk of the file in turn, read into one reused buffer. */
async function forEachChunk(path: string, fn: (chunk: Uint8Array) => void): Promise<void> {
  const handle = await open(path, "r");
  try {
    const { size } = await handle.stat();
    const buffer = new Uint8Array(Math.max(1, Math.min(size, HASH_CHUNK_BYTES)));
    for (let position = 0; ; ) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (bytesRead === 0) {
        break;
      }
      position += bytesRead;
      fn(buffer.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
}

async function murmurFile(path: string): Promise<number> {
  let length = 0;
  await forEachChunk(path, (chunk) => (length += countNonWhitespace(chunk)));
  const murmur = new Murmur2(length);
  await forEachChunk(path, (chunk) => murmur.update(chunk));
  return murmur.digest();
}

/** CurseForge's fingerprint for one addon folder. */
export async function scanCurseFolder(folderPath: string): Promise<AddonScanResult> {
  const files = await readDirRecursive(folderPath);
  // Lowercased -> real path: addon authors' case mismatches on Linux.
  const fileMap = new Map(files.map((file) => [file.toLowerCase(), file]));
  const matchingFiles = await getMatchingFiles(folderPath, files, fileMap);

  const hashes = await mapLimit(matchingFiles, 3, async (file) => {
    try {
      return await murmurFile(file);
    } catch (err) {
      console.error(`[fingerprint] curseforge hash failed for ${basename(file)}: ${String(err)}`);
      return -1;
    }
  });
  const joined = hashes.filter((hash) => hash >= 0).sort((a, b) => a - b).join("");
  const fingerprint = curseMurmur2([new TextEncoder().encode(joined)]);

  return {
    source: "curseforge",
    fileCount: matchingFiles.length,
    fingerprint: String(fingerprint),
    fingerprintNum: fingerprint,
    folderName: basename(folderPath),
  };
}

/** Attach CurseForge fingerprints to the folders that have none yet. */
export async function computeCurseFingerprints(folders: AddonFolder[]): Promise<void> {
  for (const folder of folders) {
    if (folder.ignoreReason !== undefined || folder.scanResults?.curseforge) {
      continue;
    }
    try {
      folder.scanResults = { ...folder.scanResults, curseforge: await scanCurseFolder(folder.path) };
    } catch (err) {
      console.error(`[fingerprint] curseforge scan failed for ${folder.name}: ${String(err)}`);
    }
  }
}

async function getMatchingFiles(folderPath: string, filePaths: string[], fileMap: Map<string, string>): Promise<string[]> {
  const parentDir = (dirname(folderPath) + "/").toLowerCase();
  const matchingFileList: string[] = [];
  const fileInfoList: string[] = [];

  for (const filePath of filePaths) {
    const input = filePath.toLowerCase().replace(parentDir, "");
    if (tocFile.test(input)) {
      fileInfoList.push(filePath);
    } else if (bindingsXml.test(input)) {
      matchingFileList.push(filePath);
    }
  }

  for (const fileInfo of fileInfoList) {
    await processIncludeFile(fileMap, matchingFileList, fileInfo);
  }
  return matchingFileList;
}

async function processIncludeFile(fileMap: Map<string, string>, matchingFileList: string[], fileInfo: string): Promise<void> {
  // Only files the folder listing found count, so an include that is
  // missing (or names a folder) is skipped, as upstream's exists check does.
  const nativePath = fileMap.get(fileInfo.toLowerCase());
  if (nativePath === undefined || matchingFileList.includes(nativePath)) {
    return;
  }
  matchingFileList.push(nativePath);

  // A Lua include is hashed; only a TOC or an XML includes others.
  const ext = extname(nativePath);
  if (ext !== ".xml" && ext !== ".toc") {
    return;
  }
  const text = await bunFile(nativePath).text();
  const inclusions = ext === ".xml"
    ? ripMatch(text.replace(bindingsXmlComments(), ""), bindingsXmlIncludes)
    : ripMatch(text.replace(tocFileComments(), ""), tocFileIncludes);

  const dir = dirname(nativePath);
  for (const include of inclusions) {
    if (INVALID_PATH_CHARS.some((c) => include.includes(c))) {
      console.error(`[fingerprint] invalid include file in ${basename(nativePath)}`);
      break;
    }
    await processIncludeFile(fileMap, matchingFileList, join(dir, include.replace(/\\/g, "/")));
  }
}

/**
 * Upstream's ripMatch: the first match on each trimmed line ("recreate a
 * strange behavior for .net regex regarding how it treats lines that end
 * in \r\t vs lines with \r\n\t").
 */
function ripMatch(text: string, regex: () => RegExp): string[] {
  const matches: string[] = [];
  for (const line of text.split("\n")) {
    const match = regex().exec(line.trim());
    if (match && match.length > 1) {
      matches.push(match[1]!);
    }
  }
  return matches.map((m) => m.trim());
}
