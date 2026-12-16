import { parseGpx, movingClock } from './lib/gpx.js';
import { withDistance } from './lib/geo.js';
import { buildCourse } from './lib/course.js';
import { getRaceWeather, getTimezone, localToMs } from './lib/weather.js';
import { analyseRecording, utcToLocal, STOP_SPEED } from './lib/recorded.js';
import { smoothElevation } from './lib/profile.js';
import { buildWindows, hillSegments, WINDOW_M } from './lib/segments.js';
import { attachWeather, computeAll, solveFlatSpeed, tiltedSpeeds, pacingOpportunity, headwindComponent, WIND_ALPHA, RUNNER_KG, DOWNHILL_CAP_GRADE, PACE_SMOOTH_M, STRENGTH, defaultStrength, isCustomStrength } from './lib/adjust.js';
import { makeSplits, splitBoundaries, splitPace, splitPaceDelta, timeAt, runTimeAt } from './lib/splits.js';
import { addEdit, findEdit, effortRun, adjustedRun } from './lib/edits.js';
import { parseDuration, parseSplit } from './lib/pace.js';
import { reverseGeocode } from './lib/geocode.js';
import {
  $, esc, unitM, eleUnit, eleScale, deltaClass, formatDuration, formatDelta, formatPaceSec, compass,
  load, save, currentTheme, onThemeChange, toggleTheme, divergingColor, divergingPalette,
  showTooltip, hideTooltip, ttRow
} from './ui/util.js';
import { CourseMap, BASEMAP_PROVIDER } from './ui/map.js';
import { ProfileChart } from './ui/profile.js';
import { SplitChart, renderSplitTable, downloadCsv } from './ui/splits.js';

const LAYER_NAMES = { total: 'Total', grade: 'Elevation', wind: 'Wind', heat: 'Heat & humidity', effort: 'Your effort' };

// Two modes share the whole results engine. Internally S.goalSec / S.v0 are always the flat,
// ideal-conditions time and speed: the goal in plan mode, the solved equivalent in evaluate mode.
const MODE_TEXT = {
  plan: {
    title: 'Pace your race for the course and the conditions',
    intro: 'Upload a course, tell us when you start and how fast you plan to run. You\'ll get split-by-split paces adjusted for hills, wind, and heat.',
    step3: 'Goal', timeLabel: 'Expected finish time',
    hint: 'the time you\'d run on a flat course in ideal weather.',
    hintAvg: pace => `Average ${pace} on flat ground in ideal weather.`,
    missing: 'an expected finish time', submit: 'Build my race plan', progressModel: 'Pace adjustments',
    pill: 'Race plan', leftK: 'Goal', rightK: 'Adjusted', oppTitle: 'Pacing opportunity',
    factorsNote: 'Each card shows that factor on its own. Click a card to include or exclude it from your plan.',
    paceWord: 'Plan pace', vsWord: 'vs effort', csvVs: 'vs effort'
  },
  evaluate: {
    title: 'See what your result is worth',
    intro: 'Upload the course, when you started, and your finish time. You\'ll see what that time is worth on a flat course in ideal conditions. Future races work too.',
    step3: 'Result', timeLabel: 'Your finish time on this course',
    hint: 'your actual (or hoped-for) time on this course on that day.',
    hintAvg: pace => `Average ${pace} on this course.`,
    missing: 'your finish time', submit: 'Evaluate my result', progressModel: 'Flat-course equivalent',
    pill: 'Result evaluation', leftK: 'On this course', rightK: 'Flat & ideal equivalent', oppTitle: 'Course difficulty',
    factorsNote: 'Each card shows the time that factor cost (+) or saved (−) you on its own. Click a card to include or exclude it from the equivalent.',
    paceWord: 'Even-effort pace', vsWord: 'vs effort', csvVs: 'vs effort'
  }
};

// ---------------------------------------------------------------- state
const input = { gpxText: null, fileName: null, preview: null, nameAuto: true };
let units = load('units', 'mi') === 'km' ? 'km' : 'mi';
let mode = load('mode', 'plan') === 'evaluate' ? 'evaluate' : 'plan';
const T = () => MODE_TEXT[S ? S.mode : mode];
let S = null;          // results state
let map = null, profile = null, splitChart = null;

// ---------------------------------------------------------------- top bar
function syncUnitsButtons() {
  $('units').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.u === units)));
}
function setUnits(u, { fromSplitMode = false } = {}) {
  if (u === units) return;
  units = u;
  save('units', u);
  syncUnitsButtons();
  updateInputHints();
  if (S) {
    if (!fromSplitMode && S.splitMode !== 'hill') { S.splitMode = u; S.selected = null; syncSeg('split-mode', 'm', u, 'aria-checked'); }
    renderResults();
  }
}
$('units').addEventListener('click', e => { const b = e.target.closest('button'); if (b) setUnits(b.dataset.u); });
syncUnitsButtons();

function syncThemeButton() {
  const dark = currentTheme() === 'dark';
  $('theme-toggle').setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
}
$('theme-toggle').addEventListener('click', toggleTheme);
onThemeChange(() => {
  syncThemeButton();
  if (S && map) { map.setTheme(currentTheme()); drawMapRoute(); applyHighlightState(); }
});
syncThemeButton();

