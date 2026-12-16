// Builds public/demo/demo-course.gpx, the Boston Marathon route, from open data:
//   node scripts/make-demo-course.mjs
// Route: OpenStreetMap relation 11680552 "Boston Marathon" (© OpenStreetMap contributors, ODbL 1.0), traced
// as the shortest path through its ways from the mapped start line to the mapped finish line.
// Elevation: AWS Terrain Tiles, the app's own source. Run scripts/make-demo-run.mjs afterwards.
import fs from 'fs';
import { nodeTileLoader } from './node-tile-loader.mjs';
import { sampleElevations } from '../src/lib/elevation.js';
import { withDistance } from '../src/lib/geo.js';

const RELATION = 11680552, STEP = 20; // m between points
const res = await fetch('https://overpass-api.de/api/interpreter', {
  method: 'POST',
  headers: { 'User-Agent': 'gpx-route-builder/1.0' },
  body: new URLSearchParams({ data: `[out:json][timeout:90];relation(${RELATION});out geom;` })
});
if (!res.ok) throw new Error(`Overpass returned ${res.status}; try again in a minute`);
const { members } = (await res.json()).elements[0];

const k = Math.cos(42.3 * Math.PI / 180);
const dist = (a, b) => Math.hypot(a.lat - b.lat, (a.lon - b.lon) * k) * 111195;
const nodes = new Map(), id = p => `${p.lat},${p.lon}`;
const node = p => nodes.get(id(p)) ?? nodes.set(id(p), { lat: p.lat, lon: p.lon, links: new Set(), d: Infinity }).get(id(p));
for (const m of members.filter(x => x.type === 'way')) {
  m.geometry.slice(1).forEach((p, i) => { const a = node(m.geometry[i]), b = node(p); a.links.add(b); b.links.add(a); });
}
const line = role => nodes.get(id(members.find(m => m.role === role)));
const start = line('start'), end = line('end');
start.d = 0;
const open = new Set([start]);
while (open.size) {
  const u = [...open].reduce((a, b) => (b.d < a.d ? b : a));
  open.delete(u);
  for (const v of u.links) {
    const d = u.d + dist(u, v);
    if (d < v.d) { v.d = d; v.prev = u; open.add(v); }
  }
}
if (!end.prev) throw new Error('The route is broken between start and finish');
const path = [];
for (let n = end; n; n = n.prev) path.unshift({ lat: n.lat, lon: n.lon });

// Keep the mapped corners and fill long straights, so the elevation has a point at least every STEP metres
const pts = [path[0]];
for (const p of path.slice(1)) {
  const a = pts.at(-1), n = Math.ceil(dist(a, p) / STEP);
  for (let i = 1; i <= n; i++) pts.push({ lat: a.lat + (p.lat - a.lat) * i / n, lon: a.lon + (p.lon - a.lon) * i / n });
}
const ele = await sampleElevations(pts, { loadTile: nodeTileLoader });
const body = pts.map((p, i) => `    <trkpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}"><ele>${ele[i].toFixed(1)}</ele></trkpt>`).join('\n');
fs.writeFileSync('public/demo/demo-course.gpx', `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="race-pace-app demo" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <desc>Route from OpenStreetMap relation ${RELATION}; elevation from AWS Terrain Tiles (USGS 3DEP)</desc>
    <copyright author="OpenStreetMap contributors"><license>https://opendatacommons.org/licenses/odbl/1-0/</license></copyright>
  </metadata>
  <trk><name>Boston Marathon (demo)</name><trkseg>
${body}
  </trkseg></trk>
</gpx>
`);
console.log(`demo-course.gpx: ${pts.length} points, ${withDistance(pts).at(-1).d.toFixed(0)} m, elevation ${ele[0].toFixed(0)} → ${ele.at(-1).toFixed(0)} m`);
