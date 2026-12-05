import { readFileSync } from "node:fs";
import deckyPlugin from "@decky/rollup";

/**
 * `.webp` imports become data: URIs inside index.js. The deploy, the
 * release zip and DroidDeck ship dist/index.js only, so an image emitted
 * beside it (@decky/rollup's importAssets) would be missing on device.
 */
const inlineWebp = {
  name: "inline-webp",
  load(id) {
    if (!id.endsWith(".webp")) return null;
    const data = readFileSync(id).toString("base64");
    return `export default "data:image/webp;base64,${data}";`;
  },
};

export default deckyPlugin({
  plugins: [inlineWebp],
});
