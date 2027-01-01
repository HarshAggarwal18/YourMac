// Generates the original layered-wave wallpapers in public/wallpapers.
// Run: node tools/wallpapers.mjs
import { writeFileSync } from 'node:fs';

const W = 1600, H = 1000;

function wave(y0, amp, freq, phase, wobble = 0.35) {
  const pts = [];
  for (let x = 0; x <= W; x += 20) {
    const t = x / W;
    const y = y0 + amp * Math.sin(t * Math.PI * freq + phase) + amp * wobble * Math.sin(t * Math.PI * freq * 2.3 + phase * 1.7);
    pts.push([x, y]);
  }
  let d = `M0 ${H}L${pts[0][0]} ${pts[0][1].toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0p] = pts[i - 1];
    const [x1, y1] = pts[i];
    const cx = (x0 + x1) / 2;
    d += `Q${x0} ${y0p.toFixed(1)} ${cx} ${((y0p + y1) / 2).toFixed(1)}`;
  }
  d += `L${W} ${H}Z`;
  return d;
}

function scene({ name, sky, glow, layers, seed }) {
  let s = seed;
  const rand = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
  const defs = [`<linearGradient id="sky" x1="0" y1="0" x2="0.25" y2="1">${sky.map((c, i) => `<stop offset="${i / (sky.length - 1)}" stop-color="${c}"/>`).join('')}</linearGradient>`,
    `<radialGradient id="glow" cx="${glow.x}" cy="${glow.y}" r="${glow.r}"><stop offset="0" stop-color="${glow.c}" stop-opacity="${glow.o}"/><stop offset="1" stop-color="${glow.c}" stop-opacity="0"/></radialGradient>`];
  const paths = layers.map((l, i) => {
    defs.push(`<linearGradient id="l${i}" x1="0" y1="0" x2="${l.dx ?? 0.3}" y2="1"><stop offset="0" stop-color="${l.a}"/><stop offset="1" stop-color="${l.b}"/></linearGradient>`);
    return `<path d="${wave(l.y, l.amp, l.freq, rand() * Math.PI * 2, l.wobble)}" fill="url(#l${i})"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice">
<title>${name} · YourMac</title>
<defs>${defs.join('')}</defs>
<rect width="${W}" height="${H}" fill="url(#sky)"/>
<rect width="${W}" height="${H}" fill="url(#glow)"/>
${paths.join('\n')}
</svg>
`;
}

const scenes = {
  dunes: {
    name: 'Dunes', seed: 7,
    sky: ['#2c3e8f', '#7b5ec4', '#f08ba0', '#ffc78a'],
    glow: { x: 0.62, y: 0.55, r: 0.55, c: '#ffe2a8', o: 0.9 },
    layers: [
      { y: 560, amp: 40, freq: 1.6, a: '#e98a7a', b: '#c4568a', wobble: 0.4 },
      { y: 640, amp: 55, freq: 1.2, a: '#c4568a', b: '#7a3b9e' },
      { y: 730, amp: 60, freq: 1.4, a: '#8d44a8', b: '#4b2a8a' },
      { y: 830, amp: 50, freq: 1.1, a: '#4f2f9a', b: '#24195e' },
      { y: 930, amp: 35, freq: 1.8, a: '#2a1f6e', b: '#120c33' },
    ],
  },
  lagoon: {
    name: 'Lagoon', seed: 21,
    sky: ['#0b5fa8', '#2aa1d6', '#8fe0e6', '#e6fbf6'],
    glow: { x: 0.3, y: 0.35, r: 0.5, c: '#ffffff', o: 0.55 },
    layers: [
      { y: 520, amp: 30, freq: 1.5, a: '#7fd8d6', b: '#3bb3c9' },
      { y: 610, amp: 45, freq: 1.3, a: '#2fb0c4', b: '#1683b0' },
      { y: 710, amp: 55, freq: 1.0, a: '#167fb0', b: '#0d5a96' },
      { y: 820, amp: 45, freq: 1.6, a: '#0f5d98', b: '#0a3a72' },
      { y: 920, amp: 30, freq: 1.2, a: '#0a3a70', b: '#061f45' },
    ],
  },
  nightfall: {
    name: 'Nightfall', seed: 3,
    sky: ['#05060f', '#141a3d', '#2c2a6b', '#4b3a8a'],
    glow: { x: 0.7, y: 0.62, r: 0.45, c: '#8c7bff', o: 0.45 },
    layers: [
      { y: 580, amp: 40, freq: 1.4, a: '#3a3480', b: '#2a2466' },
      { y: 670, amp: 50, freq: 1.1, a: '#2a2466', b: '#1c1850' },
      { y: 760, amp: 55, freq: 1.5, a: '#1d1952', b: '#13103b' },
      { y: 860, amp: 45, freq: 1.2, a: '#130f3a', b: '#0b0924' },
      { y: 950, amp: 30, freq: 1.7, a: '#0a0820', b: '#04030d' },
    ],
  },
  meadow: {
    name: 'Meadow', seed: 11,
    sky: ['#4f8fe8', '#9cc9f5', '#e9f5e8', '#fff6d8'],
    glow: { x: 0.5, y: 0.5, r: 0.5, c: '#fffbe6', o: 0.8 },
    layers: [
      { y: 560, amp: 35, freq: 1.3, a: '#b8e08a', b: '#8cc96a' },
      { y: 650, amp: 50, freq: 1.0, a: '#7cc160', b: '#4f9e4a' },
      { y: 750, amp: 50, freq: 1.5, a: '#4f9e4a', b: '#2f7a3c' },
      { y: 850, amp: 40, freq: 1.2, a: '#2f7a3c', b: '#1d5a2e' },
      { y: 945, amp: 28, freq: 1.8, a: '#1d5a2e', b: '#0f3a1d' },
    ],
  },
};

for (const [id, cfg] of Object.entries(scenes)) {
  writeFileSync(new URL(`../public/wallpapers/${id}.svg`, import.meta.url), scene(cfg));
}
console.log('wrote', Object.keys(scenes).join(', '));