// ---------------------------------------------------------------- input view
const dz = $('dropzone');
$('gpx-file').addEventListener('change', e => { if (e.target.files[0]) loadFile(e.target.files[0]); e.target.value = ''; });
dz.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('gpx-file').click(); } });
['dragenter', 'dragover'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.add('drag'); }));
['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.remove('drag'); }));
dz.addEventListener('drop', e => { const f = e.dataTransfer?.files?.[0]; if (f) loadFile(f); });
$('demo-btn').addEventListener('click', async () => {
  try {
    const res = await fetch('./demo/demo-course.gpx');
    if (!res.ok) throw new Error('Could not load the demo course.');
    setGpx(await res.text(), 'demo-course.gpx');
    // 2026 Boston Marathon: Monday, April 20, open Wave 1
    $('race-date').value = '2026-04-20';
    $('start-time').value = '10:00';
    for (const id of ['race-date', 'start-time']) $(id).dispatchEvent(new Event('change', { bubbles: true }));
  } catch (ex) { showFormError(ex.message); }
});

$('demo-run-btn').addEventListener('click', async () => {
  try {
    const res = await fetch('./demo/demo-run.gpx');
    if (!res.ok) throw new Error('Could not load the demo recorded run.');
    setGpx(await res.text(), 'demo-run.gpx');
  } catch (ex) { showFormError(ex.message); }
});

async function loadFile(file) {
  setGpx(await file.text(), file.name);
}

function setGpx(text, fileName) {
  hideFormError();
  let gpx;
  try {
    gpx = parseGpx(text);
  } catch (ex) {
    showFormError(`${fileName}: ${ex.message}`);
    return;
  }
  const pts = withDistance(gpx.points);
  input.gpxText = text;
  input.fileName = fileName;
  input.preview = { distance: pts[pts.length - 1].d, points: gpx.points.length, eleCoverage: gpx.eleCoverage, name: gpx.name };
  const nameField = $('race-name-input');
  if (gpx.name && (input.nameAuto || !nameField.value)) { nameField.value = gpx.name; input.nameAuto = true; }
  dz.querySelector('.dz-empty').hidden = true;
  dz.querySelector('.dz-loaded').hidden = false;
  $('dz-filename').textContent = fileName;
  drawSpark(pts, gpx.eleCoverage);
  setupRecording(gpx);
  updateInputHints();
}

// ---------- recorded runs (GPX timestamps) ----------
// The toggle appears only when the file passes the timestamp check (gpx.timestamps.ok). Turning it on
// switches to evaluate mode and fills the date, start time and finish time from the recording (locked);
// turning it off restores the previous values.
const LOCKABLE = ['race-date', 'start-time', 'goal-time', 'goal-h', 'goal-m', 'goal-s'];
function setupRecording(gpx) {
  if (input.rec?.on) setRecordedOn(false);
  const info = gpx.timestamps;
  const rec = { info, tz: null, tzError: false, on: false, prev: null, tzPromise: null, removePauses: false };
  input.rec = rec;
  $('use-recorded').checked = false;
  $('remove-pauses').checked = false;
  $('pause-row').hidden = true;
  $('recorded-box').hidden = !info.ok;
  const un = $('recorded-unusable');
  un.hidden = info.ok || info.reason === 'no timestamps';
  if (!un.hidden) un.textContent = `This file has timestamps, but they can't be used as a recorded run (${info.reason}).`;
  if (!info.ok) return;
  const n = gpx.points.length;
  const lat = gpx.points.reduce((a, p) => a + p.lat, 0) / n, lon = gpx.points.reduce((a, p) => a + p.lon, 0) / n;
  rec.tzPromise = getTimezone(lat, lon)
    .then(tz => { rec.tz = tz; return tz; })
    .catch(() => { rec.tzError = true; return null; })
    .finally(() => { if (input.rec === rec) updateRecordedSummary(); });
  updateRecordedSummary();
}
function updateRecordedSummary() {
  const r = input.rec, i = r.info;
  const el = `${formatDuration(i.elapsedSec, { forceHours: true })} elapsed`;
  let text;
  if (r.tz) {
    const d = new Date(`${utcToLocal(i.startMs, r.tz)}:00`);
    text = `Recorded ${d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}, started ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })} local · ${el}`;
  } else if (r.tzError) {
    text = `Recorded run · ${el}. The local start time couldn't be looked up, so this option is unavailable right now.`;
  } else {
    text = `Recorded run · ${el} · looking up the local start time…`;
  }
  $('recorded-summary').textContent = text;
  $('use-recorded').disabled = r.tzError;
}
// Finish time taken from the recording: elapsed, or moving time when watch pauses are removed
const recordedFinishSec = r => r.info.elapsedSec - (r.removePauses ? r.info.pausedSec : 0);
const pauseCount = n => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
async function setRecordedOn(on) {
  const r = input.rec;
  if (!r?.info.ok) return;
  if (on) {
    const tz = r.tz ?? await r.tzPromise;
    if (!tz) { $('use-recorded').checked = false; return; }
    r.prev = { mode, date: $('race-date').value, time: $('start-time').value, goal: $('goal-time').value };
    r.on = true;
    setMode('evaluate');
    const local = utcToLocal(r.info.startMs, tz);
    $('race-date').value = local.slice(0, 10);
    $('start-time').value = local.slice(11, 16);
    $('goal-time').value = formatDuration(Math.round(recordedFinishSec(r)), { forceHours: true });
  } else {
    r.on = false;
    if (r.prev) {
      $('race-date').value = r.prev.date;
      $('start-time').value = r.prev.time;
      $('goal-time').value = r.prev.goal;
      setMode(r.prev.mode);
    }
  }
  $('use-recorded').checked = on;
  // Watch pauses: the option appears only for a recording that has them
  const n = r.info.pauses.length;
  $('pause-row').hidden = !(on && n);
  if (n) $('pause-summary').textContent = `Your watch was paused ${pauseCount(n)} (${formatDuration(r.info.pausedSec)} in total). Switch on to use moving time for the finish and splits.`;
  LOCKABLE.forEach(id => { $(id).readOnly = on; $(id).removeAttribute('aria-invalid'); });
  $('mode').querySelector('[data-mode="plan"]').disabled = on;
  if (isTouch()) setGoalParts($('goal-time').value);
  hideFormError();
  updateInputHints();
}
$('use-recorded').addEventListener('change', e => setRecordedOn(e.target.checked));
$('remove-pauses').addEventListener('change', e => {
  const r = input.rec;
  if (!r?.on) return;
  r.removePauses = e.target.checked;
  $('goal-time').value = formatDuration(Math.round(recordedFinishSec(r)), { forceHours: true });
  if (isTouch()) setGoalParts($('goal-time').value);
  updateInputHints();
});
$('race-name-input').addEventListener('input', () => { input.nameAuto = false; });

function drawSpark(pts, coverage) {
  const svg = $('dz-spark');
  if (coverage < 0.9) { svg.innerHTML = ''; svg.hidden = true; return; }
  svg.hidden = false;
  const step = Math.max(1, Math.floor(pts.length / 300));
  const s = pts.filter((p, i) => i % step === 0 && Number.isFinite(p.ele));
  const lo = Math.min(...s.map(p => p.ele)), hi = Math.max(...s.map(p => p.ele));
  const total = pts[pts.length - 1].d, span = Math.max(hi - lo, 10);
  const xy = p => `${(p.d / total * 300).toFixed(1)},${(46 - (p.ele - lo) / span * 42).toFixed(1)}`;
  const line = s.map((p, i) => `${i ? 'L' : 'M'}${xy(p)}`).join('');
  svg.innerHTML = `<path class="area" d="${line}L300,48L0,48Z"/><path class="line" d="${line}"/>`;
}

function updateInputHints() {
  const p = input.preview;
  if (p) {
    const dist = `${(p.distance / unitM(units)).toFixed(2)} ${units}`;
    const ele = p.eleCoverage >= 0.9 ? 'elevation from file' : 'no elevation in file, so it will be looked up';
    $('dz-stats').textContent = `${dist} · ${p.points.toLocaleString()} points · ${ele}`;
  }
  const goal = parseDuration($('goal-time').value);
  const hint = $('goal-hint');
  if (input.rec?.on) {
    hint.textContent = input.rec.removePauses
      ? `From your recording: moving time, with ${formatDuration(input.rec.info.pausedSec)} of watch pauses removed.`
      : 'From your recording: elapsed time from first to last point, including any stops.';
    hint.classList.add('ok');
  } else if (goal > 0 && p) {
    hint.textContent = MODE_TEXT[mode].hintAvg(formatPaceSec(goal / p.distance * unitM(units), units));
    hint.classList.add('ok');
  } else {
    const h = MODE_TEXT[mode].hint;
    hint.textContent = isTouch() ? h[0].toUpperCase() + h.slice(1) : `h:mm:ss, ${h}`;
    hint.classList.remove('ok');
  }
}
$('goal-time').addEventListener('input', () => { $('goal-time').removeAttribute('aria-invalid'); updateInputHints(); });
$('goal-time').addEventListener('blur', () => {
  const v = $('goal-time').value.trim();
  if (v && !(parseDuration(v) > 0)) $('goal-time').setAttribute('aria-invalid', 'true');
});

// ---------- touch devices (phones/tablets) vs mouse devices ----------
// Touch: no file-type filter (iOS greys out .gpx files; contents are checked after choosing instead)
// and three number boxes for the goal time (phone number pads have no colon).
// Mouse: .gpx filter on the file picker and one h:mm:ss box.
const touchQuery = window.matchMedia('(pointer: coarse)');
const isTouch = () => touchQuery.matches;
const GOAL_PARTS = ['goal-h', 'goal-m', 'goal-s'];

function applyDeviceMode() {
  const touch = isTouch();
  if (touch) $('gpx-file').removeAttribute('accept');
  else $('gpx-file').setAttribute('accept', '.gpx,application/gpx+xml');
  $('goal-time').hidden = touch;
  $('goal-split').hidden = !touch;
  $('goal-label').htmlFor = touch ? 'goal-h' : 'goal-time';
  if (touch) setGoalParts($('goal-time').value);
  updateInputHints();
}

// Split boxes → the canonical h:mm:ss value in #goal-time
function syncGoalFromParts() {
  const [h, m, sec] = GOAL_PARTS.map(id => $(id).value.trim());
  $('goal-time').value = (h || m || sec)
    ? `${Number(h || 0)}:${String(Number(m || 0)).padStart(2, '0')}:${String(Number(sec || 0)).padStart(2, '0')}`
    : '';
}
function setGoalParts(value) {
  const sec = parseDuration(value);
  if (!(sec > 0)) { GOAL_PARTS.forEach(id => { $(id).value = ''; }); return; }
  $('goal-h').value = String(Math.floor(sec / 3600));
  $('goal-m').value = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
  $('goal-s').value = String(Math.round(sec % 60)).padStart(2, '0');
}
// Minutes and seconds must be 0–59; returns false (and marks the box) if not
function goalPartsValid() {
  let ok = true;
  for (const id of ['goal-m', 'goal-s']) {
    const v = $(id).value.trim();
    const bad = v !== '' && Number(v) > 59;
    if (bad) $(id).setAttribute('aria-invalid', 'true'); else $(id).removeAttribute('aria-invalid');
    if (bad) ok = false;
  }
  return ok;
}
GOAL_PARTS.forEach((id, i) => {
  const el = $(id);
  el.addEventListener('input', () => {
    el.value = el.value.replace(/\D/g, '').slice(0, 2);   // digits only
    el.removeAttribute('aria-invalid');
    syncGoalFromParts();
    $('goal-time').removeAttribute('aria-invalid');
    updateInputHints();
    // Move on once a box is full
    if (el.value.length === 2 && i < GOAL_PARTS.length - 1) $(GOAL_PARTS[i + 1]).focus();
  });
  el.addEventListener('blur', goalPartsValid);
  el.addEventListener('focus', () => el.select());
});
touchQuery.addEventListener('change', applyDeviceMode);

// ---------- plan / evaluate mode switch ----------
function applyMode() {
  const t = MODE_TEXT[mode];
  $('mode').querySelectorAll('button').forEach(b => {
    const on = b.dataset.mode === mode;
    b.setAttribute('aria-checked', String(on));
    b.tabIndex = on ? 0 : -1;
  });
  $('input-title').textContent = t.title;
  $('intro-text').textContent = t.intro;
  $('step3-title').textContent = t.step3;
  $('goal-label').textContent = t.timeLabel;
  $('submit').textContent = t.submit;
  $('progress-model').textContent = t.progressModel;
  updateInputHints();
}
function setMode(m) {
  if (m === mode) return;
  if (m === 'plan' && input.rec?.on) return; // a recorded run is always an evaluation
  mode = m;
  save('mode', m);
  hideFormError();
  applyMode();
}
$('mode').addEventListener('click', e => { const b = e.target.closest('button'); if (b) setMode(b.dataset.mode); });
$('mode').addEventListener('keydown', e => {
  if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
  e.preventDefault();
  const next = mode === 'plan' ? 'evaluate' : 'plan';
  setMode(next);
  $('mode').querySelector(`[data-mode="${next}"]`).focus();
});

// Restore last-used inputs (convenience only)
(function restoreInputs() {
  const last = load('inputs', {}) || {};
  if (last.date) $('race-date').value = last.date;
  if (last.time) $('start-time').value = last.time;
  if (last.goal) $('goal-time').value = last.goal;
  applyDeviceMode();
  applyMode();
})();

function showFormError(msg) { const el = $('form-error'); el.textContent = msg; el.hidden = false; }
function hideFormError() { $('form-error').hidden = true; }

function setProgress(step) {
  const steps = ['course', 'elevation', 'weather', 'model'];
  const idx = steps.indexOf(step);
  $('progress').querySelectorAll('li').forEach((li, i) => {
    li.classList.toggle('done', i < idx);
    li.classList.toggle('active', i === idx);
  });
}

// Plan: the entered time is the flat goal. Evaluate: solve for the flat time whose adjusted course
// time equals the entered time (re-solved whenever a factor is switched on or off).
function recompute() {
  const dist = S.course.distance;
  S.v0 = S.mode === 'evaluate' ? solveFlatSpeed(S.windows, S.enteredSec, S.toggles) : dist / S.enteredSec;
  S.goalSec = dist / S.v0;
  // Plan mode: the split strategy tilts the flat effort along the course (0 = even)
  const base = S.mode === 'plan' && S.tilt ? tiltedSpeeds(S.windows, S.v0, S.tilt / 100) : S.v0;
  S.result = computeAll(S.windows, base, S.toggles);
  S.rec = S.recorded ? analyseRecording(S.windows, S.recPoints, S.toggles) : null;
  applyPlanEdits();
}

// Edited effort splits (plan and evaluate, not recorded runs). S.effort is the flat, ideal-conditions
// effort profile (the goal or solved pace, with any edited splits); S.plan is the course plan run from it.
function applyPlanEdits() {
  S.effort = effortRun(S.windows, S.result.runs.base, S.edits);
  S.plan = adjustedRun(S.windows, S.result.runs.total, S.edits, S.toggles);
}
const editable = () => S && !S.recorded;

// Factor strengths (see STRENGTH in adjust.js). Kept between calculations, reset on page load.
let strength = defaultStrength();

$('input-form').addEventListener('submit', async e => {
  e.preventDefault();
  hideFormError();
  const date = $('race-date').value, time = $('start-time').value;
  const goalSec = parseDuration($('goal-time').value);
  const problems = [];
  if (!input.gpxText) problems.push('add a GPX course');
  if (!date) problems.push('choose a race date');
  if (!time) problems.push('choose a start time');
  const partsOk = !isTouch() || goalPartsValid();
  if (!partsOk) problems.push('keep minutes and seconds between 0 and 59');
  else if (!(goalSec > 0)) {
    problems.push(`enter ${MODE_TEXT[mode].missing}${isTouch() ? ' (hours, minutes, seconds)' : ' like 3:15:00'}`);
    $('goal-time').setAttribute('aria-invalid', 'true');
    if (isTouch()) GOAL_PARTS.forEach(id => $(id).setAttribute('aria-invalid', 'true'));
  }
  if (problems.length) { showFormError(`Please ${problems.join(', ')}.`); return; }
  // Remember the inputs for next time, but not values taken from a recording
  if (!input.rec?.on) save('inputs', { date, time, goal: $('goal-time').value });

  const btn = $('submit');
  btn.disabled = true;
  $('progress').hidden = false;
  try {
    setProgress('course');
    await new Promise(r => setTimeout(r, 0));
    setProgress('elevation');
    const course = await buildCourse(input.gpxText);
    const prof = smoothElevation(course);
    const baseWindows = buildWindows(course.points, prof.ele);
    const hills = hillSegments(baseWindows);
    const startLocal = `${date}T${time}`;
    const runMode = mode;
    const recorded = !!input.rec?.on;
    setProgress('weather');
    const [weather, place] = await Promise.all([
      getRaceWeather({ lat: course.centroid.lat, lon: course.centroid.lon, startLocal, durationSec: goalSec }),
      reverseGeocode(course.points[0].lat, course.points[0].lon).catch(() => null)
    ]);
    setProgress('model');
    await new Promise(r => setTimeout(r, 0));
    // Hourly weather placement: plan → goal pace; evaluate → the entered time's average pace;
    // recorded run → the actual time you reached each stretch
    const t0 = course.points[0].t;
    const pace = recorded ? w => (course.points[Math.round((w.i0 + w.i1) / 2)].t - t0) / 1000 : course.distance / goalSec;
    const windows = attachWeather(baseWindows, pace, weather.hours, startLocal);
    // Removing watch pauses: the recording's clock skips the paused time (weather above keeps the real clock)
    const pauses = recorded ? input.rec.info.pauses : [];
    const removePauses = recorded && input.rec.removePauses && pauses.length > 0;
    const clock = removePauses ? movingClock(pauses) : null;
    const recPoints = clock ? course.points.map(p => ({ ...p, t: clock(p.t) })) : course.points;
    let gain = 0, loss = 0;
    windows.forEach(w => { const dz = w.ele1 - w.ele0; if (dz > 0) gain += dz; else loss -= dz; });
    S = {
      mode: runMode, recorded, pauses, removePauses, recPoints, course, prof, windows, hills, weather, place, startLocal, gain, loss,
      enteredSec: goalSec, edits: [], tilt: 0,
      name: $('race-name-input').value.trim() || course.name || input.fileName.replace(/\.gpx$/i, ''),
      toggles: { grade: true, wind: true, heat: true, strength },
      splitMode: units, layer: recorded ? 'effort' : 'total', selected: null, hovered: null, range: null
    };
    recompute();
    showResults();
  } catch (ex) {
    console.error(ex);
    showFormError(ex.message || 'Something went wrong while building the plan.');
  } finally {
    btn.disabled = false;
    $('progress').hidden = true;
  }
});

// ---------------------------------------------------------------- results view
function showResults() {
  $('input-view').hidden = true;
  $('results-view').hidden = false;
  window.scrollTo({ top: 0 });
  if (!map) initResultViews();
  $('layer-effort').hidden = !S.recorded;
  syncSeg('layer', 'l', S.layer, 'aria-checked');
  syncSeg('split-mode', 'm', S.splitMode, 'aria-checked');
  document.querySelectorAll('.factor').forEach(b => b.setAttribute('aria-pressed', String(S.toggles[b.dataset.f])));
  map.setTheme(currentTheme());
  renderResults();
  requestAnimationFrame(() => { map.invalidate(); map.fit(false); });
}

$('back').addEventListener('click', () => {
  hideTooltip();
  $('results-view').hidden = true;
  $('input-view').hidden = false;
  document.title = 'Race Pace Adjuster';
  window.scrollTo({ top: 0 });
});

function initResultViews() {
  map = new CourseMap($('map'), { onHover: (d, ev) => focusAt(d, ev), onLeave: clearFocus });
  profile = new ProfileChart($('profile'), {
    onHover: (d, ev) => focusAt(d, ev), onLeave: clearFocus,
    onSelect: (d0, d1, done) => selectRange({ d0, d1 }, done),
    onSelectClear: () => { if (S?.range) { selectRange(null, true); map.fit(); } }
  });
  $('range-panel').addEventListener('click', e => { if (e.target.closest('.rp-close')) { selectRange(null, true); map.fit(); } });
  splitChart = new SplitChart($('split-chart'), {
    onHover: (i, ev) => hoverSplit(i, ev, 'chart'),
    onLeave: () => hoverSplit(null),
    onSelect: i => selectSplit(i)
  });
  const tbl = $('split-table');
  tbl.addEventListener('pointerover', e => { const tr = e.target.closest('tr[data-i]'); if (tr) hoverSplit(Number(tr.dataset.i), e, 'table'); });
  tbl.addEventListener('pointerleave', e => { if (e.pointerType !== 'touch') hoverSplit(null); });
  tbl.addEventListener('click', e => {
    const reset = e.target.closest('.split-reset');
    if (reset) { editSplit(Number(reset.dataset.i), null); return; }
    if (e.target.closest('.split-input')) return;
    const tr = e.target.closest('tr[data-i]');
    if (tr) selectSplit(Number(tr.dataset.i));
  });
  // Split time inputs: Enter applies and moves to the next split, Escape restores, leaving applies
  tbl.addEventListener('keydown', e => {
    const inp = e.target.closest('.split-input');
    if (inp) {
      if (e.key === 'Enter') { e.preventDefault(); commitSplit(inp, true); }
      else if (e.key === 'Escape') { inp.value = inp.defaultValue; inp.removeAttribute('aria-invalid'); inp.blur(); }
      return;
    }
    if (e.target.closest('.split-reset')) return;
    const tr = e.target.closest('tr[data-i]');
    if (tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); selectSplit(Number(tr.dataset.i)); }
  });
  tbl.addEventListener('focusin', e => { const tr = e.target.closest('tr[data-i]'); if (tr) hoverSplit(Number(tr.dataset.i), null, 'table'); });
  tbl.addEventListener('focusout', () => hoverSplit(null));
  tbl.addEventListener('change', e => { const inp = e.target.closest('.split-input'); if (inp) commitSplit(inp, false); });
  tbl.addEventListener('input', e => e.target.closest('.split-input')?.removeAttribute('aria-invalid'));
  tbl.addEventListener('focus', e => { if (e.target.matches?.('.split-input')) e.target.select(); }, true);
  $('edits-reset').addEventListener('click', () => { if (!S) return; S.edits = []; refreshEdits(); });
}

