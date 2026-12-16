// Applies the grade, wind and heat adjustments to the 100 m calculation windows.
// Order is fixed (GAP → wind → heat) and each factor can be switched off. All three use the
// "effort" direction: goal flat, calm, cool speed -> expected speed under course conditions.
import { hillSpeedFromFlatEffort, gapFromHillSpeed, calcDeltaEC } from '../../formulas/gap.js';
import { speedInWindFromEffort, calmEquivalentSpeed } from '../../formulas/wind.js';
import { heatAdjustedSpeedFromEffort, coolEquivalentSpeed } from '../../formulas/heat.js';
import { weatherForElapsed } from './weather.js';

export const WIND_ALPHA = 0.3;
export const RUNNER_KG = 68;
export const MAX_ABS_GRADE = 0.45; // Minetti polynomial fit range (uphill cap)
// Downhill benefit limit (2026-10-01, revised 2026-12-16): no descent gets more benefit than −8% does.
// Minetti measured metabolic cost only; braking, footing and leg speed stop runners from using the
// full theoretical benefit of steep descents. −8% is where the original GAP app starts warning.
// The limit is on the benefit, not the grade: past about −29% the model's own benefit is smaller than
// that, so it applies as measured (none left near −40%, then a slowdown).
export const DOWNHILL_CAP_GRADE = -0.08;
// Pace-plan smoothing (decided 2026-10-01): each stretch's seconds-per-metre is averaged with its
// neighbours within ±200 m (length-weighted), then rescaled so the finish time is unchanged.
// Effort and heart rate lag terrain by 30–60 s, so runners don't switch pace every 100 m.
export const PACE_SMOOTH_M = 200;

// Factor strength (decided 2026-12-16): sliders limited to the range the evidence supports.
//   up, down, heat: percent of the model's effect, scaled in log speed (100 = the model as published)
//   wind: percent of the 10 m forecast wind that reaches the runner
// up/down: ±1 SD of Minetti's running cost at +10% / −10%. wind: the original calculator's city (α 0.4)
// to open road (α 0.16) settings. heat: 95% interval of the average effect at 70–80 °F from a refit of the
// marathon data with race-day effects (scripts/heat-evidence.R holds the base fit).
export const STRENGTH = {
  up: { min: 75, max: 125, step: 5, def: 100 },
  down: { min: 65, max: 135, step: 5, def: 100 },
  wind: { min: 47, max: 74, step: 1, def: 57 },
  heat: { min: 60, max: 120, step: 5, def: 100 }
};
export const defaultStrength = () => Object.fromEntries(Object.entries(STRENGTH).map(([k, r]) => [k, r.def]));
export const isCustomStrength = s => !!s && Object.entries(STRENGTH).some(([k, r]) => (s[k] ?? r.def) !== r.def);
// Strengths travel with the factor switches as on.strength; missing = defaults. Values are clamped.
const strengthOf = (on, k) => {
  const { min, max, def } = STRENGTH[k];
  return Math.max(min, Math.min(max, on.strength?.[k] ?? def));
};
// Share of the 10 m wind at chest height → power-law exponent. The default keeps α = 0.3 exactly (56.6%).
const windAlpha = on => {
  const p = strengthOf(on, 'wind');
  return p === STRENGTH.wind.def ? WIND_ALPHA : Math.log(p / 100) / Math.log(1.5 / 10);
};
// The grade handed to the model: clamped to Minetti's ±45%, and −8% wherever a steeper descent would cost
// less energy than −8% (the added cost depends only on grade, so this is the same at every pace)
export function modelGrade(grade) {
  const g = Math.max(-MAX_ABS_GRADE, Math.min(MAX_ABS_GRADE, grade));
  return g < DOWNHILL_CAP_GRADE && calcDeltaEC(g) < calcDeltaEC(DOWNHILL_CAP_GRADE) ? DOWNHILL_CAP_GRADE : g;
}
const scale = (from, to, pct) => (pct === 100 ? to : from * (to / from) ** (pct / 100));
const hillSpeed = (v, g, on) => {
  const to = hillSpeedFromFlatEffort(v, g);
  // The downhill slider scales the benefit; very steep descents that slow the runner are left as modelled
  if (g < 0 && to <= v) return to;
  return scale(v, to, strengthOf(on, g < 0 ? 'down' : 'up'));
};

// Weather profile: each window gets the conditions of the hour block it falls in, using elapsed
// time at a steady average speed at the window midpoint (plan mode: the goal pace; evaluate mode:
// the actual finish time's pace). Adds the wind angle relative to the runner (0° = headwind).
// `pace` is either a steady speed (m/s) or a function (window) → elapsed seconds at its midpoint,
// used for recorded runs, where the actual time at every point is known.
export function attachWeather(windows, pace, hours, startLocal) {
  return windows.map(w => {
    const elapsed = typeof pace === 'function' ? pace(w) : ((w.d0 + w.d1) / 2) / pace;
    const wx = weatherForElapsed(hours, startLocal, elapsed);
    return { ...w, wx, windAngle: ((wx.windFromDeg - w.heading) % 360 + 360) % 360 };
  });
}

