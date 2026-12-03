// Run: node test/levels.test.js
// The controller (main.js) with the real settings.js on a fake chart: levels the user moved
// on a ticker come back as they were when that ticker is opened again.
const assert = require('node:assert/strict');

const KEY = 'utexRR.settings';
const store = {};       // the page's localStorage
const listeners = {};   // window listeners by event type
const NS = {};
globalThis.window = {
  __utexRR: NS,
  addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
  removeEventListener() {},
};
globalThis.document = { addEventListener() {}, removeEventListener() {} };
globalThis.localStorage = {
  getItem: (k) => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); },
};

// What the fake chart shows; `frame` is the pending requestAnimationFrame callback.
const chart = { ticker: 'AAA', price: 100, frame: null, loaded: [] };
let lines = null;       // the order lines on the chart now
let ui = null;          // the overlay
const toasts = [];

class Bridge {
  constructor() {
    this.doc = {};
    this.win = {
      requestAnimationFrame: (fn) => { chart.frame = fn; return 1; },
      cancelAnimationFrame: () => { chart.frame = null; },
      addEventListener() {},
      removeEventListener() {},
    };
  }
  alive() { return true; }
  chart() { return {}; }
  lastPrice() { return chart.price; }
  tick() { return 0.01; }
  ticker() { return chart.ticker; }
  quote() { return null; }
  symbolInfo() { return null; }
  pointValue() { return 1; }
  paneEl() { return {}; }
  paneRect() { return null; }
  priceToY() { return null; }
  yToPrice(y) { return 200 - y; }
  subscribe(name, cb) { chart.loaded.push(cb); return () => {}; }
}

class Lines {
  constructor(c, doc, handlers) { this.h = handlers; this.broken = false; lines = this; }
  set() {}
  remove() { if (lines === this) lines = null; }
}

class Overlay {
  constructor(doc, h) { this.h = h; ui = this; }
  update() {}
  placeDock() {}
  placePill() {}
  placeEars() { return []; }
  setSummary() {}
  destroy() {}
  toast(msg) { toasts.push(msg); }
}

NS.calc = require('../src/calc.js');
NS.site = { name: 'Test', qtyDecimals: 0, minStep: 10, fineStep: () => 1, stepValue: () => 10, base: () => null };
NS.bridge = { find: () => new Bridge(), Bridge };
NS.Lines = Lines;
NS.Overlay = Overlay;
NS.orderForm = {};

// Opens the page (again): fresh settings.js and main.js over the same localStorage.
function loadPage() {
  if (NS.stop) NS.stop();
  for (const f of ['settings', 'main']) delete require.cache[require.resolve(`../src/${f}.js`)];
  chart.frame = null;
  chart.loaded = [];
  require('../src/settings.js');
  require('../src/main.js');
}

// The chart switches to another symbol while the tool is on.
function open(ticker, price) {
  chart.ticker = ticker;
  chart.price = price;
  chart.frame();                      // the switch is noticed
  chart.loaded.forEach((cb) => cb()); // onDataLoaded
  chart.frame();                      // lines rebuilt
}

const drag = (name, price) => lines.h.onMove(name, price, true);
const state = () => NS.debug().state;
const levels = () => {
  const s = state();
  return { entry: s.entry, stop: s.stop, target: s.target, side: s.side };
};

let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };

t('untouched ticker: entry at the price, SL and TP on it', () => {
  loadPage();
  NS.toggle();
  assert.deepEqual(levels(), { entry: 100, stop: 100, target: 100, side: 1 });
  assert.equal(state().auto, true);
});

t('moved lines come back after a visit to another ticker', () => {
  drag('entry', 95);
  drag('stop', 90);
  drag('target', 120);
  open('BBB', 50);
  assert.deepEqual(levels(), { entry: 50, stop: 50, target: 50, side: 1 });
  assert.equal(state().auto, true);
  toasts.length = 0;
  open('AAA', 130);
  assert.deepEqual(levels(), { entry: 95, stop: 90, target: 120, side: 1 });
  assert.equal(state().auto, false);
  assert.match(toasts.join(), /AAA/);
});

t('…after the tool is switched off and on', () => {
  NS.toggle();
  assert.equal(state().active, false);
  NS.toggle();
  assert.deepEqual(levels(), { entry: 95, stop: 90, target: 120, side: 1 });
});

t('…and after a page reload', () => {
  loadPage();
  assert.equal(state().active, false);
  NS.toggle();
  assert.deepEqual(levels(), { entry: 95, stop: 90, target: 120, side: 1 });
});

t('the side is kept with the levels; untouched tickers get the side chosen last', () => {
  ui.h.onSide(); // AAA: short, mirrored around the entry
  assert.deepEqual(levels(), { entry: 95, stop: 100, target: 70, side: -1 });
  open('BBB', 50);
  assert.deepEqual(levels(), { entry: 50, stop: 50, target: 50, side: -1 });
  ui.h.onSide(); // BBB is untouched: only the last chosen side changes
  open('AAA', 130);
  assert.deepEqual(levels(), { entry: 95, stop: 100, target: 70, side: -1 });
  open('CCC', 10);
  assert.deepEqual(levels(), { entry: 10, stop: 10, target: 10, side: 1 });
});

