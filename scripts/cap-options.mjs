// Option C for the downhill cap (adopted 2026-12-16): limit the benefit, not the grade.
// Compares the old cap, option C and no cap at 8:00/mi. Writes docs/cap-option-c.svg.
import { hillSpeedFromFlatEffort, calcDeltaEC, lookupSpeed } from '../formulas/gap.js';
import { DOWNHILL_CAP_GRADE } from '../src/lib/adjust.js';
import { M_PER_MI } from '../src/lib/pace.js';
import { INK, BG, DATA, signed, range, readCsv, text, panel, key, write } from './chart-kit.mjs';

const SEC = 480, V = M_PER_MI / SEC, CAP = DOWNHILL_CAP_GRADE;
const pct = g => (hillSpeedFromFlatEffort(V, g) / V - 1) * 100;
const none = p => pct(p / 100);
const today = p => pct(Math.max(CAP, p / 100));
const optionC = p => Math.min(none(p), p < CAP * 100 ? pct(CAP) : Infinity);
const pace = v => { const s = Math.round(SEC / (1 + v / 100)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
// Where the model's own benefit falls back to the −8% level (same energy cost, so the same at every pace)
let lo = -0.4, hi = -0.18;
for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (calcDeltaEC(m) > calcDeltaEC(CAP)) lo = m; else hi = m; }
const cross = lo * 100;

// Speed at equal power when the grade adds `extra` J/kg/m (used to place Minetti's measurements)
const fromCost = extra => {
  const power = V * lookupSpeed(V, 'energy_j_kg_m');
  let a = 0.3, b = 9.9;
  for (let i = 0; i < 60; i++) { const m = (a + b) / 2; if (m * (lookupSpeed(m, 'energy_j_kg_m') + extra) < power) a = m; else b = m; }
  return (a / V - 1) * 100;
};

const out = [], ys = range(-40, 100, 20), pc = v => `${signed(v)}%`;
const p = panel(out, { L: 78, R: 880, T: 118, B: 528, x0: -45, x1: 10, xs: range(-40, 10, 10), xFmt: pc, y0: -50, y1: 100, ys, yFmt: pc, title: 'Speed change at equal effort', xTitle: 'Grade (downhill ← → uphill)' });
out.push(text(890, p.y(100) - 14, 'Pace', { size: 12, fill: '#898781', h: false }));
for (const v of ys) out.push(text(890, p.y(v) + 4, pace(v), { size: 12, h: false }));
const xs = range(-45, 10, 0.1);
// What each choice removes or fixes
const area = (a, b, f, g, fill) => { const s = range(a, b, 0.1); out.push(`<polygon points="${[...s.map(v => [v, f(v)]), ...s.reverse().map(v => [v, g(v)])].map(([x, y]) => `${p.x(x).toFixed(1)},${p.y(y).toFixed(1)}`).join(' ')}" fill="${fill}" opacity="0.13"/>`); };
area(-45, Math.round(cross * 10) / 10, today, none, DATA);
p.line(none, xs, '#2a78d6', { dash: '6 5' });
p.line(today, range(-45, CAP * 100, 0.1), DATA, { dash: '2 5', width: 2.5 });
p.line(optionC, xs, INK, { width: 3.5 });
for (const d of readCsv('docs/data/minetti_2002_running.csv').filter(d => d.grade <= 0.1)) {
  const x = d.grade * 100, at = s => fromCost(d.cr_j_kg_m + s - 3.4);
  out.push(`<line x1="${p.x(x)}" x2="${p.x(x)}" y1="${p.y(at(d.sd)).toFixed(1)}" y2="${p.y(Math.min(100, at(-d.sd))).toFixed(1)}" stroke="#2a78d6" stroke-width="1.5" opacity="0.45"/>`);
  p.dot(x, at(0), { open: true, fill: '#2a78d6' });
}
p.note(-18, 88, `No cap: peaks at ${pace(none(-18))}/mi`, { anchor: 'middle', fill: '#2a78d6' });
p.note(-19.8, 34, `Benefit held at ${pace(pct(CAP))}/mi from −8% to ${signed(cross)}%`, { anchor: 'middle', fill: INK });
p.note(-44.3, 50, `Before: still ${pace(pct(CAP))}/mi`, { fill: DATA });
p.note(-32.5, 12, 'Option C: follows the', { fill: INK });
p.note(-32.5, 5, 'measurements back down', { fill: INK });
key(out, 622, 132, [
  { color: INK, label: 'Option C: limit the benefit' }, { color: DATA, dash: '2 5', label: 'Before, where it differed' },
  { color: '#2a78d6', dash: '6 5', label: 'No cap' }, { color: '#2a78d6', kind: 'open', label: 'Minetti’s measurements, ±1 SD' }]);
write('cap-option-c', 590, 'Option C: limit the downhill benefit, not the grade', 'At 8:00/mi flat effort · orange = speed the app used to give that the measurements don’t support', out);
console.log(`crossover ${cross.toFixed(1)}%`);
for (const g of [-5, -8, -12, -18, -25, -30, -35, -40, -45]) console.log(`${g}%  today ${pace(today(g))}  C ${pace(optionC(g))}  none ${pace(none(g))}`);
