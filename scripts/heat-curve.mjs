// Heat-model chart: speed change at equal effort vs. air temperature (0–100 °F), one line per relative
// humidity. Writes docs/heat-curve.svg (render to PNG with video/svg2png.mjs).
// The heat model's effect is a fixed log-speed shift for a given temperature and humidity, so it is
// the same percentage at every pace.
import fs from 'fs';
import { heatHumidityLookup, tempFtoC } from '../formulas/heat.js';

const W = 960, H = 600, L = 78, R = 930, T = 96, B = 528;
const X0 = 0, X1 = 100, Y0 = -15, Y1 = 2;
const x = f => L + (R - L) * (f - X0) / (X1 - X0);
const y = v => T + (B - T) * (Y1 - v) / (Y1 - Y0);
const pct = (f, rh) => (Math.exp(heatHumidityLookup(tempFtoC(f), rh)) - 1) * 100;
const fmt = v => `${v > 0.05 ? '+' : v < -0.05 ? '−' : ''}${Math.abs(v).toFixed(1)}%`;
const halo = 'stroke="#fcfcfb" stroke-width="5" stroke-linejoin="round" paint-order="stroke"';
const series = [
  { rh: 20, color: '#f4b57c' },
  { rh: 40, color: '#ec9150' },
  { rh: 60, color: '#dc6c2c' },
  { rh: 80, color: '#b44a1b' },
  { rh: 100, color: '#7f2f10' }
];

const out = [];
out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="system-ui, -apple-system, Segoe UI, sans-serif">`);
out.push(`<rect width="${W}" height="${H}" fill="#fcfcfb"/>`);
out.push(`<text x="${L}" y="36" font-size="22" font-weight="600" fill="#0b0b0b">Speed change at equal effort vs. temperature, by humidity</text>`);
out.push(`<text x="${L}" y="62" font-size="14" fill="#52514e">Heat &amp; humidity model (Mantzios et al. 2022, via Running Writings) · same % at every pace · − = slower than ideal conditions</text>`);

// Below 0 °C the model has no data; the app extends its edge linearly
out.push(`<rect x="${x(0).toFixed(1)}" y="${T}" width="${(x(32) - x(0)).toFixed(1)}" height="${B - T}" fill="#0d366b" opacity="0.05"/>`);

for (let v = Y0 + 1; v <= Y1; v += 2) {
  out.push(`<line x1="${L}" x2="${R}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="${v === 0 ? '#c3c2b7' : '#e1e0d9'}" stroke-width="1"/>`);
}
// 0% sits between the odd ticks; draw it as the baseline
out.push(`<line x1="${L}" x2="${R}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}" stroke="#c3c2b7" stroke-width="1"/>`);
for (let v = -14; v <= 2; v += 2) {
  out.push(`<text x="${L - 10}" y="${(y(v) + 4).toFixed(1)}" font-size="12" fill="#898781" text-anchor="end">${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)}%</text>`);
  if (v !== 0) out.push(`<line x1="${L}" x2="${R}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="#e1e0d9" stroke-width="1"/>`);
}
for (let f = 0; f <= 100; f += 10) {
  out.push(`<text x="${x(f).toFixed(1)}" y="550" font-size="12" fill="#898781" text-anchor="middle">${f}°F</text>`);
  out.push(`<text x="${x(f).toFixed(1)}" y="565" font-size="11" fill="#b0aea7" text-anchor="middle">${Math.round(tempFtoC(f))}°C</text>`);
}
out.push(`<text x="${(L + R) / 2}" y="590" font-size="13" fill="#52514e" text-anchor="middle">Air temperature (cold ← → hot)</text>`);

for (const s of series) {
  const pts = [];
  for (let f = 0; f <= 100.001; f += 0.5) pts.push(`${pts.length ? 'L' : 'M'}${x(f).toFixed(1)},${y(pct(f, s.rh)).toFixed(1)}`);
  out.push(`<path d="${pts.join(' ')}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`);
}

// Ideal band: where the model gives no adjustment (within 0.05%) at 20–80% humidity
const zero = [];
for (let f = 0; f <= 100; f += 0.5) if (series.slice(0, 4).every(s => Math.abs(pct(f, s.rh)) < 0.05)) zero.push(f);
const z0 = zero[0], z1 = zero[zero.length - 1];
out.push(`<line x1="${x(z0).toFixed(1)}" x2="${x(z1).toFixed(1)}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}" stroke="#0b0b0b" stroke-width="4" stroke-linecap="round"/>`);
out.push(`<text x="${x((z0 + z1) / 2).toFixed(1)}" y="${(y(0) - 14).toFixed(1)}" font-size="12.5" fill="#0b0b0b" text-anchor="middle" ${halo}>No adjustment ≈ ${Math.round(z0)}–${Math.round(z1)}°F (the model’s ideal)</text>`);
const best = [0, (z0 + z1) / 2];

// End-point labels at 100 °F
for (const s of series) {
  const v = pct(100, s.rh);
  out.push(`<circle cx="${x(100).toFixed(1)}" cy="${y(v).toFixed(1)}" r="4" fill="${s.color}" stroke="#fcfcfb" stroke-width="2"/>`);
  out.push(`<text x="${(x(100) - 10).toFixed(1)}" y="${(y(v) + 4).toFixed(1)}" font-size="12" fill="#52514e" text-anchor="end" ${halo}>${fmt(v)}</text>`);
}

// Cold side note
out.push(`<text x="${x(16).toFixed(1)}" y="${(y(-7) - 8).toFixed(1)}" font-size="12" fill="#52514e" text-anchor="middle" ${halo}>Below 32°F: no model data,</text>`);
out.push(`<text x="${x(16).toFixed(1)}" y="${(y(-7) + 8).toFixed(1)}" font-size="12" fill="#52514e" text-anchor="middle" ${halo}>the 32°F edge is extended</text>`);
out.push(`<text x="${x(16).toFixed(1)}" y="${(y(-7) + 24).toFixed(1)}" font-size="12" fill="#52514e" text-anchor="middle" ${halo}>(${fmt(pct(0, 60))} at 0°F)</text>`);

// Pace translation hint
out.push(`<text x="${x(50).toFixed(1)}" y="${y(-12.5).toFixed(1)}" font-size="12" fill="#898781" text-anchor="middle">At 8:00/mi: −2% ≈ +10 s/mi · −5% ≈ +25 s/mi · −10% ≈ +53 s/mi</text>`);

// Legend
const lx = 430, ly = 330;
out.push(`<text x="${lx}" y="${ly}" font-size="12" fill="#898781">Relative humidity</text>`);
series.forEach((s, i) => {
  const yy = ly + 18 + i * 19;
  out.push(`<line x1="${lx}" x2="${lx + 26}" y1="${yy}" y2="${yy}" stroke="${s.color}" stroke-width="2.5"/><text x="${lx + 34}" y="${yy + 4}" font-size="13" fill="#52514e">${s.rh}%</text>`);
});
out.push('</svg>');
fs.writeFileSync('docs/heat-curve.svg', out.join('\n') + '\n');
console.log(`docs/heat-curve.svg · ideal ${z0}–${z1}°F · 100°F: ${series.map(s => `${s.rh}% ${fmt(pct(100, s.rh))}`).join(', ')}`);
