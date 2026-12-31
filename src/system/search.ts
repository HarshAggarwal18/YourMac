/**
 * Ranking used by Spotlight and Launchpad. Higher is better; 0 means no match.
 * Prefix > word start > substring > abbreviation ("ntpd" → "Notepad").
 */
export function score(query: string, text: string, keywords: string[] = []): number {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const t = text.toLowerCase();
  if (t === q) return 1000;
  if (t.startsWith(q)) return 900 - Math.min(100, t.length - q.length);
  const words = t.split(/[\s\-_.]+/);
  if (words.some((w) => w.startsWith(q))) return 700;
  if (t.includes(q)) return 500;
  for (const k of keywords) {
    const kk = k.toLowerCase();
    if (kk.startsWith(q)) return 450;
    if (kk.includes(q)) return 350;
  }
  // Abbreviation: all query letters appear in order, bonus for word initials.
  let ti = 0;
  let bonus = 0;
  for (const ch of q) {
    const idx = t.indexOf(ch, ti);
    if (idx < 0) return 0;
    if (idx === 0 || /[\s\-_.]/.test(t[idx - 1])) bonus += 10;
    bonus -= Math.min(5, idx - ti);
    ti = idx + 1;
  }
  return Math.max(1, 200 + bonus);
}