t('entry moved to the price by the button is remembered too', () => {
  open('AAA', 130);
  ui.h.onPrice();
  assert.deepEqual(levels(), { entry: 130, stop: 100, target: 70, side: -1 });
  open('BBB', 50);
  open('AAA', 140);
  assert.deepEqual(levels(), { entry: 130, stop: 100, target: 70, side: -1 });
});

t('Reset puts SL and TP on the entry, wherever it is, and remembers that', () => {
  // AAA: entry 130 with the price at 140
  ui.h.onReset();
  assert.deepEqual(levels(), { entry: 130, stop: 130, target: 130, side: -1 });
  assert.equal(state().auto, false);
  open('BBB', 50);
  open('AAA', 150);
  assert.deepEqual(levels(), { entry: 130, stop: 130, target: 130, side: -1 });
});

t('ears pull SL and TP out of the entry; the result is remembered', () => {
  ui.h.onEar('target', 200 - 125, false); // the fake chart: price = 200 − y
  ui.h.onEar('target', 200 - 120.004, true);
  ui.h.onEar('stop', 200 - 133, true);
  assert.deepEqual(levels(), { entry: 130, stop: 133, target: 120, side: -1 });
  open('BBB', 50);
  open('AAA', 150);
  assert.deepEqual(levels(), { entry: 130, stop: 133, target: 120, side: -1 });
  NS.toggle();
  NS.toggle();
  ui.h.onSide(); // long now: mirrored, then back onto the entry
  assert.deepEqual(levels(), { entry: 130, stop: 127, target: 140, side: 1 });
  ui.h.onReset();
  assert.deepEqual(levels(), { entry: 130, stop: 130, target: 130, side: 1 });
});

t('ticker adjusted before 0.6: its SL/TP distances at the current price', () => {
  const s = NS.settings;
  s.save({ levels: Object.assign({}, s.load().levels, { OLD: { slPct: 2, tpPct: 4 } }) });
  open('OLD', 200);
  assert.deepEqual(levels(), { entry: 200, stop: 196, target: 208, side: 1 });
  assert.equal(state().auto, false);
  drag('stop', 190); // from here on the prices themselves
  open('BBB', 50);
  open('OLD', 300);
  assert.deepEqual(levels(), { entry: 200, stop: 190, target: 208, side: 1 });
});

t('levels saved in another tab survive a save in this one', () => {
  const other = JSON.parse(store[KEY]);
  other.levels.ZZZ = { entry: 5, stop: 4, target: 8, side: 1 };
  store[KEY] = JSON.stringify(other);
  listeners.storage.forEach((fn) => fn({ key: KEY }));
  open('BBB', 50);
  drag('stop', 45);
  const saved = JSON.parse(store[KEY]).levels;
  assert.deepEqual(saved.ZZZ, { entry: 5, stop: 4, target: 8, side: 1 });
  assert.deepEqual(saved.BBB, { entry: 50, stop: 45, target: 50, side: 1 });
});

t('SL / TP still on the entry go along with it; pulled-out ones stay', () => {
  open('DDD', 20);
  drag('entry', 22);
  assert.deepEqual(levels(), { entry: 22, stop: 22, target: 22, side: 1 });
  ui.h.onEar('target', 200 - 25, true);
  drag('entry', 21);
  assert.deepEqual(levels(), { entry: 21, stop: 21, target: 25, side: 1 });
  ui.h.onPrice(); // the price is 20
  assert.deepEqual(levels(), { entry: 20, stop: 20, target: 25, side: 1 });
  open('EEE', 30);
  chart.price = 31;
  ui.h.onPrice(); // untouched: all three to the price, still opens at the price next time
  assert.deepEqual(levels(), { entry: 31, stop: 31, target: 31, side: 1 });
  assert.equal(state().auto, true);
  open('BBB', 50);
  open('EEE', 32);
  assert.deepEqual(levels(), { entry: 32, stop: 32, target: 32, side: 1 });
});

t('UTEX: Qty and step kept per ticker, step at least 10; a new one: step 10, the Qty set last', () => {
  const sized = () => [state().qty, state().step];
  open('Q1', 10);
  assert.deepEqual(sized(), [10, 10]);
  ui.h.onQty(15);
  ui.h.onSettings({ step: 50 });
  open('Q2', 10);
  assert.deepEqual(sized(), [15, 10]);
  ui.h.onSettings({ step: 5 }); // below the minimum
  ui.h.onQty(7);
  assert.deepEqual(sized(), [7, 10]);
  open('Q1', 10);
  assert.deepEqual(sized(), [15, 50]);
  open('Q2', 10);
  assert.deepEqual(sized(), [7, 10]);
  loadPage();
  NS.toggle(); // the chart is still on Q2
  assert.deepEqual(sized(), [7, 10]);
});

t('UTEX: a Qty saved before steps were per ticker keeps its Qty, step 10', () => {
  const s = NS.settings;
  s.save({ byTicker: Object.assign({}, s.load().byTicker, { OLDQ: { qty: 33 } }) });
  open('OLDQ', 10);
  assert.deepEqual([state().qty, state().step], [33, 10]);
});

NS.stop();
console.log(`\n${n} tests passed`);
