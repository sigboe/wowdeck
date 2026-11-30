/** The archive is not a zip this reader can unpack; the message says why (for the log). */
export class ZipFormatError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "ZipFormatError";
  }
}

