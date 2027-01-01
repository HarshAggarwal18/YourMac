// Turns test JSON lines ({test, ok, detail}, {summary}, {info}, {screenshot, jpeg})
// into GitHub annotations and a job summary, so the Windows evidence is visible
// on the pull request. Used for the helper's --selftest and tests/windows/shell-e2e.cjs.
// Usage: node scripts/annotate-selftest.mjs results.jsonl [title] [--screenshots=FROM-TO]
// With --screenshots it only publishes screenshots FROM..TO (0-based), and
// always succeeds. An annotation holds at most 4096 characters and a step at
// most 10 notices and 10 errors, so each small JPEG goes out as base64 in numbered parts
// (three screenshots per step). GitHub strips images embedded in a job summary,
// so the summary only names them: the full PNGs are in the workflow's artifact.
import { readFileSync, appendFileSync } from 'node:fs';

const args = process.argv.slice(2);
const shotArg = args.find((a) => a.startsWith('--screenshots'));
const shotsOnly = !!shotArg;
const [shotFrom, shotTo] = (shotArg?.split('=')[1] || '0-2').split('-').map(Number);
const [file, title = 'Windows helper selftest'] = args.filter((a) => !a.startsWith('--screenshots'));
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
  const mine = shots.slice(shotFrom, shotTo + 1);
  let notices = 0;
  for (const s of mine) {
    if (!s.jpeg) continue;
    const parts = s.jpeg.match(/.{1,4000}/g) || [];
    if (notices + parts.length > 10) break;
    parts.forEach((part, i) => console.log(`::notice title=Screenshot ${prop(s.screenshot)} (base64 JPEG part ${i + 1} of ${parts.length})::${part}`));
    notices += parts.length;
  }
  console.log(`screenshots ${shotFrom}-${shotTo}: ${mine.map((s) => s.screenshot).join(', ') || 'none'}`);
  if (process.env.GITHUB_STEP_SUMMARY && mine.length) {
    const names = mine.map((s) => `- \`${s.screenshot}.png\``).join('\n');
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `## ${title}: screenshots ${shotFrom + 1}–${shotFrom + mine.length}\n\n${names}\n\nFull-size PNGs are in this run's artifact; small JPEGs are in the annotations.\n\n`,
    );
  }
  process.exit(0);
}

const mark = (r) => (r.ok === true ? 'PASS' : r.ok === false ? 'FAIL' : 'SKIP');
const body = results.map((r) => `${mark(r)}  ${r.test}`).join('\n');
const head = summary ? `passed ${summary.passed}, failed ${summary.failed}, skipped ${summary.skipped} in ${summary.seconds.toFixed(1)} s` : 'no summary line (the selftest did not finish)';
console.log(`::notice title=${prop(`${title}: ${head}`)}::${esc(body)}`);
if (env) console.log(`::notice title=${prop(title)} environment::${esc(short(env, 1500))}`);
// A long failure goes out in up to three parts; a step shows at most 10 errors.
let errors = 0;
for (const r of results.filter((x) => x.ok === false)) {
  const text = typeof r.detail === 'string' ? r.detail : JSON.stringify(r.detail);
  const parts = (text.match(/[\s\S]{1,3800}/g) || ['']).slice(0, 3);
  parts.forEach((part, i) => {
    const n = parts.length > 1 ? ` (part ${i + 1} of ${parts.length})` : '';
    if (errors++ < 9) console.log(`::error title=FAIL ${prop(r.test)}${prop(n)}::${esc(part)}`);
  });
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
