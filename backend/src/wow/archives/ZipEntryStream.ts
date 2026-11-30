/** Bounded entry decoding for addon archives, backups and package verification (project-owned). */
import { readSync } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createInflateRaw, crc32 } from "node:zlib";
import { strFromU8 } from "fflate";
import type { ZipEntry } from "./ZipFile";
import { ZipFormatError } from "./ZipFormatError";

/** A decoded entry differs from the size its listing declares. */
export class ZipEntrySizeError extends ZipFormatError {}

/** Decode one listed entry with backpressure; never retain its whole inflated content. */
export async function consumeZipEntry(
  fh: FileHandle,
  entry: ZipEntry,
  consume: (chunk: Uint8Array) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (entry.encrypted || (entry.method !== 0 && entry.method !== 8)) {
    throw new ZipFormatError("unsupported entry encoding");
  }
  const header = Buffer.alloc(30);
  if (
    readSync(fh.fd, header, 0, 30, entry.localHeaderOffset) !== 30 ||
    header.readUInt32LE(0) !== 0x04034b50
  ) {
    throw new ZipFormatError("missing local header");
  }
  const nameBytes = Buffer.alloc(header.readUInt16LE(26));
  const flags = header.readUInt16LE(6);
  if (
    readSync(fh.fd, nameBytes, 0, nameBytes.length, entry.localHeaderOffset + 30) !==
      nameBytes.length ||
    strFromU8(nameBytes, !(flags & 0x800)) !== entry.name ||
    header.readUInt16LE(8) !== entry.method ||
    (flags & 1) !== 0
  ) {
    throw new ZipFormatError("local header differs from listing");
  }
  const start = entry.localHeaderOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
  let size = 0;
  let checksum = 0;
  const sink = async (chunks: AsyncIterable<Buffer>): Promise<void> => {
    for await (const chunk of chunks) {
      size += chunk.length;
      if (size > entry.uncompressedSize) throw new ZipEntrySizeError("entry larger than declared");
      checksum = crc32(chunk, checksum);
      consume(chunk);
    }
  };
  try {
    if (entry.compressedSize > 0) {
      // Own the range, not the file descriptor: pipeline destroys its source on failure.
      const source = Readable.from(
        (async function* () {
          for (let at = 0; at < entry.compressedSize;) {
            const buffer = Buffer.alloc(Math.min(64 * 1024, entry.compressedSize - at));
            const { bytesRead } = await fh.read(buffer, 0, buffer.length, start + at);
            if (bytesRead === 0) throw new ZipFormatError("unexpected end of file");
            at += bytesRead;
            yield buffer.subarray(0, bytesRead);
          }
        })(),
        { objectMode: false, highWaterMark: 64 * 1024 },
      );
      if (entry.method === 8)
        await pipeline(source, createInflateRaw({ chunkSize: 64 * 1024 }), sink, { signal });
      else await pipeline(source, sink, { signal });
    } else if (entry.method === 8) {
      throw new ZipFormatError("compressed entry has no data");
    }
  } catch (err) {
    if (err instanceof ZipFormatError || signal?.aborted) throw err;
    throw new ZipFormatError(`entry cannot be decoded: ${String(err)}`);
  }
  if (size !== entry.uncompressedSize) throw new ZipEntrySizeError("entry smaller than declared");
  if (checksum !== entry.crc32) throw new ZipFormatError("entry checksum differs");
}