function commitSplit(inp, advance) {
  const i = Number(inp.dataset.i);
  const txt = inp.value.trim();
  if (txt !== inp.defaultValue) {
    const sec = txt ? parseSplit(txt) : null;
    if (txt && !(sec > 0)) {
      inp.setAttribute('aria-invalid', 'true');
      inp.title = 'Use m:ss, like 5:50 (or digits only: 550).';
      return;
    }
    editSplit(i, sec);
  }
  if (advance) focusSplitInput(i + 1);
}
function focusSplitInput(i) {
  const next = $('split-table').querySelector(`.split-input[data-i="${i}"]`);
  if (next) next.focus(); else document.activeElement?.blur();
}
// paceSec: new effort pace (seconds per pace unit); null resets the split to the base effort
function editSplit(i, paceSec) {
  const r = S.rows.find(x => x.index === i);
  if (!r) return;
  const hadFocus = document.activeElement?.closest?.('#split-table');
  // Typing the base pace back in is the same as resetting
  const v = paceSec === null ? null : unitM(paceUnit()) / paceSec;
  const same = v !== null && Math.abs(paceSec - r.modelEffortSec) < 0.5;
  S.edits = addEdit(S.edits, r.d0, r.d1, same ? null : v);
  refreshEdits();
  if (hadFocus && (paceSec === null || same)) focusSplitInput(i);
}
function refreshEdits() {
  applyPlanEdits();
  renderSummary();
  renderLayer();
  renderSplits();
  renderWeather();
  renderMethod();
}

