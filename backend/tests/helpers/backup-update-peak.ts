import { copyFileSync, statSync } from "node:fs";
import { extractBackupZip } from "../../src/wow/wtf/ZipExtractor";
import { UpdateStager } from "../../src/wow/plugin/UpdateStager";
import { highWaterKiB } from "./high-water";

const [kind, zipPath, destination] = process.argv.slice(2) as [string, string, string];
const before = highWaterKiB();
if (kind === "wtf") {
  const size = 256 * 1024 * 1024;
  await extractBackupZip({
    zipPath,
    stageDir: destination,
    totalBytes: size,
    expected: new Map([["/Config.wtf", { path: "/Config.wtf", isDirectory: false, size }]]),
  });
} else {
  const stager = new UpdateStager(
    {
      async downloadToFile(_url, path) {
        copyFileSync(zipPath, path);
        return 0;
      },
    },
    {
      forStaging: async () => ({ status: "current", offer: null, downloadUrl: null }),
      recordStagedVersion() {},
    },
    undefined,
    destination,
  );
  const result = await stager.stagePrBuild({
    number: 360,
    version: "1.0.0",
    zipUrl: "https://mock/package.zip",
    sha256: process.argv[5]!,
    zipSize: statSync(zipPath).size,
  });
  if (result.error) throw new Error(JSON.stringify(result.error));
}
console.log(JSON.stringify({ grownKiB: highWaterKiB() - before }));
