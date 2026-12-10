// <ButtonWatch> (EXPECTATIONS #2, Austin 12-09): the main green button stays on screen when rows that load push it
// down, and a button's words are never more than two lines. The real page in a headless browser, with a sheet and
// buttons put into it by hand.
//   npx next dev -p 3113   then   CHROME=<chromium> APP=http://localhost:3113 node tools/button-watch-e2e.mjs
import { chromium } from "playwright-core";

const APP = process.env.APP || "http://localhost:3113";
let fails = 0;
const ok = (c, m) => (console.log(`${c ? "PASS" : "FAIL"} ${m}`), c || fails++);
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const page = await (await browser.newContext({ viewport: { width: 390, height: 700 } })).newPage();
page.on("pageerror", e => console.log("pageerror", e.message));
await page.goto(`${APP}/`);
await page.waitForSelector(".btn");
// looked at every 100 ms: a headless page that nobody looks at draws no frames, and the scroll never moves
const wait = async ms => {
  for (let t = 0; t < ms; t += 100) (await page.waitForTimeout(100), await page.evaluate(() => document.body.offsetHeight));
};
const seen = () => page.evaluate(() => {
  const s = document.querySelector("#t-sheet"), r = document.querySelector("#t-go").getBoundingClientRect(), v = s.getBoundingClientRect();
  return r.top >= v.top - 1 && r.bottom <= Math.min(v.bottom, innerHeight) + 1;
});
const sheet = () => page.evaluate(() => {
  document.querySelector("#t-bg")?.remove();
  document.body.insertAdjacentHTML("beforeend", `<div class="sheet-bg" id="t-bg"><div class="sheet" id="t-sheet"><div class="stack"><div id="t-rows" style="height:120px"></div><button class="btn btn-green wide" id="t-go">Sign to swap</button></div></div></div>`);
});
const grow = px => page.evaluate(px => (document.querySelector("#t-rows").style.height = px + "px", document.querySelector("#t-rows").append(document.createElement("i"))), px);

// 1. rows load, the button is pushed below the sheet's end: the sheet scrolls to it
await sheet();
await wait(300);
ok(await seen(), "a short sheet: the green button is in view");
await grow(900);
await wait(2500);
ok(await seen(), "rows loaded and pushed it down: the sheet scrolled to it");

// 2. you scrolled away from it: more rows don't pull you back
await page.evaluate(() => document.querySelector("#t-sheet").scrollTo(0, 0));
await wait(300);
await grow(1100);
await wait(2500);
ok(!(await seen()) && (await page.evaluate(() => document.querySelector("#t-sheet").scrollTop)) === 0, "scrolled away from it: left alone");

// 3. a sheet that opens long, the button never in view: left alone
await page.evaluate(() => {
  document.querySelector("#t-bg")?.remove();
  document.body.insertAdjacentHTML("beforeend", `<div class="sheet-bg" id="t-bg"><div class="sheet" id="t-sheet"><div class="stack"><div id="t-rows" style="height:1200px"></div><button class="btn btn-green wide" id="t-go">Sign to swap</button></div></div></div>`);
});
await wait(600);
await grow(1500);
await wait(2500);
ok((await page.evaluate(() => document.querySelector("#t-sheet").scrollTop)) === 0, "a sheet that opens long, its button never in view: left alone");
await page.evaluate(() => document.querySelector("#t-bg").remove());

// 4. a button's words: one line when they fit smaller, two lines at the most
const lines = id => page.evaluate(id => {
  const b = document.querySelector(id), r = document.createRange();
  r.selectNodeContents(b);
  const box = b.getBoundingClientRect(), tops = new Set([...r.getClientRects()].filter(c => c.width > 1).map(c => Math.round(c.top / 6))), all = r.getBoundingClientRect();
  return { lines: tops.size, inside: all.top >= box.top - 1 && all.bottom <= box.bottom + 1 && all.left >= box.left - 1 && all.right <= box.right + 1, font: getComputedStyle(b).fontSize };
}, id);
await page.evaluate(() =>
  document.body.insertAdjacentHTML("beforeend", `<div id="t-btns" style="position:fixed;top:0;left:0;background:#fff;z-index:99;padding:8px">
    <div style="width:330px"><button class="btn btn-green wide" id="t-a">Sign to swap</button></div>
    <div style="width:250px"><button class="btn btn-green wide" id="t-b">Sign to send everything</button></div>
    <div style="width:200px"><button class="btn btn-green wide" id="t-c">Sign to send everything on <span style="white-space:nowrap">Base</span></button></div></div>`),
);
await wait(400);
const [a, b, c] = [await lines("#t-a"), await lines("#t-b"), await lines("#t-c")];
ok(a.lines === 1 && a.font === "18px", `short words: one line, full size (${a.font})`);
ok(b.lines === 1 && b.inside && parseFloat(b.font) >= 13, `long words: one line, smaller (${b.font})`);
ok(c.lines === 2 && c.inside && parseFloat(c.font) >= 13, `too long for one line: two lines, inside the button (${c.lines} lines, ${c.font})`);
await page.screenshot({ path: (process.argv[2] || "/tmp") + "/button-watch.png" });
await browser.close();
console.log(fails ? `${fails} FAILED` : "all passed");
process.exit(fails ? 1 : 0);
