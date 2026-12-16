// Hill, wind, heat and flat-cost charts: what the app applies now, next to the measurements behind it.
// Curves come from the app's own functions (caps, 10 m → chest wind scaling, 68 kg), before the ±200 m
// pace smoothing. Points come from docs/data (see docs/data/README.md for sources).
// Writes docs/{hills-current,wind-current,heat-curve,flat-cost}.svg; render with video/svg2png.mjs.
import fs from 'fs';
import { adjustSpeed, DOWNHILL_CAP_GRADE, MAX_ABS_GRADE } from '../src/lib/adjust.js';
import { M_PER_MI } from '../src/lib/pace.js';
import { calcDeltaEC, lookupSpeed } from '../formulas/gap.js';
import { calcAirPct, calcTreadMetCost } from '../formulas/wind.js';
import { heatHumidityLookup, tempFtoC } from '../formulas/heat.js';

const W = 960, MPH = 0.44704;
const INK = '#0b0b0b', MUTED = '#52514e', FAINT = '#898781', BG = '#fcfcfb';
const DATA = '#c2410c'; // measured points on the blue charts
const halo = `stroke="${BG}" stroke-width="5" stroke-linejoin="round" paint-order="stroke"`;
const signed = (v, d = 0) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}`;
const readCsv = f => {
  const [head, ...rows] = fs.readFileSync(f, 'utf8').trim().split(/\r?\n/).map(r => r.split(','));
  return rows.map(r => Object.fromEntries(head.map((h, i) => [h, r[i] === '' || isNaN(r[i]) ? r[i] : +r[i]])));
};
const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const median = a => [...a].sort((p, q) => p - q)[Math.floor(a.length / 2)];
const paces = [[600, '#86b6ef'], [480, '#5598e7'], [420, '#2a78d6'], [360, '#1c5cab'], [300, '#104281'], [240, '#0d366b']];
const range = (a, b, s) => Array.from({ length: Math.round((b - a) / s) + 1 }, (_, i) => a + i * s);

const text = (x, y, s, { size = 12.5, fill = MUTED, anchor = 'start', weight = 400, h = true } = {}) =>
  `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}" ${h ? halo : ''}>${s}</text>`;

// One set of axes. Returns scales plus drawing helpers that push into `out`.
function panel(out, { L, R, T, B, x0, x1, xs, xFmt, y0, y1, ys, yFmt, title, xTitle }) {
  const x = v => L + (R - L) * (v - x0) / (x1 - x0), y = v => T + (B - T) * (y1 - v) / (y1 - y0);
  if (title) out.push(text(L, T - 14, title, { size: 14, weight: 600, fill: INK, h: false }));
  for (const v of ys) {
    out.push(`<line x1="${L}" x2="${R}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="${v === 0 ? '#c3c2b7' : '#e1e0d9'}"/>`);
    if (yFmt) out.push(text(L - 10, y(v) + 4, yFmt(v), { size: 12, fill: FAINT, anchor: 'end', h: false }));
  }
  for (const v of xs) out.push(text(x(v), B + 20, xFmt(v), { size: 12, fill: FAINT, anchor: 'middle', h: false }));
  if (xTitle) out.push(text((L + R) / 2, B + 42, xTitle, { size: 13, anchor: 'middle', h: false }));
  const line = (f, xsv, color, { width = 2, dash = '' } = {}) => {
    const d = xsv.map((v, i) => `${i ? 'L' : 'M'}${x(v).toFixed(1)},${y(f(v)).toFixed(1)}`).join(' ');
    out.push(`<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linejoin="round" stroke-linecap="round" ${dash && `stroke-dasharray="${dash}"`}/>`);
  };
  const dot = (vx, vy, { r = 4.5, fill = DATA, open = false, err = 0, opacity = 1 } = {}) => {
    if (err) out.push(`<line x1="${x(vx).toFixed(1)}" x2="${x(vx).toFixed(1)}" y1="${y(vy - err).toFixed(1)}" y2="${y(vy + err).toFixed(1)}" stroke="${fill}" stroke-width="1.5" opacity="0.6"/>`);
    out.push(`<circle cx="${x(vx).toFixed(1)}" cy="${y(vy).toFixed(1)}" r="${r}" fill="${open ? BG : fill}" stroke="${open ? fill : BG}" stroke-width="${open ? 1.8 : 1}" opacity="${opacity}"/>`);
  };
  const shade = (a, b) => out.push(`<rect x="${x(a).toFixed(1)}" y="${T}" width="${(x(b) - x(a)).toFixed(1)}" height="${B - T}" fill="#0d366b" opacity="0.05"/>`);
  const note = (vx, vy, s, o) => out.push(text(x(vx), y(vy), s, o));
  return { x, y, line, dot, shade, note };
}