function syncSeg(id, attr, val, aria) {
  $(id).querySelectorAll('button').forEach(b => {
    const on = b.dataset[attr] === val;
    b.setAttribute(aria, String(on));
    b.tabIndex = on ? 0 : -1;
  });
}
function segRadio(id, attr, onPick) {
  const el = $(id);
  el.addEventListener('click', e => { const b = e.target.closest('button'); if (b) onPick(b.dataset[attr]); });
  el.addEventListener('keydown', e => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const btns = [...el.querySelectorAll('button')];
    const i = btns.indexOf(document.activeElement);
    if (i < 0) return;
    const next = btns[(i + (e.key === 'ArrowRight' ? 1 : btns.length - 1)) % btns.length];
    onPick(next.dataset[attr]);
    next.focus();
    e.preventDefault();
  });
}
segRadio('layer', 'l', l => { if (!S) return; S.layer = l; syncSeg('layer', 'l', l, 'aria-checked'); renderLayer(); renderSplits(); });
segRadio('split-mode', 'm', m => {
  if (!S) return;
  S.splitMode = m;
  S.selected = null;
  S.hovered = null;
  syncSeg('split-mode', 'm', m, 'aria-checked');
  if (m !== 'hill' && m !== units) setUnits(m, { fromSplitMode: true });
  else { renderLayer(); renderSplits(); }
  map.fit();
});
// Recomputing takes a few hundred ms (evaluate mode re-solves), so show the switch flip and a busy
// state first, then compute on the next frame. Clicks during an update are ignored.
let updating = false;
document.querySelectorAll('.factor').forEach(b => b.addEventListener('click', () => {
  if (!S || updating) return;
  const f = b.dataset.f;
  S.toggles[f] = !S.toggles[f];
  b.setAttribute('aria-pressed', String(S.toggles[f]));
  updating = true;
  $('results-view').classList.add('updating');
  $('results-view').setAttribute('aria-busy', 'true');
  setTimeout(() => {
    try { recompute(); renderResults(); }
    finally {
      updating = false;
      $('results-view').classList.remove('updating');
      $('results-view').removeAttribute('aria-busy');
    }
  }, 30);
}));
$('map-fit').addEventListener('click', () => { if (!S) return; S.selected = null; S.range = null; renderRange(); applyHighlightState(); map.fit(); });
$('map-expand').addEventListener('click', () => {
  const wrap = document.querySelector('.map-wrap');
  const tall = wrap.classList.toggle('tall');
  $('map-expand').setAttribute('aria-pressed', String(tall));
  $('map-expand').setAttribute('aria-label', tall ? 'Make the map shorter' : 'Make the map taller');
  setTimeout(() => { map.invalidate(); map.fit(); }, 280);
});
$('csv-btn').addEventListener('click', exportCsv);
window.addEventListener('scroll', hideTooltip, { passive: true });
// Touch: tapping anywhere outside the interactive views closes the tooltip and re-locks the map
document.addEventListener('pointerdown', e => {
  if (e.pointerType !== 'touch' || !S || !map) return;
  if (e.target.closest('#map')) return;
  if (!e.target.closest('#profile, #split-chart, #split-table')) clearFocus();
  map.lock();
}, { passive: true });

// ---------------------------------------------------------------- rendering
function renderResults() {
  renderHeader();
  renderSummary();
  renderLayer();
  renderSplits();
  renderWeather();
  renderMethod();
}

function deltasFor(layer) {
  const u = unitM(units);
  // Your effort: flat-equivalent pace of each stretch vs your overall flat equivalent (NaN = stopped)
  if (layer === 'effort') return S.windows.map((_, i) => u * (1 / S.rec.flatSpeeds[i] - 1 / S.v0));
  // Total: the plan against its own effort (edited effort splits included); single factors: vs the base effort
  if (layer === 'total') return S.windows.map((_, i) => u * (1 / S.plan.speeds[i] - 1 / S.effort.speeds[i]));
  const run = S.result.runs[layer];
  const base = S.result.runs.base;
  return S.windows.map((_, i) => u * (1 / run.speeds[i] - 1 / base.speeds[i]));
}

function renderHeader() {
  const { course, weather, place, startLocal, gain, loss } = S;
  $('race-title').textContent = S.name;
  $('race-mode').textContent = S.recorded ? 'Recorded run' : T().pill;
  const when = new Date(`${startLocal}:00`);
  const src = { forecast: 'Forecast weather', archive: 'Recorded weather', climatology: '3-year weather average' }[weather.source];
  const tz = (() => {
    try {
      return new Intl.DateTimeFormat('en-US', { timeZone: weather.timezone, timeZoneName: 'short' })
        .formatToParts(new Date(localToMs(startLocal) + 12 * 3600000)).find(p => p.type === 'timeZoneName')?.value;
    } catch { return null; }
  })();
  const items = [
    when.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }),
    `${when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })} ${tz ?? 'local'}`,
    place ?? `${course.centroid.lat.toFixed(3)}, ${course.centroid.lon.toFixed(3)}`,
    `${(course.distance / unitM(units)).toFixed(2)} ${units}`,
    `↑ ${Math.round(gain * eleScale(units))} ${eleUnit(units)}  ↓ ${Math.round(loss * eleScale(units))} ${eleUnit(units)}`,
    src
  ];
  if (S.pauses.length) items.push(S.removePauses ? `Moving time, ${formatDuration(pausedTotal())} of pauses removed` : `Includes ${formatDuration(pausedTotal())} of watch pauses`);
  $('race-meta').innerHTML = items.map(t => `<span>${esc(t)}</span>`).join('<span aria-hidden="true">·</span>');
  document.title = `${S.name} · Race Pace Adjuster`;
}

const pausedTotal = () => S.pauses.reduce((a, q) => a + q.sec, 0);
const pauseMarks = () => S.pauses.map(q => ({ d: q.d, label: `Paused ${formatDuration(q.sec)}` }));

function renderSummary() {
  const { goalSec, course, result, toggles } = S;
  const u = unitM(units), t = T();
  const courseSec = S.plan.total;
  // Plan: goal → adjusted course time. Evaluate: course time → flat, ideal equivalent.
  // Edited effort splits change both the effort total and the course time
  const effortSec = S.effort.total;
  const [left, right] = S.mode === 'evaluate' ? [courseSec, effortSec] : [effortSec, courseSec];
  const d = right - left;
  $('finish-left-k').textContent = t.leftK;
  $('finish-right-k').textContent = t.rightK;
  $('opp-title').textContent = t.oppTitle;
  $('factors-note').textContent = t.factorsNote;
  $('goal-time-out').textContent = formatDuration(left, { forceHours: true });
  $('goal-pace-out').textContent = `${formatPaceSec(left / course.distance * u, units)} average`;
  $('adj-time-out').textContent = formatDuration(right, { forceHours: true });
  $('adj-pace-out').innerHTML = `${esc(formatPaceSec(right / course.distance * u, units))} · <span class="delta ${deltaClass(d)}">${esc(formatDelta(d))}</span>`;

  for (const b of document.querySelectorAll('.factor')) {
    const f = b.dataset.f, sec = result.impact[f];
    const v = b.querySelector('.factor-val');
    v.textContent = formatDelta(sec);
    v.className = `factor-val ${toggles[f] ? deltaClass(sec) : ''}`;
    const per = sec / course.distance * u;
    b.querySelector('.factor-sub').textContent = `${per >= 0 ? '+' : '−'}${Math.abs(per).toFixed(1)} s/${units}${toggles[f] ? '' : ' · excluded'}${customFactor(f) ? ' · custom' : ''}`;
    b.setAttribute('aria-label', `${b.querySelector('.factor-name').textContent}: ${formatDelta(sec)}, ${toggles[f] ? 'included' : 'excluded'}. Click to ${toggles[f] ? 'exclude' : 'include'}.`);
  }
  renderEditNote();
  renderTune();
  const opp = pacingOpportunity(result.impact.total, goalSec);
  $('opp-mark').style.left = `${opp.score * 100}%`;
  const anyOn = toggles.grade || toggles.wind || toggles.heat;
  $('opp-label').textContent = anyOn ? opp.label : 'No adjustments';
  $('opp-gauge').setAttribute('aria-label', `${t.oppTitle}: ${anyOn ? opp.label : 'no adjustments included'}`);
  if (S.mode === 'evaluate') {
    $('opp-note').textContent = anyOn
      ? `The included conditions made this course ${Math.abs(opp.pct).toFixed(1)}% ${opp.pct >= 0 ? 'slower' : 'faster'} than a flat course in ideal weather.`
      : 'All factors are excluded, so the equivalent equals your time.';
  } else {
    $('opp-note').textContent = anyOn
      ? `The included conditions ${opp.pct >= 0 ? 'add' : 'take'} ${Math.abs(opp.pct).toFixed(1)}% ${opp.pct >= 0 ? 'to' : 'off'} your goal time.`
      : 'All adjustments are excluded, so the plan is your goal pace throughout.';
  }
}

