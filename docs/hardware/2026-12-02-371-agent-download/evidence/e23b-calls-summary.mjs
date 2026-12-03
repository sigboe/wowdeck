// Summarize one Agent start's HTTP calls (e24-agent-progress.py, mode calls).
// usage: calls-summary.mjs <calls.jsonl>
// Prints the requests grouped by method, path and status, then the progress
// answers' first and last line for each operation the engine followed.
import fs from "node:fs";
const rows = fs.readFileSync(process.argv[2], "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const groups = new Map();
for (const c of rows) {
  const status = c.response ? c.response.status : c.status;
  const key = `${c.method} ${c.path} -> ${status}`;
  const g = groups.get(key) ?? { n: 0, first: c.at, last: c.at };
  g.n++;
  g.last = c.at;
  groups.set(key, g);
}
console.log(`  ${rows.length} HTTP requests in this start:`);
for (const [key, g] of groups) console.log(`    ${String(g.n).padStart(4)} × ${key}  (${g.first.slice(11, 19)}–${g.last.slice(11, 19)} UTC)`);
const brief = (b) => (b && typeof b === "object"
  ? `state ${b.state} progress ${b.progress} stage ${b.extended_status?.state} ${b.extended_status?.current}/${b.extended_status?.total} playable ${b.playable} complete ${b.download_complete}`
  : String(b));
for (const op of [...new Set(rows.filter((c) => c.method === "GET" && c.response?.body && typeof c.response.body === "object").map((c) => c.path))]) {
  const gets = rows.filter((c) => c.method === "GET" && c.path === op);
  const bodies = gets.filter((c) => c.response?.body && typeof c.response.body === "object");
  if (!bodies.length) continue;
  const first = bodies[0], last = bodies.at(-1);
  // The first answer whose progress differs from the first one: whether an old progress was repeated.
  const moved = bodies.find((c) => c.response.body.progress !== first.response.body.progress);
  console.log(`  ${op}: ${gets.length} answers; first ${first.at.slice(11, 23)} ${brief(first.response.body)}`);
  console.log(`    last ${last.at.slice(11, 23)} ${brief(last.response.body)}`);
  if (moved) console.log(`    first changed answer ${moved.at.slice(11, 23)} ${brief(moved.response.body)}`);
}
const posts = rows.filter((c) => c.method === "POST");
for (const p of posts) console.log(`  POST ${p.path} at ${p.at.slice(11, 23)} UTC -> ${p.response?.status} in ${p.response?.ms} ms; request ${JSON.stringify(p.request)}`);
