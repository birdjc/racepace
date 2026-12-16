// Preview of the proposed strength sliders (TODO: factor strength sliders) at one flat pace.
// Hills and heat: the slider scales the effect in log speed (0% = off, 100% = the app today).
// Wind: the slider is the share of the 10 m forecast wind that reaches the runner (today 0.15^0.3 = 57%).
// Writes docs/slider-{hills,wind,heat}.svg; render with video/svg2png.mjs.
import { adjustSpeed } from '../src/lib/adjust.js';
import { M_PER_MI } from '../src/lib/pace.js';
import { INK, BG, MPH, signed, range, text, panel, key, write } from './chart-kit.mjs';

const SEC = 480, V = M_PER_MI / SEC;
const calm = { windMs: 0, tempC: 10, rh: 50 };
const ratio = (stretch, on) => adjustSpeed(stretch, V, { grade: false, wind: false, heat: false, ...on }) / V;
const scaled = (r, s) => (r ** s - 1) * 100;
const hill = (g, s) => scaled(ratio({ grade: g / 100, windAngle: 0, wx: calm }, { grade: true }), s);
const heat = (f, rh, s) => scaled(ratio({ grade: 0, windAngle: 0, wx: { windMs: 0, tempC: (f - 32) / 1.8, rh } }, { heat: true }), s);
const TODAY = 0.15 ** 0.3, CITY = 0.15 ** 0.4, OPEN = 0.15 ** 0.16;
const wind = (mph, share) => (ratio({ grade: 0, windAngle: mph < 0 ? 180 : 0, wx: { ...calm, windMs: Math.abs(mph) * MPH * share / TODAY } }, { wind: true }) - 1) * 100;

