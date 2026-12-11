// node cef.mjs [<target title substring>] <timeout ms> <file.js>
// One Runtime.evaluate in a Steam CEF target with a long, bounded timeout
// (the runner's eval and look() stop at 10 s, which a saturating client
// download outlasts). Prints the value as a line.
// exit 0: answered · 3: transport failure (no CEF, timeout, closed; the page
// may still be running the expression) · 4: the expression threw.
import fs from "node:fs";
import { connect } from "/home/sigurdb/project/wowdeck-370/tools/deck-ui/cdp.mjs";

const [want = "SharedJSContext", ms = "60000", file] = process.argv.slice(2);
if (!file) {
  console.error("usage: cef.mjs [<target>] <timeout ms> <file.js>");
  process.exit(2);
}
const expr = fs.readFileSync(file, "utf8");
try {
  const { send, close } = await connect(want);
  try {
    const res = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }, Number(ms));
    if (res.result?.exceptionDetails) {
      console.error(`page exception: ${res.result.exceptionDetails.exception?.description ?? "evaluation failed"}`);
      process.exit(4);
    }
    const v = res.result?.result?.value;
    console.log(typeof v === "string" ? v : JSON.stringify(v));
  } finally {
    close();
  }
} catch (e) {
  console.error(`transport: ${e.message.split("\n")[0]}`);
  process.exit(3);
}