function editSummary() {
  const n = S.edits.length;
  const courseDelta = S.plan.total - S.result.runs.total.total;
  const effortDelta = S.effort.total - S.goalSec;
  return { n, courseDelta, effortDelta, what: `${n} edited effort ${n === 1 ? 'split' : 'splits'}` };
}
function renderEditNote() {
  const el = $('edit-note');
  const { n, courseDelta, effortDelta, what } = editSummary();
  el.hidden = !n;
  if (!n) return;
  const was = formatDuration(S.goalSec, { forceHours: true });
  el.textContent = S.mode === 'evaluate'
    ? `Includes ${what}: the flat equivalent moves ${formatDelta(effortDelta)} from ${was} and the time on this course ${formatDelta(courseDelta)} from ${formatDuration(S.enteredSec, { forceHours: true })}.`
    : `Includes ${what}: the goal effort moves ${formatDelta(effortDelta)} from ${was} and the adjusted finish ${formatDelta(courseDelta)}.`;
}

// Map colours, legend, profile and notes for the current layer
function renderLayer() {
  drawMapRoute();
  const deltas = deltasFor(S.layer);
  const hill = S.splitMode === 'hill';
  profile.set({
    windows: S.windows, deltas, eleScale: eleScale(units), eleUnit: eleUnit(units), unitM: unitM(units), unitLabel: units,
    bands: hill ? S.hills : null,
    // Hill-segment mode: one bar per segment, its average pace change (length-weighted over its stretches)
    segments: hill ? S.hills.map(h => ({ d0: h.d0, d1: h.d1, delta: meanDelta(deltas, h.d0, h.d1) })) : null,
    pauses: pauseMarks()
  });
  const per = hill ? 'hill segment' : '100 m stretch';
  const notes = {
    total: S.mode === 'evaluate'
      ? `Bars show how an even effort runs slower (red) or faster (blue) than your flat-equivalent pace on each ${per}.`
      : `Bars show how each ${per} of your plan differs from your effort pace, with all included adjustments.`,
    grade: `Bars show the effect of the grade alone. No descent gets more benefit than a ${Math.round(DOWNHILL_CAP_GRADE * 100).toString().replace('-', '−')}% one.`,
    wind: (() => {
      const hw = S.windows.map(headwindComponent);
      const head = hw.filter(x => x > 0.3).length / hw.length, tail = hw.filter(x => x < -0.3).length / hw.length;
      return `Bars show the effect of wind alone: ${Math.round(head * 100)}% of the course is into a headwind and ${Math.round(tail * 100)}% has a tailwind.`;
    })(),
    heat: 'Bars show the effect of temperature and humidity alone, stepping hour by hour from the start.',
    effort: `Bars show your flat-equivalent pace on each ${hill ? per : 'stretch'} against your overall flat equivalent: blue where you pushed harder than average, red where you eased off. Stops are left out.`
  };
  const excluded = S.layer in S.toggles && !S.toggles[S.layer] ? ` ${LAYER_NAMES[S.layer]} is currently excluded from your ${S.mode === 'evaluate' ? 'equivalent' : 'plan'}.` : '';
  $('profile-note').textContent = `${LAYER_NAMES[S.layer]} · ${isTouch() ? 'tap to explore · press and hold, then drag to select' : 'hover or use ← → to explore · drag to select'}`;
  $('profile-sub').textContent = `${notes[S.layer]}${excluded}${hill ? ' Shaded bands mark the hill segments.' : ''}`;
  applyHighlightState();
  renderRange();
}

// Length-weighted mean of per-window values over [d0, d1] (skipping NaN, e.g. stops)
function meanDelta(values, d0, d1) {
  let num = 0, den = 0;
  S.windows.forEach((w, i) => {
    const len = Math.min(w.d1, d1) - Math.max(w.d0, d0);
    if (len > 0 && Number.isFinite(values[i])) { num += values[i] * len; den += len; }
  });
  return den > 0 ? num / den : NaN;
}

// ---------------------------------------------------------------- drag-selected stretch
// range: { d0, d1 } or null. A selection replaces any selected split; done = released (zoom the map).
function selectRange(range, done) {
  if (!S) return;
  S.range = range;
  if (range) S.selected = null;
  applyHighlightState();
  renderRange();
  if (range && done) map.zoomTo(range.d0, range.d1);
}

function eleAt(d) {
  const w = S.windows[windowAt(d)];
  const t = Math.max(0, Math.min(1, (d - w.d0) / w.length));
  return w.ele0 + (w.ele1 - w.ele0) * t;
}