function key(out, x, y, items, title) {
  if (title) out.push(text(x, y, title, { size: 12, fill: FAINT, h: false }));
  items.forEach(({ color, label, kind = 'line', dash }, i) => {
    const yy = y + 18 + i * 19;
    out.push(kind === 'line'
      ? `<line x1="${x}" x2="${x + 26}" y1="${yy}" y2="${yy}" stroke="${color}" stroke-width="2.5" ${dash ? `stroke-dasharray="${dash}"` : ''}/>`
      : `<circle cx="${x + 13}" cy="${yy}" r="4.5" fill="${kind === 'open' ? BG : color}" stroke="${color}" stroke-width="1.8"/>`);
    out.push(text(x + 34, yy + 4, label, { size: 13, h: false }));
  });
}
const paceKey = paces.map(([s, color]) => ({ color, label: `${s / 60}:00/mi` }));

function write(name, H, title, subtitle, out) {
  fs.writeFileSync(`docs/${name}.svg`, [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="system-ui, -apple-system, Segoe UI, sans-serif">`,
    `<rect width="${W}" height="${H}" fill="${BG}"/>`,
    text(78, 36, title, { size: 22, weight: 600, fill: INK, h: false }),
    text(78, 62, subtitle, { size: 14, h: false }),
    ...out, '</svg>'].join('\n') + '\n');
  console.log(`docs/${name}.svg`);
}

const calm = { windMs: 0, tempC: 10, rh: 50 };
const off = { grade: false, wind: false, heat: false };
const change = (sec, stretch, on) => {
  const v = M_PER_MI / sec;
  return (adjustSpeed(stretch, v, { ...off, ...on }) / v - 1) * 100;
};
const hill = (sec, pct) => change(sec, { grade: pct / 100, windAngle: 0, wx: calm }, { grade: true });
const wind = (sec, mph) => change(sec, { grade: 0, windAngle: mph < 0 ? 180 : 0, wx: { ...calm, windMs: Math.abs(mph) * MPH } }, { wind: true });
const capD = DOWNHILL_CAP_GRADE * 100, capU = MAX_ABS_GRADE * 100;

// ---------- Hills ----------
{
  const data = readCsv('docs/data/minetti_2002_running.csv');
  const level = data.find(d => d.grade === 0).cr_j_kg_m;
  const extra = pct => calcDeltaEC(pct / 100);
  const out = [];
  const xs = range(-50, 50, 10), pc = v => `${signed(v)}%`;
  const a = panel(out, { L: 78, R: 930, T: 118, B: 440, x0: -50, x1: 50, xs, xFmt: pc, y0: -4, y1: 18, ys: range(-4, 16, 4), yFmt: v => signed(v), title: 'Measured: extra energy cost vs. level running, J/kg per metre' });
  a.shade(-50, capD);
  a.line(extra, range(-45, 45, 0.5), '#1c5cab', { dash: '5 5' });
  a.line(p => extra(Math.max(p, capD)), range(-50, 45, 0.5), '#1c5cab', { width: 2.5 });
  for (const d of data) {
    a.dot(d.grade * 100, d.cr_j_kg_m - level, { err: d.sd });
    a.note(d.grade * 100 + (d.grade > 0 ? 1.2 : 0), d.cr_j_kg_m - level + (d.grade > 0 ? -0.9 : d.sd + 0.5), `n=${d.n}`, { size: 11, fill: FAINT, anchor: d.grade > 0 ? 'start' : 'middle' });
  }
  key(out, 100, 138, [
    { kind: 'dot', color: DATA, label: 'Minetti 2002: mean ± SD of n trials, 10 elite mountain runners, treadmill' },
    { color: '#1c5cab', label: 'What the app uses' },
    { color: '#1c5cab', dash: '5 5', label: 'Minetti’s equation where the app’s −8% cap overrides it' }]);
  const b = panel(out, { L: 78, R: 930, T: 510, B: 880, x0: -50, x1: 50, xs, xFmt: pc, y0: -100, y1: 80, ys: range(-100, 80, 20), yFmt: pc, title: 'Applied: speed change at equal effort (+ = faster than flat)', xTitle: 'Grade (downhill ← → uphill)' });
  b.shade(-50, capD); b.shade(capU, 50);
  for (const [s, c] of paces) b.line(p => hill(s, p), range(-50, 50, 0.25), c);
  for (const d of data) out.push(`<path d="M${b.x(d.grade * 100) - 5},880 l5,-9 l5,9 z" fill="${DATA}"/>`);
  b.note(-29, -25, 'Steeper than −8%: capped, no extra benefit', { anchor: 'middle' });
  b.note(-49, -84, '▲ grades that were measured: nothing between −10%, 0% and +10%', { fill: DATA });
  key(out, 780, 530, paceKey, 'Flat pace');
  write('hills-current', 950, 'Hills: the measurements and what the app does with them', 'Tested speeds were slow: at most about 8:34/mi on the level, 8:43/mi at −10% and 9:15/mi at +10% (group averages)', out);
  console.log('  fit − measured (J/kg/m):', data.map(d => `${d.grade * 100}%: ${signed(extra(d.grade * 100) - (d.cr_j_kg_m - level), 2)}`).join(', '));
}

// ---------- Wind ----------
{
  const data = readCsv('docs/data/pugh_1971_running.csv');
  const base = { 4.47: 50.17 * 0.06, 3.75: 47.27 * 0.06 }; // Pugh's zero-wind regression intercepts, L/min
  const colors = { 4.47: '#1c5cab', 3.75: DATA };
  const model = mph => calcAirPct(mph * MPH, 90, 65) * 100; // Pugh's runner weighed 65 kg
  const out = [];
  const a = panel(out, { L: 78, R: 930, T: 118, B: 440, x0: 0, x1: 45, xs: range(0, 45, 5), xFmt: v => `${v}`, y0: -10, y1: 90, ys: range(0, 80, 20), yFmt: v => `${signed(v)}%`, title: 'Measured: extra oxygen use vs. air speed over the runner', xTitle: 'Air speed over the runner, mph (running speed + headwind at chest height)' });
  const chest = (pace, mph) => pace / MPH + mph * 0.15 ** 0.3;
  a.shade(chest(4.47, 0), chest(4.47, 20));
  a.line(model, range(0, 45, 0.5), INK, { width: 2.5 });
  for (const d of data) a.dot(Math.sqrt(d.wind_sq_m2_s2) / MPH, (d.vo2_l_min / base[d.run_speed_m_s] - 1) * 100, { fill: colors[d.run_speed_m_s], open: d.run_speed_m_s === 3.75 });
  a.note(chest(4.47, 20) + 0.6, 4, 'Shaded: 6:00/mi, from calm air to a 20 mph forecast headwind', { size: 12 });
  key(out, 100, 160, [
    { kind: 'dot', color: colors[4.47], label: 'Pugh 1971, at 6:00/mi' },
    { kind: 'open', color: colors[3.75], label: 'Pugh 1971, at 7:09/mi' },
    { color: INK, label: 'App’s drag model (not fitted to these)' }]);
  const b = panel(out, { L: 78, R: 930, T: 536, B: 880, x0: -30, x1: 30, xs: range(-30, 30, 10), xFmt: v => `${Math.abs(v)}`, y0: -30, y1: 10, ys: range(-30, 10, 5), yFmt: v => `${signed(v)}%`, title: 'Applied: speed change at equal effort (+ = faster than calm)', xTitle: 'Forecast wind speed at 10 m, mph (tailwind ← → headwind)' });
  for (const [s, c] of paces) b.line(w => wind(s, w), range(-30, 30, 0.25), c);
  b.note(30, 3, `20 mph headwind: ${signed(wind(600, 20))}% at 10:00/mi, ${signed(wind(240, 20))}% at 4:00/mi`, { anchor: 'end', fill: INK });
  b.note(-15, -4, `20 mph tailwind: ${signed(wind(360, -20))}% at 6:00/mi`, { anchor: 'middle', fill: INK });
  key(out, 110, 730, paceKey, 'Flat pace');
  write('wind-current', 950, 'Wind: the measurements and what the app does with them', 'One runner (65 kg) on a treadmill in a wind chamber · points read off Pugh’s Fig. 3, relative to the no-wind average at each speed', out);
  for (const s of [4.47, 3.75]) for (const [lo, hi] of [[0, 20], [20, 30], [30, 45]]) {
    const e = data.filter(d => d.run_speed_m_s === s).map(d => [Math.sqrt(d.wind_sq_m2_s2) / MPH, (d.vo2_l_min / base[s] - 1) * 100]).filter(([m]) => m >= lo && m < hi);
    if (e.length) console.log(`  ${s} m/s, ${lo}–${hi} mph: n=${e.length}, model − measured ${signed(mean(e.map(([m, v]) => model(m) - v)), 1)} points`);
  }
}

// ---------- Heat ----------
{
  const data = readCsv('docs/data/heat_races.csv').map(d => ({ f: d.temp_c * 1.8 + 32, rh: d.rh_pct, v: d.speed_change_pct }));
  const heat = (f, rh) => (Math.exp(heatHumidityLookup(tempFtoC(f), rh)) - 1) * 100;
  const pc = v => `${signed(v)}%`;
  const out = [];
  const bands = [
    { lo: 0, hi: 60, name: 'Humidity under 60%', color: '#ec9150' },
    { lo: 60, hi: 78, name: 'Humidity 60–78%', color: '#dc6c2c' },
    { lo: 78, hi: 101, name: 'Humidity 78% and up', color: '#7f2f10' }];
  bands.forEach((g, i) => {
    const L = 78 + i * 290, pts = data.filter(d => d.rh >= g.lo && d.rh < g.hi), rh = median(pts.map(d => d.rh));
    const a = panel(out, { L, R: L + 272, T: 142, B: 440, x0: 20, x1: 95, xs: range(20, 80, 20), xFmt: v => `${v}°F`, y0: -12, y1: 12, ys: range(-12, 12, 4), yFmt: i ? null : pc, title: `${g.name} (${pts.length} results)` });
    for (const d of pts) a.dot(d.f, d.v, { r: 2.4, fill: g.color, opacity: 0.35 });
    a.line(f => heat(f, rh), range(20, 95, 0.5), INK, { width: 2.5 });
    for (let lo = 20; lo < 95; lo += 10) {
      const v = pts.filter(d => d.f >= lo && d.f < lo + 10);
      if (v.length < 5) continue;
      const m = mean(v.map(d => d.v)), sd = Math.sqrt(v.reduce((s, d) => s + (d.v - m) ** 2, 0) / (v.length - 1));
      a.dot(mean(v.map(d => d.f)), m, { r: 5.5, fill: '#1c5cab', err: 1.96 * sd / Math.sqrt(v.length) });
      console.log(`  ${g.name} ${lo}–${lo + 10}°F: n=${v.length} mean ${m.toFixed(2)} model ${mean(v.map(d => heat(d.f, d.rh))).toFixed(2)}`);
    }
    a.note(93, -11.2, `model at ${Math.round(rh)}%`, { size: 12, fill: INK, anchor: 'end' });
  });
  const lx = [78, 330, 640];
  [['dot', '#dc6c2c', 'one marathon result set'], ['dot', '#1c5cab', 'average per 10°F, ± 95% CI'], ['line', INK, 'what the app applies']].forEach(([k, c, s], i) => {
    out.push(k === 'dot' ? `<circle cx="${lx[i] + 6}" cy="90" r="${i ? 5.5 : 3}" fill="${c}"/>` : `<line x1="${lx[i] - 10}" x2="${lx[i] + 14}" y1="90" y2="90" stroke="${c}" stroke-width="2.5"/>`);
    out.push(text(lx[i] + 20, 94, s, { size: 13, h: false }));
  });
  const b = panel(out, { L: 78, R: 930, T: 520, B: 900, x0: 0, x1: 100, xs: range(0, 100, 10), xFmt: v => `${v}°F`, y0: -16, y1: 2, ys: range(-14, 2, 2), yFmt: pc, title: 'Applied: speed change at equal effort (same % at every pace)', xTitle: 'Air temperature' });
  b.shade(0, 32);
  const rhs = [[20, '#f4b57c'], [40, '#ec9150'], [60, '#dc6c2c'], [80, '#b44a1b'], [100, '#7f2f10']];
  for (const [rh, c] of rhs) {
    b.line(f => heat(f, rh), range(0, 100, 0.5), c);
    b.note(99, heat(100, rh), `${signed(heat(100, rh), 1)}%`, { size: 12, anchor: 'end' });
  }
  const n = (lo, hi) => data.filter(d => d.f >= lo && d.f < hi).length;
  const counts = range(0, 90, 10).map(lo => n(lo, lo + 10)), top = Math.max(...counts);
  counts.forEach((c, i) => {
    const h = 46 * c / top;
    if (c) out.push(`<rect x="${b.x(i * 10) + 1}" y="${900 - h}" width="${b.x(10) - b.x(0) - 2}" height="${h}" fill="#1c5cab" opacity="0.35"/>`);
    out.push(text(b.x(i * 10 + 5), 900 - h - 5, `${c}`, { size: 11, anchor: 'middle' }));
  });
  b.note(1, -13.1, 'Bars: results per 10°F', { size: 12, fill: '#1c5cab' });
  b.note(16, -5, 'Below 32°F: the app extends', { anchor: 'middle', size: 12 });
  b.note(16, -5.8, `its 32°F edge (${n(-50, 32)} results there)`, { anchor: 'middle', size: 12 });
  key(out, 430, 680, rhs.map(([rh, color]) => ({ color, label: `${rh}%` })), 'Relative humidity');
  write('heat-curve', 970, 'Heat: the race results and what the app does with them', `${data.length} result sets from 754 marathons (Mantzios et al. 2022), after removing course, year, sex and finishing place`, out);
}

// ---------- Flat running cost (used by both hills and wind) ----------
{
  const data = readCsv('reference/gap-app-main/black_data_all.csv');
  const out = [];
  const a = panel(out, { L: 78, R: 930, T: 118, B: 528, x0: 1.5, x1: 7, xs: range(1.5, 7, 0.5), xFmt: v => `${v.toFixed(1)} m/s`, y0: 3, y1: 6, ys: range(3, 6, 0.5), yFmt: v => v.toFixed(1), title: 'Energy cost of flat running, J/kg per metre' });
  for (const [s, l] of [[600, '10:00/mi'], [480, '8:00'], [360, '6:00'], [300, '5:00'], [240, '4:00']]) out.push(text(a.x(M_PER_MI / s), 566, l, { size: 12, fill: MUTED, anchor: 'middle', h: false }));
  a.shade(17 / 3.6, 7);
  a.line(v => lookupSpeed(v, 'energy_j_kg_m'), range(1.5, 7, 0.05), '#1c5cab', { width: 2.5 });
  a.line(v => calcTreadMetCost(v) / v, range(1.5, 7, 0.05), '#1c5cab', { dash: '5 5' });
  for (const d of data) {
    const open = d.category !== 'elite';
    a.dot(d.speed_kmh / 3.6 + (open ? 0.015 : -0.015), d.energy_kcal_kg_km * 4.184, { open, err: (d.sd_upper - d.sd_lower) / 2 * 4.184 });
  }
  a.note(5.86, 3.2, 'Faster than 5:41/mi: no measurements', { anchor: 'middle' });
  key(out, 560, 130, [
    { kind: 'dot', color: DATA, label: 'Black et al. 2018: 24 elite runners, mean ± SD' },
    { kind: 'open', color: DATA, label: '68 recreational runners, mean ± SD' },
    { color: '#1c5cab', label: 'Curve used for hills' },
    { color: '#1c5cab', dash: '5 5', label: 'Curve used for wind' }]);
  write('flat-cost', 600, 'Flat running cost, the base under both hills and wind', 'The app uses the elite curve for every runner · this is what makes hill and wind effects differ by pace', out);
}
