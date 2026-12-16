import { describe, it, expect } from 'vitest';
import { adjustSpeed, flatEquivalentSpeed, runModel, solveFlatSpeed, computeAll, STRENGTH, defaultStrength, isCustomStrength } from '../src/lib/adjust.js';
import { adjustedRun, addEdit } from '../src/lib/edits.js';

const wx = { tempC: 27, rh: 70, windMs: 6 };
const w = (grade, windAngle = 0, i = 0) => ({ grade, windAngle, wx, length: 100, d0: i * 100, d1: (i + 1) * 100 });
const only = (f, strength) => ({ grade: false, wind: false, heat: false, [f]: true, strength });
const all = strength => ({ grade: true, wind: true, heat: true, strength });
const course = [0.04, -0.03, 0.08, -0.12, 0, 0.02, -0.05, 0.01].flatMap((g, j) => Array.from({ length: 10 }, (_, i) => w(g, j * 45, j * 10 + i)));
const ends = side => Object.fromEntries(Object.entries(STRENGTH).map(([k, r]) => [k, r[side]]));

describe('factor strength', () => {
  it('defaults give exactly the standard model', () => {
    const { strength, ...plain } = all();
    expect(runModel(course, 3.5, all(defaultStrength())).speeds).toEqual(runModel(course, 3.5, plain).speeds);
    expect(isCustomStrength(defaultStrength())).toBe(false);
    expect(isCustomStrength({ ...defaultStrength(), heat: 80 })).toBe(true);
  });
  it('scales hills and heat in log speed, uphill and downhill independently', () => {
    const log = (st, f, s) => Math.log(adjustSpeed(st, 3.5, only(f, s)) / 3.5);
    expect(log(w(0.05), 'grade', { up: 125 }) / log(w(0.05), 'grade')).toBeCloseTo(1.25, 6);
    expect(log(w(-0.05), 'grade', { down: 65 }) / log(w(-0.05), 'grade')).toBeCloseTo(0.65, 6);
    expect(log(w(0), 'heat', { heat: 60 }) / log(w(0), 'heat')).toBeCloseTo(0.6, 6);
    expect(log(w(0.05), 'grade', { down: 65 })).toBe(log(w(0.05), 'grade'));
    expect(log(w(-0.05), 'grade', { up: 125 })).toBe(log(w(-0.05), 'grade'));
  });
  it('the downhill slider scales the benefit, not the slowdown on extreme descents', () => {
    const at = (g, down) => adjustSpeed(w(g), 3.5, only('grade', { down }));
    expect(at(-0.33, 65)).toBeLessThan(at(-0.33, 135));
    expect(at(-0.44, 65)).toBe(at(-0.44, 135));
    expect(at(-0.44, 100)).toBeLessThan(3.5);
  });
  it('more exposure means more headwind cost', () => {
    const v = wind => adjustSpeed(w(0), 3.5, only('wind', { wind }));
    expect(v(47)).toBeGreaterThan(v(57));
    expect(v(57)).toBeGreaterThan(v(74));
    expect(v(57) / v(56)).toBeCloseTo(v(58) / v(57), 2); // no jump at the default
  });
  it('clamps to the supported range', () => {
    expect(adjustSpeed(w(0.05), 3.5, only('grade', { up: 500 }))).toBe(adjustSpeed(w(0.05), 3.5, only('grade', { up: 125 })));
  });
  it('round-trips at both ends of every slider', () => {
    for (const strength of [ends('min'), ends('max'), { up: 125, down: 65, wind: 74, heat: 60 }]) {
      const on = all(strength);
      for (const v of [2.4, 3.5, 5]) {
        for (const g of [-0.44, -0.39, -0.33, -0.2, -0.08, -0.03, 0, 0.03, 0.1, 0.25]) {
          expect(flatEquivalentSpeed(w(g, 60), adjustSpeed(w(g, 60), v, on), on) / v).toBeCloseTo(1, 2);
        }
        expect(solveFlatSpeed(course, runModel(course, v, on).total, on) / v).toBeCloseTo(1, 4);
      }
    }
  });
  it('reaches the single-factor cards and edited splits', () => {
    const a = computeAll(course, 3.5, all()), b = computeAll(course, 3.5, all({ heat: 120 }));
    expect(b.impact.heat).toBeGreaterThan(a.impact.heat);
    expect(b.impact.grade).toBe(a.impact.grade);
    const on = all(ends('max')), run = runModel(course, 3.5, on);
    const same = adjustedRun(course, run, addEdit([], 0, 1000, 3.5), on);
    expect(same.total).toBeCloseTo(run.total, 4);
    const slower = adjustedRun(course, run, addEdit([], 0, 1000, 3), on);
    expect(slower.total).toBeGreaterThan(run.total + 20);
  });
});
