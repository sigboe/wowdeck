// Append one in-page poll's states to a JSONL file and print a summary.
// stdin: a JSON array of [iso time, state]; argv[2]: the output file.
// The summary names the phases in order of first appearance and the last state.
import fs from "node:fs";
const out = process.argv[2];
let s = "";
process.stdin.on("data", (d) => (s += d)).on("end", () => {
  const rows = JSON.parse(s);
  if (rows.length) fs.appendFileSync(out, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  const phases = [];
  const last = rows.at(-1);
  for (const [, st] of rows) {
    const key = st && st.phase ? (st.pausedBy ? `${st.phase}(${st.pausedBy})` : st.phase) : (st && st.__error ? "error" : st && st.action ? `action:${st.action}` : "?");
    if (phases.at(-1) !== key) phases.push(key);
  }
  const brief = (st) => (st && st.phase ? `${st.phase}${st.pausedBy ? `/${st.pausedBy}` : ""} ${st.percent}%${st.code ? ` code=${st.code}` : ""}` : JSON.stringify(st).slice(0, 200));
  console.log(`${rows.length} reads ${rows[0][0].slice(11, 23)}–${rows.at(-1)[0].slice(11, 23)}; phases: ${phases.join(" > ")}; last: ${brief(last && last[1])}`);
});