function renderRange() {
  const el = $('range-panel');
  if (!S?.range) { el.hidden = true; el.innerHTML = ''; return; }
  const { d0, d1 } = S.range, len = d1 - d0, u = unitM(units);
  const span = at => at(d1) - at(d0);
  const runSpan = run => span(d => timeAt(S.windows, run.cum, d));
  const pace = sec => formatPaceSec(sec / len * u, units);
  const delta = sec => `<span class="d ${deltaClass(sec)}">${esc(formatDelta(sec / len * u))}</span>`;
  // Elevation: through every window boundary inside the stretch
  const eles = [d0, ...S.windows.filter(w => w.d1 > d0 && w.d1 < d1).map(w => w.d1), d1].map(eleAt);
  let gain = 0, loss = 0;
  eles.slice(1).forEach((e, i) => { const dz = e - eles[i]; if (dz > 0) gain += dz; else loss -= dz; });
  const grade = (eles[eles.length - 1] - eles[0]) / len;
  const es = eleScale(units), eu = eleUnit(units);
  // Each factor alone over this stretch, as in the factor cards
  const base = runSpan(S.result.runs.base);
  const factor = f => {
    const sec = runSpan(S.result.runs[f]) - base;
    return `<span class="${S.toggles[f] ? deltaClass(sec) : ''}">${esc(formatDelta(sec))}</span>${S.toggles[f] ? '' : ' <span class="off">off</span>'}`;
  };
  const stat = (k, v) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`;
  let main;
  if (S.recorded) {
    const yours = span(d => timeAt(S.windows, S.rec.cum, d));
    const f = flatOver(d0, d1);
    main = stat('Your time', esc(formatDuration(yours))) + stat(`Your pace`, esc(pace(yours)))
      + stat('Flat equiv.', f.len > 0 ? esc(formatPaceSec(f.time / f.len * u, units)) : '—');
  } else {
    const plan = span(d => S.plan.timeAt(d)), eff = span(d => S.effort.timeAt(d));
    main = stat(S.mode === 'evaluate' ? 'Even-effort time' : 'Plan time', esc(formatDuration(plan)))
      + stat(T().paceWord, `${esc(pace(plan))}${delta(plan - eff)}`)
      + stat('Effort pace', esc(pace(eff)));
  }
  el.innerHTML = `<div class="rp-head">
      <span class="rp-title">Selected stretch<span class="kind">${esc((d0 / u).toFixed(2))}–${esc((d1 / u).toFixed(2))} ${units} · ${esc((len / u).toFixed(2))} ${units}</span></span>
      <button type="button" class="rp-close" aria-label="Clear the selected stretch" title="Clear selection"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button>
    </div>
    <dl class="rp-grid">
      ${main}
      ${stat('Elevation', `↑ ${Math.round(gain * es)} ${eu} ↓ ${Math.round(loss * es)} ${eu}`)}
      ${stat('Average grade', `${grade >= 0 ? '+' : '−'}${Math.abs(grade * 100).toFixed(1)}%`)}
      ${stat('Grade effect', factor('grade'))}
      ${stat('Wind effect', factor('wind'))}
      ${stat('Heat effect', factor('heat'))}
    </dl>`;
  el.hidden = false;
}

function drawMapRoute() {
  const deltas = deltasFor(S.layer);
  // Map colours saturate at the 95th percentile so a few extreme stretches don't wash out the rest
  // (the profile chart below stays uncapped)
  const abs = deltas.map(Math.abs).filter(Number.isFinite).sort((a, b) => a - b);
  const p95 = abs[Math.floor(0.95 * (abs.length - 1))] ?? 0;
  const maxAbs = Math.max(3, p95);
  const clipped = abs[abs.length - 1] > maxAbs + 0.5;
  const pal = divergingPalette();
  map.setRoute(S.course, S.windows, deltas.map(v => divergingColor(v, maxAbs, pal)));
  map.setDistanceMarkers(unitM(units), units);
  map.setPauseMarkers(pauseMarks());
  const r = `${Math.round(maxAbs)}${clipped ? '+' : ''}`;
  $('map-legend').innerHTML = `<div><strong>${esc(LAYER_NAMES[S.layer])}</strong> · pace change, s/${units}</div>
    <div class="bar" style="background:linear-gradient(90deg, ${pal.fast}, ${pal.zero} 50%, ${pal.slow})"></div>
    <div class="ticks"><span>${r} faster</span><span>0</span><span>${r} slower</span></div>`;
}

// ---------------------------------------------------------------- splits
function splitRunRows(layer) {
  const run = layer === 'total' ? S.plan : S.result.runs[layer];
  if (layer === 'total') return makeSplits(S.windows, run, S.effort, splitBoundaries(S.splitMode, S.windows, S.hills));
  return makeSplits(S.windows, run, S.result.runs.base, splitBoundaries(S.splitMode, S.windows, S.hills));
}
function paceUnit() { return S.splitMode === 'hill' ? units : S.splitMode; }

// Recorded runs: flat-equivalent time over moving stretches whose midpoint lies in [d0, d1)
function flatOver(d0, d1) {
  let len = 0, time = 0;
  S.windows.forEach((w, i) => {
    const m = (w.d0 + w.d1) / 2, v = S.rec.flatSpeeds[i];
    if (m >= d0 && m < d1 && Number.isFinite(v)) { len += w.length; time += w.length / v; }
  });
  return { len, time };
}
function recordedRun() { return { cum: S.rec.cum, total: S.rec.total }; }

function buildSplitRows() {
  const { course, windows, hills, splitMode, result, goalSec } = S;
  const pu = paceUnit(), u = unitM(pu);
  // Recorded: your actual splits, ± against an even effort. Otherwise: the model's even-effort splits.
  const actual = S.recorded ? recordedRun() : S.plan;
  // Plan/evaluate: ± against each split's effort (so it shows the course effect)
  const ref = S.recorded ? result.runs.total : S.effort;
  const rows = makeSplits(windows, actual, ref, splitBoundaries(splitMode, windows, hills));
  // Each split's unedited effort (even, or tilted by the split strategy), for reset and the edit hint
  const baseRows = makeSplits(windows, result.runs.base, result.runs.base, splitBoundaries(splitMode, windows, hills));
  const flatPace = (d0, d1) => { const f = flatOver(d0, d1); return f.len > 0 ? formatDuration(f.time / f.len * u) : '—'; };
  const out = [];
  const half = course.distance / 2;
  let halfDone = splitMode === 'hill' || course.distance < 30000;
  rows.forEach((r, i) => {
    let label, sub = null, kind = null;
    if (splitMode === 'hill') {
      const h = hills[i];
      label = `${(h.d0 / unitM(units)).toFixed(1)}–${(h.d1 / unitM(units)).toFixed(1)} ${units}`;
      sub = `${h.label} ${h.grade >= 0 ? '+' : '−'}${Math.abs(h.grade * 100).toFixed(1)}% · ${(h.length / unitM(units)).toFixed(2)} ${units}`;
      kind = h.kind;
    } else {
      const x = r.d1 / u;
      label = `${Math.abs(x - Math.round(x)) < 1e-6 ? Math.round(x) : x.toFixed(2)} ${pu}`;
    }
    const pd = splitPaceDelta(r, pu);
    const edited = !S.recorded && !!findEdit(S.edits, r.d0, r.d1);
    out.push({
      index: i, label, sub, kind, d0: r.d0, d1: r.d1, edited,
      modelEffort: formatDuration(baseRows[i].time / r.length * u), modelEffortSec: baseRows[i].time / r.length * u,
      effort: formatDuration(r.baseTime / r.length * u),
      time: formatDuration(r.time), pace: formatDuration(splitPace(r, pu)), paceDelta: formatDelta(pd), paceDeltaSec: pd,
      cum: formatDuration(r.cum, { forceHours: true }), cumDelta: formatDelta(r.cumDelta), cumDeltaSec: r.cumDelta,
      extra: S.recorded ? flatPace(r.d0, r.d1) : null,
      raw: r
    });
    if (!halfDone && r.d1 >= half - 1) {
      halfDone = true;
      const th = runTimeAt(windows, actual, half), bh = runTimeAt(windows, ref, half);
      out.push({ summary: true, label: 'Half', time: '', effort: formatDuration(bh / half * u), pace: formatDuration(th / half * u), paceDelta: formatDelta((th - bh) / half * u), paceDeltaSec: (th - bh) / half * u, cum: formatDuration(th, { forceHours: true }), cumDelta: formatDelta(th - bh), cumDeltaSec: th - bh, extra: S.recorded ? flatPace(0, half) : null });
    }
  });
  const tot = actual.total, dt = tot - ref.total;
  out.push({ summary: true, label: 'Finish', time: '', effort: formatDuration(ref.total / course.distance * u), pace: formatDuration(tot / course.distance * u), paceDelta: formatDelta(dt / course.distance * u), paceDeltaSec: dt / course.distance * u, cum: formatDuration(tot, { forceHours: true }), cumDelta: formatDelta(dt), cumDeltaSec: dt, extra: S.recorded ? flatPace(0, Infinity) : null });
  return out;
}

// ---------- factor strength sliders
const TUNE_NAMES = { up: 'uphill', down: 'downhill', wind: 'wind exposure', heat: 'heat' };
const FACTOR_STRENGTHS = { grade: ['up', 'down'], wind: ['wind'], heat: ['heat'] };
const isCustom = k => strength[k] !== STRENGTH[k].def;
const customFactor = f => FACTOR_STRENGTHS[f].some(isCustom);
const tuneText = k => `${strength[k]}%${isCustom(k) ? '' : ' (standard)'}`;
const tuneInputs = [...document.querySelectorAll('#tune input[type=range]')];
for (const el of tuneInputs) {
  const { min, max, step } = STRENGTH[el.dataset.k];
  Object.assign(el, { min, max, step });
  el.addEventListener('input', () => setStrength({ ...strength, [el.dataset.k]: Number(el.value) }));
}
$('tune-reset').addEventListener('click', () => setStrength(defaultStrength()));
let tuneTimer = 0;
function setStrength(next) {
  strength = next;
  renderTune();
  if (!S) return;
  S.toggles.strength = strength;
  // Evaluate mode re-solves, which is slower than a frame: wait for a short gap in the dragging
  clearTimeout(tuneTimer);
  tuneTimer = setTimeout(() => { recompute(); renderResults(); }, 60);
}
function renderTune() {
  const custom = isCustomStrength(strength);
  for (const el of tuneInputs) {
    const k = el.dataset.k;
    el.value = String(strength[k]);
    $(`tune-${k}-out`).textContent = tuneText(k);
    el.setAttribute('aria-valuetext', k === 'wind' ? `${strength[k]}% of the forecast wind` : `${strength[k]}% of the standard effect`);
  }
  $('tune-pill').hidden = !custom;
  $('tune-reset').disabled = !custom;
  $('tune-note').hidden = !custom;
  $('tune-note').textContent = custom ? `Uses custom adjustment settings: ${Object.keys(STRENGTH).filter(isCustom).map(k => `${TUNE_NAMES[k]} ${strength[k]}%`).join(', ')}.` : '';
}

// ---------- split strategy (plan mode)
let tiltFrame = 0;
function setTilt(value) {
  if (!S || S.mode !== 'plan') return;
  S.tilt = Math.abs(value) < 1e-9 ? 0 : value;
  $('tilt-range').value = String(S.tilt);
  cancelAnimationFrame(tiltFrame);
  // Recomputing takes a few ms; coalesce slider input to one update per frame
  tiltFrame = requestAnimationFrame(() => { recompute(); renderResults(); });
}
$('tilt-range').addEventListener('input', e => setTilt(Number(e.target.value)));
$('tilt-even').addEventListener('click', () => setTilt(0));

function renderTilt() {
  const box = $('tilt');
  box.hidden = S.mode !== 'plan';
  if (box.hidden) return;
  $('tilt-range').value = String(S.tilt);
  const half = S.course.distance / 2;
  const halves = run => { const h = run.timeAt(half); return [h, run.total - h]; };
  const [e1, e2] = halves(S.effort), [c1, c2] = halves(S.plan);
  const f = sec => formatDuration(sec, { forceHours: true });
  const kind = Math.abs(e2 - e1) < 0.5 ? 'even' : `${formatDelta(e2 - e1)}, ${e2 < e1 ? 'negative' : 'positive'} split`;
  $('tilt-out').textContent = `Effort halves ${f(e1)} / ${f(e2)} (${kind}) · on this course ${f(c1)} / ${f(c2)} (${formatDelta(c2 - c1)})`;
  $('tilt-range').setAttribute('aria-valuetext', S.tilt ? `${Math.abs(S.tilt)}% ${S.tilt < 0 ? 'negative' : 'positive'} split` : 'Even split');
}

function renderSplits() {
  renderTilt();
  S.rows = buildSplitRows();
  const splitRows = S.rows.filter(r => !r.summary);
  // Effort layer: seconds each split's flat-equivalent time differs from your overall flat equivalent
  S.layerRows = S.layer === 'effort'
    ? splitRows.map(r => { const f = flatOver(r.d0, r.d1); return { delta: f.time - f.len / S.v0 }; })
    : splitRunRows(S.layer);
  splitChart.set({
    values: S.layerRows.map(r => r.delta),
    labels: S.splitMode === 'hill' ? splitRows.map((_, i) => String(i + 1)) : splitRows.map(r => r.label.split(' ')[0]),
    active: S.hovered ?? S.selected
  });
  const desc = S.splitMode === 'hill' ? `${S.hills.length} terrain-based segments` : `${S.splitMode === 'mi' ? 'Mile' : 'Kilometre'} splits`;
  const lead = S.recorded
    ? 'Your actual splits from the recording; ± compares each with an even effort on this course, and Flat equiv. is what the split was worth on a flat course in ideal conditions. '
    : S.mode === 'evaluate' ? 'Estimated even-effort splits for your time. ' : '';
  const editHelp = !editable() ? ''
    : S.mode === 'evaluate'
      ? ' Effort is the flat, ideal-conditions pace behind each split. Type a new effort pace to see what that split would take on this course: the totals update and the other splits stay as they are.'
      : ' Effort is the flat, ideal-conditions pace behind each split. Type a new effort pace for a split to recalculate its adjusted time: the totals update and the other splits stay as they are.';
  $('splits-sub').textContent = `${lead}${desc}. Bars show time gained or lost per split (${LAYER_NAMES[S.layer].toLowerCase()}). Hover to see a split on the map and profile; click to zoom to it.${editHelp}`;
  const { n, courseDelta, effortDelta, what } = editSummary();
  $('edit-bar').hidden = !n;
  if (n) $('edit-bar-text').textContent = `${what} · effort ${formatDelta(effortDelta)} · course time ${formatDelta(courseDelta)}`;
  renderSplitTable($('split-table'), S.rows, { firstHeader: S.splitMode === 'hill' ? 'Segment' : 'Distance', unit: paceUnit(), extraHeader: S.recorded ? `Flat equiv. /${paceUnit()}` : null, effort: editable() });
  applyHighlightState();
}

function hoverSplit(i, ev, source) {
  if (!S) return;
  S.hovered = i;
  applyHighlightState();
  if (i === null || source !== 'chart' || !ev) { hideTooltip(); return; }
  const r = S.rows.find(x => x.index === i), lr = S.layerRows[i];
  const html = `<div class="tt-title">${esc(r.label)}</div>${r.sub ? `<div class="note">${esc(r.sub)}</div>` : ''}
    ${ttRow('Split', esc(r.time))}
    ${ttRow(`Pace /${paceUnit()}`, `${esc(r.pace)} (${esc(r.paceDelta)})`)}
    ${S.recorded ? ttRow(`Flat equiv. /${paceUnit()}`, esc(r.extra ?? '—')) : ''}
    ${S.layer === 'effort' ? ttRow('vs your average', esc(formatDelta(lr.delta)))
      : S.layer !== 'total' ? ttRow(`${LAYER_NAMES[S.layer]} alone`, esc(formatDelta(lr.delta)))
      : ttRow(S.recorded ? 'vs even effort' : T().vsWord, esc(formatDelta(r.raw.delta)))}
    ${ttRow('Elapsed', esc(r.cum))}`;
  showTooltip(html, ev.clientX, ev.clientY);
}

function selectSplit(i) {
  S.selected = S.selected === i ? null : i;
  if (S.range) { S.range = null; renderRange(); }
  applyHighlightState();
  if (S.selected !== null) {
    const r = S.rows.find(x => x.index === i);
    const rect = $('map').getBoundingClientRect();
    if (rect.bottom < 80 || rect.top > window.innerHeight - 80) document.querySelector('.course-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
    map.zoomTo(r.d0, r.d1);
  } else {
    map.fit();
  }
}

// One place decides what is highlighted: hover wins, otherwise the selection
function applyHighlightState() {
  if (!S || !map) return;
  const i = S.hovered ?? S.selected;
  const r = i === null || i === undefined ? null : S.rows?.find(x => x.index === i);
  const sel = r ?? S.range;
  if (sel) { map.highlight(sel.d0, sel.d1); profile.setRange(sel.d0, sel.d1); }
  else { map.clearHighlight(); profile.clearRange(); }
  $('split-table').querySelectorAll('tr[data-i]').forEach(tr => tr.classList.toggle('active', Number(tr.dataset.i) === i));
  if (splitChart.data && splitChart.data.active !== (i ?? null)) { splitChart.data.active = i ?? null; splitChart.render(); }
}

// ---------------------------------------------------------------- focus (map ↔ profile)
function windowAt(d) {
  const ws = S.windows;
  let lo = 0, hi = ws.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (ws[m].d1 < d) lo = m + 1; else hi = m; }
  return lo;
}

function focusAt(d, ev) {
  if (!S) return;
  map.focus(d);
  profile.setFocus(d);
  const k = windowAt(d), w = S.windows[k], u = unitM(units);
  const t = (d - w.d0) / w.length;
  const ele = (w.ele0 + (w.ele1 - w.ele0) * t) * eleScale(units);
  const plan = S.plan;
  const effortV = S.recorded ? S.v0 : S.effort.speeds[k];
  const planDelta = u * (1 / plan.speeds[k] - 1 / effortV);
  // Per-factor effects for this stretch alone (before the ±200 m plan smoothing)
  const raw = run => u * (1 / S.result.runs[run].rawSpeeds[k] - 1 / S.result.runs.base.rawSpeeds[k]);
  const ang = ((w.windAngle + 180) % 360) - 180;
  const windDesc = w.wx.windMs < 0.5 ? 'calm' : Math.abs(ang) <= 45 ? 'headwind' : Math.abs(ang) >= 135 ? 'tailwind' : 'crosswind';
  const windSpd = units === 'mi' ? `${(w.wx.windMs * 2.23694).toFixed(0)} mph` : `${(w.wx.windMs * 3.6).toFixed(0)} km/h`;
  const temp = units === 'mi' ? `${Math.round(w.wx.tempC * 9 / 5 + 32)}°F` : `${Math.round(w.wx.tempC)}°C`;
  const elapsed = S.recorded ? timeAt(S.windows, S.rec.cum, d) : plan.timeAt(d);
  const f = run => `<span class="${S.toggles[run] ? deltaClass(raw(run)) : ''}">${formatDelta(raw(run))}</span>${S.toggles[run] ? '' : ' · off'}`;
  const html = `<div class="tt-title">${(d / u).toFixed(2)} ${units} · ${formatDuration(elapsed, { forceHours: true })} elapsed</div>
    ${S.recorded ? (S.rec.stopped[k]
      ? ttRow('Your pace', 'stopped')
      : ttRow('Your pace', formatPaceSec(u / S.rec.smoothSpeeds[k], units)) + ttRow('Flat equiv.', `${formatPaceSec(u / S.rec.flatSpeeds[k], units)} <span class="${deltaClass(u * (1 / S.rec.flatSpeeds[k] - 1 / S.v0))}">(${formatDelta(u * (1 / S.rec.flatSpeeds[k] - 1 / S.v0))})</span>`)) : ''}
    ${S.recorded ? '' : ttRow('Effort pace', formatPaceSec(u / effortV, units))}
    ${ttRow(T().paceWord, `${formatPaceSec(u / plan.speeds[k], units)} <span class="${deltaClass(planDelta)}">(${formatDelta(planDelta)})</span>`)}
    <div class="tt-sep">This 100 m stretch</div>
    ${ttRow('Elevation', `${Math.round(ele)} ${eleUnit(units)} · ${w.grade >= 0 ? '+' : '−'}${Math.abs(w.grade * 100).toFixed(1)}%`)}
    ${ttRow('Weather', `${temp} · ${Math.round(w.wx.rh)}% RH`)}
    ${ttRow('Wind', `${windSpd}${windDesc === 'calm' ? ' · calm' : ` ${windDesc}`}`)}
    ${ttRow('Grade effect', f('grade'))}
    ${ttRow('Wind effect', f('wind'))}
    ${ttRow('Heat effect', f('heat'))}
    <div class="tt-foot">${T().paceWord} is smoothed over ±${PACE_SMOOTH_M} m</div>`;
  if (ev) showTooltip(html, ev.clientX, ev.clientY);
}
function clearFocus() {
  hideTooltip();
  map?.clearFocus();
  profile?.clearFocus();
}

// ---------------------------------------------------------------- weather strip
function renderWeather() {
  const w = S.weather;
  const labels = {
    forecast: 'Forecast from Open-Meteo',
    archive: 'Recorded conditions for the race date (Open-Meteo, ERA5 reanalysis)',
    climatology: `No forecast yet, so this is the average of ${w.years?.join(', ')} for the same date and hours`
  };
  $('wx-source').textContent = `${labels[w.source]}. Times in ${w.timezone}; highlighted hours are during your race.`;
  const t0 = localToMs(S.startLocal), t1 = t0 + S.plan.total * 1000;
  $('wx-strip').innerHTML = w.hours.map(h => {
    const t = localToMs(h.time);
    const inRace = t + 3600000 > t0 && t < t1;
    const temp = units === 'mi' ? `${Math.round(h.tempC * 9 / 5 + 32)}°F` : `${Math.round(h.tempC)}°C`;
    const spd = units === 'mi' ? `${(h.windMs * 2.23694).toFixed(0)} mph` : `${(h.windMs * 3.6).toFixed(0)} km/h`;
    const hour = new Date(t).getUTCHours();
    const label = `${((hour + 11) % 12) + 1} ${hour < 12 ? 'AM' : 'PM'}`;
    const tag = t <= t0 && t0 < t + 3600000 ? 'Start' : t <= t1 && t1 < t + 3600000 ? 'Finish' : '';
    // Arrow points the way the wind blows (from + 180°)
    return `<div class="wx-hour${inRace ? ' in-race' : ''}" title="Wind from ${compass(h.windFromDeg)} (${Math.round(h.windFromDeg)}°)">
      <span class="wx-time">${label}</span>
      <span class="wx-temp">${temp}</span>
      <span class="wx-rh">${Math.round(h.rh)}% RH</span>
      <svg class="wx-arrow" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" style="transform: rotate(${(h.windFromDeg + 180) % 360}deg)"><path d="M12 20V5m0 0-5 5m5-5 5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
      <span class="wx-wind">${spd} ${compass(h.windFromDeg)}</span>
      <span class="wx-tag">${tag || '&nbsp;'}</span>
    </div>`;
  }).join('');
}

// ---------------------------------------------------------------- method & notes
function renderMethod() {
  const { course, prof, windows, hills, result } = S;
  const eleSrc = course.elevationSource === 'gpx'
    ? `from the GPX file (${Math.round(course.gpxEleCoverage * 100)}% of points)`
    : 'from AWS Terrain Tiles (USGS 3DEP ~10 m in the US, ~30 m elsewhere), because the GPX has no elevation';
  $('method').innerHTML = `
    <p><b>Course.</b> Resampled every ${course.spacing.toFixed(0)} m. Elevation came ${eleSrc}.
      A spike filter replaced ${prof.spikesReplaced} points, then a Savitzky–Golay filter (${prof.windowM} m window) smoothed the profile${prof.windowM > 150 ? '. The wider window was used because the GPX elevation looked noisy' : ''}.</p>
    <p><b>Segments.</b> Paces are calculated on ${windows.length} stretches of about ${WINDOW_M} m, each with its own grade and heading.
      For the hill-segment view these are grouped into ${hills.length} segments, with hills found relative to this course's own terrain.</p>
    ${S.recorded ? `<p><b>Recorded run.</b> Your splits, the elapsed times and the "Your effort" view come from the file's timestamps, with GPS noise smoothed over ±${PACE_SMOOTH_M} m. Stretches slower than ${formatPaceSec(unitM(units) / STOP_SPEED, units)} count as stops: they stay in your elapsed time but are left out of the effort analysis. The headline equivalent still assumes an even effort, so it compares fairly with plan mode; the Flat equiv. column comes from how you actually paced it, so its average can differ from the headline by a few seconds per mile.</p>` : ''}
    ${S.mode === 'evaluate' ? `<p><b>Evaluate mode.</b> The app finds the flat, ideal-conditions time whose adjusted time on this course matches yours, assuming an even effort. The splits show how that even effort would have split on this course; compare them with your watch splits.</p>` : ''}
    ${S.edits.length ? `<p><b>Edited effort splits.</b> Each edited split's 100 m stretches are run through the models again at the effort pace you entered. Its adjusted time changes by the ratio of the new to the old adjusted speed, which keeps the ±${PACE_SMOOTH_M} m smoothing inside the split and leaves every other split exactly as it was. The hourly weather stays where the original ${S.mode === 'evaluate' ? 'evaluation' : 'plan'} placed it.</p>` : ''}
    ${S.mode === 'plan' && S.tilt ? `<p><b>Split strategy.</b> The flat effort pace changes steadily from start to finish (${S.tilt < 0 ? 'faster' : 'slower'} at the end), averaging exactly your goal pace, so the goal time is unchanged. The second half's effort is ${Math.abs(S.tilt)}% of the goal time ${S.tilt < 0 ? 'faster' : 'slower'} than the first. The hourly weather is still placed at your average goal pace.</p>` : ''}
    ${isCustomStrength(strength) ? `<p><b>Custom settings.</b> Uphill ${strength.up}%, downhill ${strength.down}% and heat ${strength.heat}% of the standard effect; ${strength.wind}% of the forecast wind reaches the runner (standard ${STRENGTH.wind.def}%). Each slider is limited to what the research supports: the spread in Minetti's measurements for hills, city to open-road shelter for wind, and the uncertainty in the average effect at 70–80°F for heat.</p>` : ''}
    <p><b>Adjustments</b> are applied in the order grade → wind → heat, each keeping the effort of the flat-ground pace in calm, cool air.
      Grade uses Minetti (2002) and the Black et al. (2018) running-cost data, with no descent given more benefit than a ${Math.round(DOWNHILL_CAP_GRADE * 100).toString().replace('-', '−')}% one; past about −29% the measured benefit is smaller than that, and is used as is.
      Wind uses an aerodynamic drag model, with wind measured at 10 m and scaled to chest height (${isCustom('wind') ? `${strength.wind}% of the forecast` : `α = ${WIND_ALPHA}`}), for a ${RUNNER_KG} kg runner.
      Heat uses a temperature and humidity model fit to marathon results (Mantzios et al. 2022); applying it hour by hour is an approximation.
      Each hour's weather is assigned using ${S.recorded ? 'the times in your recording' : `elapsed time at your ${S.mode === 'evaluate' ? 'actual average' : 'goal'} pace`}. The pace plan is then smoothed over ±${PACE_SMOOTH_M} m, which leaves the finish time unchanged.</p>
    <p><b>Credits.</b> Models adapted from John J. Davis's <a href="https://apps.runningwritings.com/" target="_blank" rel="noopener">Running Writings</a> calculators (MIT license).
      Weather by <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo.com</a> (CC BY 4.0). Map tiles © OpenStreetMap contributors${BASEMAP_PROVIDER === 'carto' ? ', © CARTO' : ''}. Elevation: Mapzen / AWS Terrain Tiles. Place names: Nominatim.</p>`;
  const notes = [...result.warnings];
  if (S.recorded && S.rec.stoppedCount) {
    notes.unshift(`Your recording includes ${S.rec.stoppedCount} stopped or very slow ${S.rec.stoppedCount === 1 ? 'stretch' : 'stretches'} (${formatDuration(S.rec.stoppedSec)} in total). That time counts toward your elapsed time but is left out of the effort analysis.`);
  }
  if (S.pauses.length) {
    const what = `Your watch was paused ${pauseCount(S.pauses.length)} (${formatDuration(pausedTotal())} in total, marked on the map and profile).`;
    notes.unshift(S.removePauses
      ? `${what} That time is removed: the finish time, splits and effort use moving time. The weather is still placed by the actual clock time.`
      : `${what} That time is included in your finish time and splits. To leave it out, go back to the inputs and switch on "Remove paused time".`);
  }
  $('warnings').innerHTML = notes.map(w => `<li>${esc(w)}</li>`).join('');
  $('warnings').hidden = !notes.length;
}

// ---------------------------------------------------------------- CSV
function exportCsv() {
  if (!S) return;
  const pu = paceUnit();
  const vs = S.recorded ? 'vs even effort' : T().csvVs;
  const eff = !S.recorded, edits = S.edits.length > 0;
  const header = [S.splitMode === 'hill' ? 'Segment' : 'Distance', 'Detail', `From (${units})`, `To (${units})`, ...(eff ? [`Effort /${pu}`] : []), ...(edits ? ['Effort edited'] : []), 'Split time', `Pace /${pu}`, `Pace ${vs}`, ...(S.recorded ? [`Flat equiv. /${pu}`] : []), 'Elapsed', `Elapsed ${vs}`];
  const ascii = s => (s ?? '').replace(/−/g, '-').replace(/–/g, '-');
  const rows = S.rows.map(r => [
    ascii(r.label), ascii(r.sub), r.summary ? '' : (r.d0 / unitM(units)).toFixed(2), r.summary ? '' : (r.d1 / unitM(units)).toFixed(2),
    ...(eff ? [r.effort ?? ''] : []), ...(edits ? [r.edited ? 'yes' : ''] : []), r.time, r.pace, ascii(r.paceDelta), ...(S.recorded ? [r.extra ?? ''] : []), r.cum, ascii(r.cumDelta)
  ]);
  const safe = S.name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'race';
  downloadCsv(`${safe}-${S.recorded ? 'recorded' : S.mode === 'evaluate' ? 'evaluation' : 'plan'}-${S.splitMode}${isCustomStrength(strength) ? '-custom' : ''}-splits.csv`, header, rows);
}

// Read-only hook for debugging in the console
window.__rpa = { get state() { return S; }, get map() { return map; } };
