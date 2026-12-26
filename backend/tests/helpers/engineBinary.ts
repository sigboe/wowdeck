/**
 * The built engine the integration tests spawn: the one for the machine the
 * tests run on, so CI's arm64 job runs backend/out/wowdeck-aarch64.
 */
import { join } from "node:path";

export const ENGINE_BIN = join(import.meta.dir, "..", "..", "out", process.arch === "arm64" ? "wowdeck-aarch64" : "wowdeck-x86_64");
