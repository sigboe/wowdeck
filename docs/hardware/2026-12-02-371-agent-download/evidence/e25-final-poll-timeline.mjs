// Print the phase transitions of a poll JSONL (poll-dump.mjs's rows:
// [iso time, brief state]) with the time, phase, percent, bytes, code and
// pausedBy at each change, plus the first and the last read.
// usage: poll-timeline.mjs <poll.jsonl> [<poll.jsonl> …] [--all]
import fs from "node:fs";
const files = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const all = process.argv.includes("--all");
const brief = (st) => {
  if (!st) return String(st);
  if (st._broke) return "<break>";
  if (st.action) return `ACTION ${st.action} -> ${brief(st.answer)}`;
  if (!st.phase) return JSON.stringify(st).slice(0, 160);
  return `${st.phase}${st.pausedBy ? `/${st.pausedBy}` : ""} ${st.percent}%${st.done != null ? ` ${st.done}/${st.total}` : ""}${st.rate ? ` ${st.rate} B/s` : ""}${st.code ? ` code=${st.code}` : ""}${st.installationId ? ` id=${st.installationId}` : ""}`;
};
for (const f of files) {
  const rows = fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  console.log(`--- ${f.split("/").at(-1)}: ${rows.length} reads ${rows[0]?.[0].slice(11, 23)}–${rows.at(-1)[0].slice(11, 23)} UTC`);
  let prev = null;
  for (const [at, st] of rows) {
    const key = st && st.phase ? `${st.phase}|${st.pausedBy}|${st.code}` : JSON.stringify(st);
    if (all || key !== prev) console.log(`  ${at.slice(11, 23)}  ${brief(st)}`);
    prev = key;
  }
}
