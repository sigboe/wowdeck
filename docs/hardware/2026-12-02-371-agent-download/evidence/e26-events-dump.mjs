// Append one page of the events listener's records to a JSONL file.
// stdin: the page {n, frames, shapes, sample, offset, page}; argv[2]: the output file.
// Prints "n frames got shapes sample" for the caller's loop.
import fs from "node:fs";
const out = process.argv[2];
let s = "";
process.stdin.on("data", (d) => (s += d)).on("end", () => {
  const o = JSON.parse(s);
  if (o.page.length) fs.appendFileSync(out, o.page.map((r) => JSON.stringify(r)).join("\n") + "\n");
  console.log(`${o.n} ${o.frames} ${o.page.length} shapes=${JSON.stringify(o.shapes ?? {})} sample=${o.sample ? JSON.stringify(o.sample) : "none"}`);
});
