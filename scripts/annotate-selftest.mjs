// Turns the helper's --selftest JSON lines into GitHub annotations and a job
// summary, so the Windows evidence is visible on the pull request.
// Usage: node scripts/annotate-selftest.mjs selftest.jsonl
import { readFileSync, appendFileSync } from 'node:fs';

const file = process.argv[2];
const lines = readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
const esc = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const short = (v, n = 400) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > n ? `${s.slice(0, n)}…` : s;
};

const results = [];
let summary = null;
let env = null;
for (const line of lines) {
  let o;
  try { o = JSON.parse(line); } catch { continue; }
  if (o.summary) summary = o;
  else if (o.info === 'environment') env = o;
  else if (o.test) results.push(o);
}

const mark = (r) => (r.ok === true ? 'PASS' : r.ok === false ? 'FAIL' : 'SKIP');
const body = results.map((r) => `${mark(r)}  ${r.test}`).join('\n');
const head = summary ? `passed ${summary.passed}, failed ${summary.failed}, skipped ${summary.skipped} in ${summary.seconds.toFixed(1)} s` : 'no summary line (the selftest did not finish)';
console.log(`::notice title=Windows helper selftest: ${esc(head)}::${esc(body)}`);
if (env) console.log(`::notice title=Windows selftest environment::${esc(short(env, 1500))}`);
let failures = 0;
for (const r of results.filter((x) => x.ok === false)) {
  if (failures++ < 9) console.log(`::error title=FAIL ${esc(r.test)}::${esc(short(r.detail, 1200))}`);
}
// Details of passing checks, grouped to stay under the per-step annotation limit.
const details = results.filter((r) => r.ok === true).map((r) => `${r.test}: ${short(r.detail, 300)}`);
for (let i = 0; i < details.length && i < 5 * 6; i += 6) {
  console.log(`::notice title=Selftest details ${i / 6 + 1}::${esc(details.slice(i, i + 6).join('\n'))}`);
}

if (process.env.GITHUB_STEP_SUMMARY) {
  const rows = results.map((r) => `| ${mark(r)} | ${r.test} | \`${short(r.detail, 200).replace(/\|/g, '\\|')}\` |`).join('\n');
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Windows helper selftest\n\n${head}\n\n| Result | Check | Detail |\n|---|---|---|\n${rows}\n`);
}
process.exit(summary && summary.failed === 0 ? 0 : 1);