// Headwind component (m/s, positive = headwind) at 10 m, for display
export const headwindComponent = w => w.wx.windMs * Math.cos(w.windAngle * Math.PI / 180);

function adjustOne(w, baseSpeed, on, warn) {
  let v = baseSpeed;
  if (on.grade) {
    const g = modelGrade(w.grade);
    if (w.grade > MAX_ABS_GRADE) warn.add('Some uphill grades are steeper than 45%, so they were capped for the grade model.');
    if (w.grade < -MAX_ABS_GRADE) warn.add('Some downhill grades are steeper than −45%, so they were capped for the grade model.');
    const v2 = hillSpeed(v, g, on);
    if (Number.isFinite(v2) && v2 > 0) v = v2;
    else warn.add('The grade model could not solve some very steep stretches; those were left unadjusted.');
  }
  if (on.wind) {
    const v2 = speedInWindFromEffort(v, w.wx.windMs, w.windAngle, { weightKg: RUNNER_KG, alpha: windAlpha(on) });
    if (Number.isFinite(v2) && v2 > 0) v = v2;
    else warn.add('The wind model could not solve some stretches; those were left unadjusted.');
  }
  if (on.heat) {
    v = scale(v, heatAdjustedSpeedFromEffort(v, w.wx.tempC, w.wx.rh), strengthOf(on, 'heat'));
  }
  return v;
}

// One stretch at one flat effort speed, without the pace smoothing (edited effort splits)
export const adjustSpeed = (w, v, on) => adjustOne(w, v, on, new Set());

// Length-weighted moving average of seconds-per-metre over ±radiusM, rescaled so the total time
// is preserved exactly. Returns new speeds.
export function smoothPacePlan(windows, speeds, radiusM = PACE_SMOOTH_M) {
  if (radiusM <= 0 || windows.length < 2) return speeds.slice();
  const n = windows.length;
  const spm = speeds.map(v => 1 / v);
  const mid = windows.map(w => (w.d0 + w.d1) / 2);
  const out = new Array(n);
  let lo = 0, hi = 0, num = 0, den = 0; // sliding window over [lo, hi)
  for (let i = 0; i < n; i++) {
    while (hi < n && mid[hi] <= mid[i] + radiusM) { num += spm[hi] * windows[hi].length; den += windows[hi].length; hi++; }
    while (mid[lo] < mid[i] - radiusM) { num -= spm[lo] * windows[lo].length; den -= windows[lo].length; lo++; }
    out[i] = num / den;
  }
  const before = windows.reduce((s, w, i) => s + w.length * spm[i], 0);
  const after = windows.reduce((s, w, i) => s + w.length * out[i], 0);
  return out.map(x => 1 / (x * before / after));
}

// Recorded runs: the flat, ideal-conditions speed equivalent to an actual speed on one stretch.
// Undoes the plan chain in reverse (heat → wind → grade) with John Davis's "pace" direction
// formulas, honouring the same factor switches and grade caps. NaN if a model cannot solve it.
function flatFromHill(actual, g, on) {
  if (strengthOf(on, g < 0 ? 'down' : 'up') === 100) return gapFromHillSpeed(actual, g);
  // No closed form once the effect is scaled: adjust the flat speed until it gives the actual one
  let v = gapFromHillSpeed(actual, g);
  for (let i = 0; i < 60; i++) {
    const r = actual / hillSpeed(v, g, on);
    if (!Number.isFinite(r)) return NaN;
    if (Math.abs(r - 1) < 1e-7) return v;
    v *= Math.sqrt(r); // damped, so it also settles on steep climbs
  }
  return Math.abs(actual / hillSpeed(v, g, on) - 1) < 1e-3 ? v : NaN;
}
export function flatEquivalentSpeed(w, actualSpeed, on) {
  let v = actualSpeed;
  if (!(v > 0)) return NaN;
  if (on.heat) v = scale(v, coolEquivalentSpeed(v, w.wx.tempC, w.wx.rh), strengthOf(on, 'heat'));
  if (on.wind) v = calmEquivalentSpeed(v, w.wx.windMs, w.windAngle, { weightKg: RUNNER_KG, alpha: windAlpha(on) });
  if (on.grade && Number.isFinite(v)) v = flatFromHill(v, modelGrade(w.grade), on);
  return Number.isFinite(v) && v > 0 ? v : NaN;
}

