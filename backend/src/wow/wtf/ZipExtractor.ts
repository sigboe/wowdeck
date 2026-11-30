/**
 * Streaming, verifying backup extractor (project-owned).
 *
 * Extracts a WTF backup into a STAGING directory only. Every entry is
 * checked against the backup's own metadata while it streams:
 *  - zip-slip: unsafe names are rejected before anything is written;
 *    regular files only (a symlink entry would just become a plain file);
 *    files are opened with `wx`, so nothing existing is followed/overwritten
 *  - zip bomb: a file may not inflate past the size its metadata declares
 *  - integrity: size and sha256 are compared as the bytes are written
 *    (single pass, no re-read) — unlike desktop WowUp, whose restore only
 *    logs hash mismatches and carries on
 *  - completeness: every entry the metadata lists must have been seen
 */

import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, writeSync } from "node:fs";
import { open } from "node:fs/promises";
import { dirname } from "node:path";
import { readZipEntries } from "../archives/ZipFile";
import { consumeZipEntry, ZipEntrySizeError } from "../archives/ZipEntryStream";
import type { BackupMetaEntry } from "./BackupMeta";
import { WtfBackupError } from "./errors";
import { isSafeArchiveEntryPath, joinWithin } from "../fs/safe-fs";
import { BACKUP_META_NAME } from "./WtfPaths";
import { throwIfAborted } from "./ZipWriter";

export interface ExtractOptions {
  zipPath: string;
  stageDir: string;
  /** Metadata entries keyed by path ("/Account/…"); the root ("") is not expected as a zip entry. */
  expected: Map<string, BackupMetaEntry>;
  totalBytes: number;
  signal?: AbortSignal;
  onProgress?: (doneBytes: number, totalBytes: number) => void;
}

function mismatch(what: string): never {
  throw new WtfBackupError(
    "verify_failed",
    `The backup didn't match its own contents list (${what}). Nothing was changed.`,
  );
}

export async function extractBackupZip(options: ExtractOptions): Promise<void> {
  const { zipPath, stageDir, expected, totalBytes, signal, onProgress } = options;
  mkdirSync(stageDir, { recursive: true });
  const seen = new Set<string>();
  let done = 0;
  const fh = await open(zipPath, "r");
  try {
    for (const entry of await readZipEntries(fh)) {
      throwIfAborted(signal);
      const name = entry.name.replace(/\\/g, "/");
      if (name === BACKUP_META_NAME) continue;
      const isDir = name.endsWith("/");
      const bare = isDir ? name.slice(0, -1) : name;
      if (!isSafeArchiveEntryPath(bare)) {
        throw new WtfBackupError(
          "backup_invalid",
          "The backup contains an unsafe path and was rejected.",
        );
      }
      const rel = `/${bare}`;
      const exp = expected.get(rel);
      if (!exp || exp.isDirectory !== isDir) mismatch("unlisted entry");
      if (seen.has(rel)) mismatch("duplicate entry");
      seen.add(rel);
      const abs = joinWithin(stageDir, ...bare.split("/"));
      if (isDir) {
        mkdirSync(abs, { recursive: true });
        await consumeZipEntry(fh, entry, () => {}, signal);
        continue;
      }
      if (entry.uncompressedSize !== exp.size) mismatch("file size differs");
      mkdirSync(dirname(abs), { recursive: true });
      const fd = openSync(abs, "wx");
      const hash = createHash("sha256");
      try {
        await consumeZipEntry(
          fh,
          entry,
          (chunk) => {
            hash.update(chunk);
            for (let at = 0; at < chunk.length;) at += writeSync(fd, chunk, at, chunk.length - at);
            done += chunk.length;
            throwIfAborted(signal);
            onProgress?.(done, totalBytes);
          },
          signal,
        );
        if (exp.hash && hash.digest("hex") !== exp.hash) mismatch("checksum differs");
      } finally {
        closeSync(fd);
      }
    }
  } catch (err) {
    throwIfAborted(signal);
    if (err instanceof WtfBackupError) throw err;
    if (err instanceof ZipEntrySizeError) mismatch("file size differs");
    throw new WtfBackupError(
      "backup_invalid",
      "The backup is damaged or uses an unsupported format.",
    );
  } finally {
    await fh.close();
  }
  for (const path of expected.keys()) {
    if (path !== "" && !seen.has(path)) mismatch("missing entry");
  }
}
