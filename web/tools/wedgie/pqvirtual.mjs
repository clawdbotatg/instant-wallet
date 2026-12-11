// A virtual post-quantum wedgie for the browser tests (tools/pq-wedgie-e2e.mjs): wedgie-dev's RP2040 in software
// (rp2040js running the real MicroPython build), its software secure chip (Trust M), and PQ Safe Signer
// (clawdbotatg/wedgie-pqsafe) as wedgie.dev's shelf has it. The same parts as wedgie-dev tools/pqreal.mjs, run a
// slice at a time so a page can talk to it over a serial port while it runs.
//
// Making its two keys takes minutes of chip time, so a made wedgie is kept in a file (`keep`): its flash and its
// secure chip. Nothing in it is worth anything: a test key.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const KEYS = { A: 15, B: 17, X: 19, Y: 21, up: 2, down: 18, left: 16, right: 20, press: 3 };

/** dev: a checkout of wedgie-dev (with its node_modules). keep: where a made wedgie is kept. log: every line it says. */
export async function virtualPQWedgie({ dev, keep, log = () => {} }) {
  const from = p => import(pathToFileURL(join(dev, p)).href);
  const { firmware, image } = await from("tools/rp2040/image.mjs");
  const { host } = await from("tools/rp2040/chip.mjs");
  const { trustM, newTrustM } = await from("src/chip/trustm.ts");

  const kept = keep && existsSync(keep) ? JSON.parse(readFileSync(keep, "utf8")) : null;
  const state = kept ? kept.chip : newTrustM();
  let out = []; // bytes for the page
  let text = ""; // the same as text, for this file's own waits
  let h;
  const tm = trustM(state, () => h.chip.ms, () => {});
  const onData = b => {
    out.push(...b);
    text += Buffer.from(b).toString("latin1");
    if (text.length > 200_000) text = text.slice(-100_000);
  };
  h = kept ? host({ flash: gunzipSync(Buffer.from(kept.flash, "base64")), onData }) : host({ fs: image(firmware(), "pqsafe"), onData });

  // the screen, read off the LCD's wire (wedgie-dev tools/pqreal.mjs)
  const frame = Buffer.alloc(240 * 240 * 2);
  function screen(mcu) {
    const spi = mcu.spi[1], dc = mcu.gpio[8], lcd = { cmd: 0, args: [], xs: 0, xe: 239, ys: 0, ye: 239, cur: 0 };
    spi.onTransmit = b => {
      if (!dc.outputValue) {
        lcd.cmd = b;
        lcd.args = [];
        if (b === 0x2c) lcd.cur = 0;
      } else if (lcd.cmd === 0x2a || lcd.cmd === 0x2b) {
        lcd.args.push(b);
        if (lcd.args.length === 4) {
          const s0 = (lcd.args[0] << 8) | lcd.args[1], e = (lcd.args[2] << 8) | lcd.args[3];
          if (lcd.cmd === 0x2a) (lcd.xs = s0), (lcd.xe = e);
          else (lcd.ys = s0), (lcd.ye = e);
        }
      } else if (lcd.cmd === 0x2c) {
        const ww = lcd.xe - lcd.xs + 1, p = lcd.cur >> 1, x = lcd.xs + (p % ww), y = lcd.ys + Math.floor(p / ww);
        if (x < 240 && y < 240) frame[(y * 240 + x) * 2 + (lcd.cur & 1)] = b;
        lcd.cur++;
      }
      spi.completeTransmit(0);
    };
  }
  /** A question is up: the green bar and the red bar are at the bottom. */
  const asked = () => {
    const px = y => frame.readUInt16BE(2 * (y * 240 + 3)), g = px(200), r = px(230);
    return ((g >> 5) & 63) > 40 && g >> 11 < 10 && r >> 11 > 20 && ((r >> 5) & 63) < 20;
  };
  let wired = null;
  function wire() {
    const mcu = h.chip.mcu, i2c = mcu.i2c[0];
    wired = mcu;
    screen(mcu);
    for (const p of Object.values(KEYS)) mcu.gpio[p].setInputValue(true);
    let dev = null, then = () => {};
    const alarm = mcu.clock.createAlarm(() => then());
    const later = f => {
      then = f;
      alarm.schedule(22500);
    };
    mcu.gpio[4].setInputValue(true);
    mcu.gpio[5].setInputValue(true);
    i2c.onStart = () => later(() => i2c.completeStart());
    i2c.onConnect = (addr, mode) => {
      dev = tm.addr === addr ? tm : null;
      const ack = !!dev && dev.connect(mode === 1);
      later(() => i2c.completeConnect(ack));
    };
    i2c.onWriteByte = b => {
      const ack = !!dev && dev.write(b);
      later(() => i2c.completeWrite(ack));
    };
    i2c.onReadByte = () => {
      const v = dev ? dev.read() : 0xff;
      later(() => i2c.completeRead(v));
    };
    i2c.onStop = () => {
      dev?.stop();
      dev = null;
      later(() => i2c.completeStop());
    };
  }
  wire();
  const run = ms => {
    for (const end = h.chip.ms + ms; h.chip.ms < end; ) {
      h.chip.run(Math.min(5, end - h.chip.ms));
      if (h.chip.mcu !== wired) wire(); // it restarted: a new chip, the same wires
    }
  };
  const tap = (ms = 150) => {
    const p = h.chip.mcu.gpio[KEYS.A];
    p.setInputValue(false);
    run(ms);
    p.setInputValue(true);
    run(120);
  };
  const until = (fn, ms) => {
    for (const end = h.chip.ms + ms; h.chip.ms < end; ) {
      if (fn()) return true;
      run(20);
    }
    return fn();
  };
  let id = 9000;
  const req = (msg, ms = 20000) => {
    const rid = ++id, re = new RegExp(`\\{[^\\n]*"id": ${rid}[,}][^\\n]*\\n`);
    text = "";
    h.chip.write(JSON.stringify({ ...msg, id: rid }) + "\n");
    let got = null;
    until(() => {
      const m = text.match(re);
      if (m) got = JSON.parse(m[0]);
      return !!m;
    }, ms);
    return got;
  };

  if (!until(() => text.includes('"ready"'), 60000)) throw new Error("the virtual wedgie never started: " + JSON.stringify(text.slice(-300)));
  run(1500);
  let hi = req({ type: "hello" }, 8000);
  if (hi?.running !== "pqsafe") throw new Error("the virtual wedgie isn't in PQ Safe Signer: " + JSON.stringify(hi));
  if (!hi.pq) {
    // no key yet: green asks "Make a new key?", green again makes it, green at "Add the chip key?" (3 minutes of chip time)
    log("virtual wedgie: making its keys (a few minutes, once)");
    const re = /\{[^\n]*"type": "(pq_key|error|refused)"[^\n]*\n/g;
    text = "";
    let got = null;
    const answered = () => {
      for (const m of text.match(re) || []) {
        const j = JSON.parse(m);
        if (j.id == null) got = j;
      }
      return !!got;
    };
    for (const end = h.chip.ms + 1_200_000; !answered() && h.chip.ms < end; ) {
      tap();
      until(answered, 2000);
    }
    if (got?.type !== "pq_key") throw new Error("the virtual wedgie made no key: " + JSON.stringify(got));
    run(8000); // home: it works its owner address out
    hi = req({ type: "hello" }, 20000);
    if (keep) writeFileSync(keep, JSON.stringify({ chip: state, flash: gzipSync(Buffer.from(h.chip.mcu.flash)).toString("base64") }));
  }
  if (!hi?.pq || !hi.pq_curve || !hi.pq_owner) throw new Error("the virtual wedgie has no keys: " + JSON.stringify(hi));
  log(`virtual wedgie: ${hi.app}, owner ${hi.pq_owner}, ${hi.ram} B free`);
  out = [];

  // from here it runs by itself, a slice at a time, and presses green whenever a question is up (every third press
  // is held: a red page takes 6 seconds)
  let going = true, press = true, presses = 0, lastAsk = 0, n = 0;
  const wall0 = Date.now(), chip0 = h.chip.ms;
  const said = [];
  const loop = () => {
    if (!going) return;
    try {
      run(40);
      if (press && asked() && h.chip.ms - lastAsk > 1500) {
        presses++;
        tap(n++ % 3 === 2 ? 6500 : 150);
        lastAsk = h.chip.ms;
      }
    } catch (e) {
      said.push(String(e?.stack || e));
      going = false;
      return;
    }
    setImmediate(loop);
  };
  setImmediate(loop);
  return {
    hello: hi,
    /** what it said since the last take, as bytes */
    take: () => {
      const b = out;
      out = [];
      return b;
    },
    write: bytes => h.chip.write(Buffer.from(bytes)),
    /** press green by itself when a question is up (on at the start) */
    auto: on => (press = on),
    get presses() {
      return presses;
    },
    /** everything it printed lately (a MemoryError would be here) */
    get text() {
      return text;
    },
    /** how fast it runs: chip seconds per real second */
    get speed() {
      return (h.chip.ms - chip0) / Math.max(1, Date.now() - wall0);
    },
    get errors() {
      return said;
    },
    stop: () => (going = false),
  };
}

/** For a page (playwright addInitScript): navigator.serial with one wedgie plugged in, read and written through
 * window.__vwRead / __vwWrite (exposeFunction: the virtual wedgie's take and write). */
export const FAKE_SERIAL = `(() => {
  let left = [];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const port = {
    getInfo: () => ({ usbVendorId: 0x2e8a, usbProductId: 5 }),
    async open() {
      if (this.readable) throw new Error("Failed to open serial port: already open");
      let alive = true;
      this.readable = new ReadableStream({
        async pull(c) {
          while (alive) {
            if (!left.length) left = await window.__vwRead();
            if (!alive) return;
            if (left.length) {
              const b = new Uint8Array(left);
              left = [];
              return c.enqueue(b);
            }
            await sleep(25);
          }
        },
        cancel() {
          alive = false;
        },
      });
      this.writable = new WritableStream({ write: chunk => window.__vwWrite(Array.from(chunk)) });
      this.stop = () => (alive = false);
    },
    async close() {
      this.stop?.();
      this.readable = this.writable = undefined;
    },
    async forget() {},
  };
  const serial = new EventTarget();
  serial.getPorts = async () => [port];
  serial.requestPort = async () => port;
  Object.defineProperty(navigator, "serial", { value: serial, configurable: true });
})();`;