const pace = pct => { const s = Math.round(SEC / (1 + pct / 100)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const pc = v => `${signed(v)}%`;
const C = { off: '#898781', low: '#86b6ef', today: INK, high: '#1c5cab' }, BAND = '#2a78d6';

function band(out, p, xs, lo, hi) {
  const at = f => xs.map(v => `${p.x(v).toFixed(1)},${p.y(f(v)).toFixed(1)}`);
  out.push(`<polygon points="${[...at(lo), ...at(hi).reverse()].join(' ')}" fill="${BAND}" opacity="0.18"/>`);
}
const paceAxis = (out, p, R, ys) => {
  out.push(text(R + 10, p.y(ys.at(-1)) - 14, 'Pace', { size: 12, fill: '#898781', h: false }));
  for (const v of ys) out.push(text(R + 10, p.y(v) + 4, pace(v), { size: 12, fill: '#52514e', h: false }));
};
const bandKey = (out, x, y, label) => out.push(`<rect x="${x}" y="${y - 6}" width="26" height="12" fill="${BAND}" opacity="0.25"/>`, text(x + 34, y + 4, label, { size: 13, h: false }));
const strengthKey = [
  { color: C.high, label: '150%' }, { color: C.today, label: '100% (app today)' }, { color: C.low, label: '50%' }, { color: C.off, dash: '5 5', label: '0% (off)' }];

// Hills
{
  const out = [], ys = range(-80, 80, 20);
  const p = panel(out, { L: 78, R: 880, T: 118, B: 528, x0: -12, x1: 12, xs: range(-12, 12, 4), xFmt: pc, y0: -80, y1: 80, ys, yFmt: pc, title: 'Speed change at equal effort', xTitle: 'Grade (downhill slider ← → uphill slider)' });
  paceAxis(out, p, 880, ys);
  band(out, p, range(-12, 0, 0.1), g => hill(g, 0.65), g => hill(g, 1.35));
  band(out, p, range(0, 12, 0.1), g => hill(g, 0.75), g => hill(g, 1.25));
  const xs = range(-12, 12, 0.1);
  p.line(() => 0, xs, C.off, { dash: '5 5' });
  p.line(g => hill(g, 0.5), xs, C.low); p.line(g => hill(g, 1.5), xs, C.high); p.line(g => hill(g, 1), xs, INK, { width: 3 });
  p.note(-11.7, -12, 'Steeper than −8%: no further benefit at any setting');
  key(out, 600, 130, strengthKey, 'Slider setting');
  bandKey(out, 600, 227, 'Supported: 65–135% down, 75–125% up');
  write('slider-hills', 590, 'Hill sliders at 8:00/mi flat effort', 'Uphill and downhill move separately · band = ±1 SD of Minetti’s measurements at ±10% grade', out);
}

// Wind
{
  const out = [], ys = range(-50, 30, 10);
  const p = panel(out, { L: 78, R: 880, T: 118, B: 528, x0: -30, x1: 30, xs: range(-30, 30, 10), xFmt: v => `${Math.abs(v)}`, y0: -50, y1: 30, ys, yFmt: pc, title: 'Speed change at equal effort', xTitle: 'Forecast wind, mph (tailwind ← → headwind)' });
  paceAxis(out, p, 880, ys);
  const xs = range(-30, 30, 0.25);
  band(out, p, xs, w => wind(w, CITY), w => wind(w, OPEN));
  p.line(() => 0, xs, C.off, { dash: '5 5' });
  p.line(w => wind(w, CITY), xs, C.low); p.line(w => wind(w, OPEN), xs, '#5598e7'); p.line(w => wind(w, 1), xs, C.high); p.line(w => wind(w, TODAY), xs, INK, { width: 3 });
  key(out, 100, 370, [
    { color: C.off, dash: '5 5', label: '0% (off)' }, { color: C.low, label: '47%: city' }, { color: INK, label: '57%: suburbs (app today)' },
    { color: '#5598e7', label: '74%: open road' }, { color: C.high, label: '100%: fully exposed' }], 'Slider: share of forecast wind that reaches the runner');
  bandKey(out, 100, 486, 'City to open road');
  write('slider-wind', 590, 'Wind slider at 8:00/mi flat effort', 'The slider changes how much of the forecast wind reaches the runner · settings from the Running Writings calculator', out);
}

// Heat
{
  const out = [], ys = range(-16, 2, 2), xs = range(20, 100, 0.5);
  [[40, 78, 454], [80, 504, 880]].forEach(([rh, L, R], i) => {
    const p = panel(out, { L, R, T: 118, B: 528, x0: 20, x1: 100, xs: range(20, 100, 20), xFmt: v => `${v}°F`, y0: -16, y1: 2, ys, yFmt: i ? null : pc, title: `${i ? '' : 'Speed change at equal effort, '}${rh}% humidity` });
    if (i) paceAxis(out, p, R, ys);
    band(out, p, range(60, 85, 0.5), f => heat(f, rh, 0.6), f => heat(f, rh, 1.2));
    p.line(() => 0, xs, C.off, { dash: '5 5' });
    p.line(f => heat(f, rh, 0.5), xs, C.low); p.line(f => heat(f, rh, 1.5), xs, C.high); p.line(f => heat(f, rh, 1), xs, INK, { width: 3 });
  });
  out.push(text(479, 572, 'Air temperature', { size: 13, anchor: 'middle', h: false }));
  key(out, 100, 400, strengthKey, 'Slider setting');
  bandKey(out, 100, 497, 'Supported at 60–85°F: 60–120%');
  write('slider-heat', 590, 'Heat slider at 8:00/mi flat effort', 'Band = uncertainty in the average effect at 70–80°F (refit of the marathon data) · few races were above 80°F', out);
}

const row = (name, f, s) => console.log(name.padEnd(24), s.map(v => `${Math.round(v * 100)}%: ${pace(f(v))} (${signed(f(v), 1)}%)`).join('  '));
for (const g of [-4, -2, 2, 4, 8]) row(`grade ${g}%`, s => hill(g, s), [0.5, 0.65, 0.75, 1, 1.25, 1.35, 1.5]);
for (const w of [-15, 15, 25]) row(`wind ${w} mph`, s => wind(w, s), [CITY, TODAY, OPEN, 1]);
for (const [f, rh] of [[70, 70], [80, 70], [90, 80]]) row(`${f}F ${rh}%`, s => heat(f, rh, s), [0.5, 0.6, 1, 1.2, 1.5]);