// One pass over all windows. on = {grade, wind, heat}. baseSpeed: one flat effort speed for the whole
// course, or one per window (a negative/positive split, see tiltedSpeeds).
export function runModel(windows, baseSpeed, on, { smoothM = PACE_SMOOTH_M } = {}) {
  const warn = new Set();
  const base = Array.isArray(baseSpeed) ? i => baseSpeed[i] : () => baseSpeed;
  const rawSpeeds = windows.map((w, i) => adjustOne(w, base(i), on, warn));
  const speeds = smoothPacePlan(windows, rawSpeeds, smoothM);
  const times = windows.map((w, i) => w.length / speeds[i]);
  const cum = [0];
  times.forEach(t => cum.push(cum[cum.length - 1] + t));
  return { on, rawSpeeds, speeds, times, cum, total: cum[cum.length - 1], warnings: [...warn] };
}

// Negative/positive split: the flat effort pace changes linearly along the course. split is the second
// half's effort time minus the first half's, as a fraction of the total (−0.02 = second half faster by
// 2% of the finish time). Pace at the start and finish is goal pace × (1 ∓ 2·split); the average stays
// exactly goal pace (rescaled per window), so the flat goal time is unchanged. Returns one speed per window.
export function tiltedSpeeds(windows, v0, split) {
  const D = windows[windows.length - 1].d1;
  const pace = windows.map(w => (1 + 4 * split * ((w.d0 + w.d1) / 2 / D - 0.5)) / v0);
  const t = windows.reduce((a, w, i) => a + w.length * pace[i], 0);
  return pace.map(p => 1 / (p * (D / v0) / t));
}

// Everything the UI needs: base, the combined run (per toggles) and each factor alone
export function computeAll(windows, baseSpeed, toggles) {
  const none = { grade: false, wind: false, heat: false, strength: toggles.strength };
  const runs = {
    base: runModel(windows, baseSpeed, none),
    total: runModel(windows, baseSpeed, toggles),
    grade: runModel(windows, baseSpeed, { ...none, grade: true }),
    wind: runModel(windows, baseSpeed, { ...none, wind: true }),
    heat: runModel(windows, baseSpeed, { ...none, heat: true })
  };
  const impact = Object.fromEntries(Object.entries(runs).map(([k, r]) => [k, r.total - runs.base.total]));
  const warnings = [...runs.total.warnings];
  if (toggles.grade) warnings.push(...steepGradeNotes(windows));
  return { runs, impact, warnings };
}

// Evaluate mode: the flat, ideal-conditions speed whose adjusted course time equals targetSec.
// Course time falls monotonically as the flat speed rises, and is close to proportional to 1/speed,
// so scaling the guess by (model time / target) converges in a few rounds.
export function solveFlatSpeed(windows, targetSec, on, { tolSec = 0.01, maxIter = 40 } = {}) {
  const distance = windows[windows.length - 1].d1;
  let v = distance / targetSec;          // first guess: the actual average speed
  for (let i = 0; i < maxIter; i++) {
    const t = runModel(windows, v, on).total;
    if (!Number.isFinite(t)) throw new Error('Could not convert this time: it is outside the range the models cover.');
    if (Math.abs(t - targetSec) < tolSec) return v;
    v *= t / targetSec;
  }
  return v;
}

// Same thresholds as the original GAP calculator's info notes
export const STEEP_DOWN = -0.08;
export const STEEP_UP = 0.25;
export function steepGradeNotes(windows) {
  const len = pred => windows.filter(pred).reduce((s, w) => s + w.length, 0);
  const fading = len(w => w.grade < STEEP_DOWN && modelGrade(w.grade) !== DOWNHILL_CAP_GRADE);
  const down = len(w => w.grade < STEEP_DOWN), up = len(w => w.grade > STEEP_UP);
  const notes = [];
  if (down > 0) notes.push(`${(down / 1000).toFixed(1)} km is steeper than −8% downhill. Those stretches get no more benefit than a −8% one, because runners can't use the full theoretical benefit of steep descents.${fading > 0 ? ` On the ${(fading / 1000).toFixed(1)} km where the benefit is smaller still (steeper than about −29%), the model's own value is used.` : ''}`);
  if (up > 0) notes.push(`${(up / 1000).toFixed(1)} km is steeper than +25% uphill. Walking may be more efficient than running there, and the model assumes running.`);
  return notes;
}

// Pacing Opportunity: where the combined impact sits on a Challenging ↔ Favorable scale.
//   −2% of goal time (net help) → 1.0 (fully favorable)
//   +2% → 0.5 (moderate)
//   +6% or worse → 0.0 (challenging)
export function pacingOpportunity(impactSec, baseSec) {
  const pct = impactSec / baseSec * 100;
  const score = Math.max(0, Math.min(1, 1 - (pct + 2) / 8));
  const label = pct < 1 ? 'Favorable' : pct < 3.5 ? 'Moderate' : 'Challenging';
  return { pct, score, label };
}
