// Builds public/demo/demo-run.gpx: a SIMULATED run of the demo course, for trying the "use the recorded
// run" option. Nothing in it comes from a real runner. Start: 2026 Boston Marathon, open Wave 1,
// Monday 2026-04-20 10:00 EDT (14:00 UTC). The story: a 2:58 flat-equivalent runner who goes out about
// 3% too fast on the early downhills, settles, then fades by up to 8% from the Newton hills on. Plus slow pace drift (about
// ±2%), a 45 s stop at halfway with the watch running, and a 2:30 watch pause (a time gap) at about 30%.
import fs from 'fs';
import { nodeTileLoader } from './node-tile-loader.mjs';
import { buildCourse } from '../src/lib/course.js';
import { smoothElevation } from '../src/lib/profile.js';
import { buildWindows } from '../src/lib/segments.js';
import { runModel } from '../src/lib/adjust.js';
import { parseGpx } from '../src/lib/gpx.js';
import { withDistance } from '../src/lib/geo.js';
import { timeAt } from '../src/lib/splits.js';

const src = fs.readFileSync('public/demo/demo-course.gpx', 'utf8');
const course = await buildCourse(src, { loadTile: nodeTileLoader });
const windows = buildWindows(course.points, smoothElevation(course).ele).map(w => ({ ...w, wx: { tempC: 10, rh: 50, windMs: 0, windFromDeg: 0 }, windAngle: 0 }));
const v0 = course.distance / (2 * 3600 + 58 * 60);
const run = runModel(windows, v0, { grade: true, wind: false, heat: false });

let seed = 42;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
// Effort time relative to even, by share of the course: fast start, steady middle, late fade
const STORY = [[0, 0.97], [0.15, 0.975], [0.3, 0.99], [0.6, 1], [0.7, 1.025], [0.8, 1.06], [0.92, 1.08], [1, 1.05]];
const story = f => {
  const j = STORY.findIndex(([x]) => x >= f), [x1, y1] = STORY[Math.max(j, 1)], [x0, y0] = STORY[Math.max(j, 1) - 1];
  return y0 + (y1 - y0) * (f - x0) / (x1 - x0);
};
let drift = 0;
const times = windows.map((w, i) => {
  drift = 0.85 * drift + 0.035 * rand();
  return w.length / run.rawSpeeds[i] * story((w.d0 + w.d1) / 2 / course.distance) * (1 + drift);
});
const stopAt = Math.floor(windows.length * 0.5);
times[stopAt] += 45;
const cum = [0];
times.forEach(t => cum.push(cum[cum.length - 1] + t));

const start = Date.parse('2026-04-20T14:00:00Z');
const pts = withDistance(parseGpx(src).points);
const scale = course.distance / pts[pts.length - 1].d;
const PAUSE_SEC = 150, pauseD = course.distance * 0.3;
const body = pts.map(p => {
  const t = start + (timeAt(windows, cum, p.d * scale) + (p.d * scale >= pauseD ? PAUSE_SEC : 0)) * 1000;
  return `    <trkpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}"><ele>${p.ele.toFixed(1)}</ele><time>${new Date(Math.round(t / 1000) * 1000).toISOString().replace('.000', '')}</time></trkpt>`;
}).join('\n');
fs.writeFileSync('public/demo/demo-run.gpx', `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="race-pace-app demo" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>Boston Marathon 2026 (simulated run)</name><desc>Simulated, not a real runner. Route from OpenStreetMap; elevation from AWS Terrain Tiles (USGS 3DEP)</desc><copyright author="OpenStreetMap contributors"><license>https://opendatacommons.org/licenses/odbl/1-0/</license></copyright><time>2026-04-20T14:00:00Z</time></metadata>
  <trk><name>Boston Marathon 2026 (simulated run)</name><trkseg>
${body}
  </trkseg></trk>
</gpx>
`);
console.log(`demo-run.gpx: ${pts.length} points, elapsed ${((cum[cum.length - 1] + PAUSE_SEC) / 60).toFixed(1)} min`);
