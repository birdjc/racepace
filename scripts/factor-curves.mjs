// Hill and wind charts as the app applies them: speed change at equal effort, by flat pace.
// Uses the app's own per-stretch adjustment (caps, 10 m → chest-height wind scaling, 68 kg runner),
// before the ±200 m pace smoothing. Writes docs/hills-current.svg and docs/wind-current.svg
// (render to PNG with video/svg2png.mjs). The heat chart is scripts/heat-curve.mjs.
import fs from 'fs';
import { adjustSpeed, DOWNHILL_CAP_GRADE, MAX_ABS_GRADE } from '../src/lib/adjust.js';
import { M_PER_MI } from '../src/lib/pace.js';

const W = 960, H = 600, L = 78, R = 930, T = 96, B = 528;
const MPH = 0.44704;
const paces = [
  { sec: 600, color: '#86b6ef' },
  { sec: 480, color: '#5598e7' },
  { sec: 420, color: '#2a78d6' },
  { sec: 360, color: '#1c5cab' },
  { sec: 300, color: '#104281' },
  { sec: 240, color: '#0d366b' }
];
const paceLabel = s => `${s / 60}:00/mi`;
const signed = (v, d = 0) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}`;
const halo = 'stroke="#fcfcfb" stroke-width="5" stroke-linejoin="round" paint-order="stroke"';

const calm = { windMs: 0, tempC: 10, rh: 50 };
const off = { grade: false, wind: false, heat: false };
const change = (sec, stretch, on) => {
  const v = M_PER_MI / sec;
  return (adjustSpeed(stretch, v, { ...off, ...on }) / v - 1) * 100;
};
const hill = (sec, pct) => change(sec, { grade: pct / 100, windAngle: 0, wx: calm }, { grade: true });
// mph > 0 is a headwind, < 0 a tailwind
const wind = (sec, mph) => change(sec, { grade: 0, windAngle: mph < 0 ? 180 : 0, wx: { ...calm, windMs: Math.abs(mph) * MPH } }, { wind: true });

function chart({ file, title, subtitle, xTitle, x0, x1, xStep, xFmt, y0, y1, yStep, f, step, legend, extras }) {
  const x = v => L + (R - L) * (v - x0) / (x1 - x0);
  const y = v => T + (B - T) * (y1 - v) / (y1 - y0);
  const note = (px, py, text, { anchor = 'middle', fill = '#52514e' } = {}) =>
    `<text x="${px.toFixed(1)}" y="${py.toFixed(1)}" font-size="12.5" fill="${fill}" text-anchor="${anchor}" ${halo}>${text}</text>`;
  const { under = [], over = [] } = extras({ x, y, note });
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="system-ui, -apple-system, Segoe UI, sans-serif">`,
    `<rect width="${W}" height="${H}" fill="#fcfcfb"/>`,
    `<text x="${L}" y="36" font-size="22" font-weight="600" fill="#0b0b0b">${title}</text>`,
    `<text x="${L}" y="62" font-size="14" fill="#52514e">${subtitle}</text>`,
    ...under
  ];
  for (let v = y0; v <= y1; v += yStep) {
    out.push(`<line x1="${L}" x2="${R}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="${v === 0 ? '#c3c2b7' : '#e1e0d9'}" stroke-width="1"/>`);
    out.push(`<text x="${L - 10}" y="${(y(v) + 4).toFixed(1)}" font-size="12" fill="#898781" text-anchor="end">${signed(v)}%</text>`);
  }
  for (let v = x0; v <= x1; v += xStep) out.push(`<text x="${x(v).toFixed(1)}" y="550" font-size="12" fill="#898781" text-anchor="middle">${xFmt(v)}</text>`);
  out.push(`<text x="${(L + R) / 2}" y="576" font-size="13" fill="#52514e" text-anchor="middle">${xTitle}</text>`);
  for (const p of paces) {
    const pts = [];
    for (let i = 0; i <= Math.round((x1 - x0) / step); i++) {
      const v = x0 + i * step;
      pts.push(`${i ? 'L' : 'M'}${x(v).toFixed(1)},${y(f(p.sec, v)).toFixed(1)}`);
    }
    out.push(`<path d="${pts.join(' ')}" fill="none" stroke="${p.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`);
  }
  out.push(...over);
  const [lx, ly] = legend;
  out.push(`<text x="${lx}" y="${ly}" font-size="12" fill="#898781">Flat pace</text>`);
  paces.forEach((p, i) => {
    const yy = ly + 18 + i * 19;
    out.push(`<line x1="${lx}" x2="${lx + 26}" y1="${yy}" y2="${yy}" stroke="${p.color}" stroke-width="2.5"/><text x="${lx + 34}" y="${yy + 4}" font-size="13" fill="#52514e">${paceLabel(p.sec)}</text>`);
  });
  out.push('</svg>');
  fs.writeFileSync(file, out.join('\n') + '\n');
  console.log(file);
}

const capD = DOWNHILL_CAP_GRADE * 100, capU = MAX_ABS_GRADE * 100;
chart({
  file: 'docs/hills-current.svg',
  title: 'Hills: speed change at equal effort vs. grade',
  subtitle: 'As the app applies it now (Minetti 2002 + Black et al. 2018, with caps) · + = faster than flat at the same effort',
  xTitle: 'Grade (downhill ← → uphill)',
  x0: -30, x1: 50, xStep: 10, xFmt: v => `${signed(v)}%`,
  y0: -100, y1: 80, yStep: 20, f: hill, step: 0.25, legend: [790, 110],
  extras: ({ x, y, note }) => ({
    under: [
      `<rect x="${L}" y="${T}" width="${(x(capD) - L).toFixed(1)}" height="${B - T}" fill="#0d366b" opacity="0.05"/>`,
      `<rect x="${x(capU).toFixed(1)}" y="${T}" width="${(R - x(capU)).toFixed(1)}" height="${B - T}" fill="#0d366b" opacity="0.05"/>`
    ],
    over: [
      note((L + x(capD)) / 2, y(-30), `Steeper than ${signed(capD)}%:`),
      note((L + x(capD)) / 2, y(-30) + 17, 'capped, no extra benefit'),
      note(x(capU) - 10, y(-50), `Capped above ${signed(capU)}%`, { anchor: 'end' }),
      note(x(capD) + 12, y(hill(600, capD)) - 4, `${signed(hill(600, capD))}% at 10:00/mi, ${signed(hill(240, capD))}% at 4:00/mi`, { anchor: 'start', fill: '#0b0b0b' })
    ]
  })
});

chart({
  file: 'docs/wind-current.svg',
  title: 'Wind: speed change at equal effort vs. wind speed',
  subtitle: 'As the app applies it now (drag model, 68 kg runner, forecast wind at 10 m scaled to chest height) · + = faster than calm',
  xTitle: 'Forecast wind speed, mph (tailwind ← → headwind)',
  x0: -30, x1: 30, xStep: 10, xFmt: v => `${Math.abs(v)}`,
  y0: -30, y1: 10, yStep: 5, f: wind, step: 0.25, legend: [110, 330],
  extras: ({ x, y, note }) => ({
    over: [
      note(R, y(3), `20 mph headwind: ${signed(wind(600, 20))}% at 10:00/mi, ${signed(wind(240, 20))}% at 4:00/mi`, { anchor: 'end', fill: '#0b0b0b' }),
      note(x(-15), y(-4), `20 mph tailwind: ${signed(wind(360, -20))}% at 6:00/mi`, { fill: '#0b0b0b' })
    ]
  })
});
