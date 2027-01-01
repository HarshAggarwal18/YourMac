// Turns test JSON lines ({test, ok, detail}, {summary}, {info}, {screenshot, jpeg})
// into GitHub annotations and a job summary, so the Windows evidence is visible
// on the pull request. Used for the helper's --selftest and tests/windows/shell-e2e.cjs.
// Usage: node scripts/annotate-selftest.mjs results.jsonl [title] [--screenshots]
// With --screenshots it only publishes the screenshots (one notice each, as
// base64 JPEG, plus images in the job summary) and always succeeds.
import { readFileSync, appendFileSync } from 'node:fs';

const args = process.argv.slice(2);
const shotsOnly = args.includes('--screenshots');
const [file, title = 'Windows helper selftest'] = args.filter((a) => a !== '--screenshots');
const lines = readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
const esc = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
// Property values (title=) also need : and , escaped.
const prop = (s) => esc(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
const short = (v, n = 400) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > n ? `${s.slice(0, n)}…` : s;
};

const results = [];
const shots = [];
let summary = null;
let env = null;
for (const line of lines) {
  let o;
  try { o = JSON.parse(line); } catch { continue; }
  if (o.summary) summary = o;
  else if (o.info === 'environment') env = o;
  else if (o.screenshot) shots.push(o);
  else if (o.test) results.push(o);
}

if (shotsOnly) {
  // At most 10 notices per step.
  for (const s of shots.slice(0, 10)) console.log(`::notice title=Screenshot ${prop(s.screenshot)} (base64 JPEG)::${s.jpeg}`);
  if (shots.length > 10) console.log(`${shots.length - 10} more screenshots are only in the job summary and the artifact`);
  if (process.env.GITHUB_STEP_SUMMARY && shots.length) {
    const imgs = shots.map((s) => `### ${s.screenshot}\n\n<img alt="${s.screenshot}" src="data:image/jpeg;base64,${s.jpeg}" width="640">\n`).join('\n');
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## ${title}: screenshots\n\n${imgs}\n`);
  }
  process.exit(0);
}

const mark = (r) => (r.ok === true ? 'PASS' : r.ok === false ? 'FAIL' : 'SKIP');
const body = results.map((r) => `${mark(r)}  ${r.test}`).join('\n');
const head = summary ? `passed ${summary.passed}, failed ${summary.failed}, skipped ${summary.skipped} in ${summary.seconds.toFixed(1)} s` : 'no summary line (the selftest did not finish)';
console.log(`::notice title=${prop(`${title}: ${head}`)}::${esc(body)}`);
if (env) console.log(`::notice title=${prop(title)} environment::${esc(short(env, 1500))}`);
let failures = 0;
for (const r of results.filter((x) => x.ok === false)) {
  if (failures++ < 9) console.log(`::error title=FAIL ${prop(r.test)}::${esc(short(r.detail, 4000))}`);
}
// Details of passing checks, grouped to stay under the per-step annotation limit.
const details = results.filter((r) => r.ok === true).map((r) => `${r.test}: ${short(r.detail, 300)}`);
for (let i = 0; i < details.length && i < 5 * 6; i += 6) {
  console.log(`::notice title=${prop(title)} details ${i / 6 + 1}::${esc(details.slice(i, i + 6).join('\n'))}`);
}

if (process.env.GITHUB_STEP_SUMMARY) {
  const rows = results.map((r) => `| ${mark(r)} | ${r.test} | \`${short(r.detail, 200).replace(/\|/g, '\\|')}\` |`).join('\n');
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## ${title}\n\n${head}\n\n| Result | Check | Detail |\n|---|---|---|\n${rows}\n`);
}
process.exit(summary && summary.failed === 0 ? 0 : 1);
