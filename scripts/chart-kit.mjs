// Shared drawing helpers for the SVG charts in docs/.
import fs from 'fs';

export const W = 960, MPH = 0.44704;
export const INK = '#0b0b0b', MUTED = '#52514e', FAINT = '#898781', BG = '#fcfcfb';
export const DATA = '#c2410c'; // measured points on the blue charts
export const halo = `stroke="${BG}" stroke-width="5" stroke-linejoin="round" paint-order="stroke"`;
export const signed = (v, d = 0) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}`;
export const readCsv = f => {
  const [head, ...rows] = fs.readFileSync(f, 'utf8').trim().split(/\r?\n/).map(r => r.split(','));
  return rows.map(r => Object.fromEntries(head.map((h, i) => [h, r[i] === '' || isNaN(r[i]) ? r[i] : +r[i]])));
};
export const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
export const median = a => [...a].sort((p, q) => p - q)[Math.floor(a.length / 2)];
export const paces = [[600, '#86b6ef'], [480, '#5598e7'], [420, '#2a78d6'], [360, '#1c5cab'], [300, '#104281'], [240, '#0d366b']];
export const range = (a, b, s) => Array.from({ length: Math.round((b - a) / s) + 1 }, (_, i) => a + i * s);

export const text = (x, y, s, { size = 12.5, fill = MUTED, anchor = 'start', weight = 400, h = true } = {}) =>
  `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}" ${h ? halo : ''}>${s}</text>`;

// One set of axes. Returns scales plus drawing helpers that push into `out`.
export function panel(out, { L, R, T, B, x0, x1, xs, xFmt, y0, y1, ys, yFmt, title, xTitle }) {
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

export function key(out, x, y, items, title) {
  if (title) out.push(text(x, y, title, { size: 12, fill: FAINT, h: false }));
  items.forEach(({ color, label, kind = 'line', dash }, i) => {
    const yy = y + 18 + i * 19;
    out.push(kind === 'line'
      ? `<line x1="${x}" x2="${x + 26}" y1="${yy}" y2="${yy}" stroke="${color}" stroke-width="2.5" ${dash ? `stroke-dasharray="${dash}"` : ''}/>`
      : `<circle cx="${x + 13}" cy="${yy}" r="4.5" fill="${kind === 'open' ? BG : color}" stroke="${color}" stroke-width="1.8"/>`);
    out.push(text(x + 34, yy + 4, label, { size: 13, h: false }));
  });
}
export const paceKey = paces.map(([s, color]) => ({ color, label: `${s / 60}:00/mi` }));

export function write(name, H, title, subtitle, out) {
  fs.writeFileSync(`docs/${name}.svg`, [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="system-ui, -apple-system, Segoe UI, sans-serif">`,
    `<rect width="${W}" height="${H}" fill="${BG}"/>`,
    text(78, 36, title, { size: 22, weight: 600, fill: INK, h: false }),
    text(78, 62, subtitle, { size: 14, h: false }),
    ...out, '</svg>'].join('\n') + '\n');
  console.log(`docs/${name}.svg`);
}
