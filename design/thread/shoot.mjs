import { chromium } from '../../web/node_modules/playwright-core/index.mjs';
const dir = process.argv[2];
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
await p.goto('file://' + dir + '/cards.html'); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(500);
for (const n of [1,2,3,4,5]) await p.locator('#c' + n).screenshot({ path: `${dir}/card${n}.png` });
await b.close();
