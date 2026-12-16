// Render an SVG file to a 2× PNG with Playwright: node svg2png.mjs in.svg out.png
import { chromium } from 'playwright';
import { pathToFileURL } from 'url';
import fs from 'fs';
const [src, out] = process.argv.slice(2);
const [, w, h] = fs.readFileSync(src, 'utf8').match(/<svg[^>]* width="(\d+)" height="(\d+)"/) || [, 960, 600];
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: +w, height: +h }, deviceScaleFactor: 2 });
await page.goto(pathToFileURL(src).href);
await page.screenshot({ path: out });
await browser.close();
