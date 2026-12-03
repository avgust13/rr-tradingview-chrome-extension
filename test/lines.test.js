// Run: node test/lines.test.js
// lines.js on a fake chart: a SL / TP set hidden (sitting on the entry) is taken off the chart
// and made again when shown, both where createOrderLine() hands the line back (exchanges) and
// where it hands a Promise of it (tradingview.com).
const assert = require('node:assert/strict');

const NS = {};
globalThis.window = { __utexRR: NS };
require('../src/lines.js');

// async: createOrderLine() gives a Promise, fulfilled by deliver().
function fakeChart(async) {
  const chart = {
    onChart: new Set(), // lines on the chart now
    made: 0,
    waiting: [],
    createOrderLine() {
      chart.made++;
      const l = fakeLine(chart);
      chart.onChart.add(l);
      if (!async) return l;
      return new Promise((ok) => chart.waiting.push(() => ok(l)));
    },
    async deliver() {
      chart.waiting.splice(0).forEach((f) => f());
      await new Promise((r) => setImmediate(r));
    },
  };
  return chart;
}

// An order line that remembers what was set on it; every setter chains like TradingView's.
function fakeLine(chart) {
  const props = {};
  const line = new Proxy(props, {
    get(o, k) {
      if (k === 'props') return o;
      if (k === 'then') return undefined; // not a Promise
      if (k === 'remove') return () => chart.onChart.delete(line);
      if (k === 'getPrice') return () => o.price;
      return (v) => { o[String(k).replace(/^set/, '').toLowerCase()] = v; return line; };
    },
  });
  return line;
}

const doc = { createElement: () => ({ getContext: () => ({ font: '', measureText: (s) => ({ width: s.length * 7 }) }) }) };
const handlers = { onMove() {}, onClose() {}, onFail() {} };
const prices = (chart) => [...chart.onChart].map((l) => l.props.price).sort((a, b) => a - b);

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log('ok -', name); };

(async () => {
  await t('exchanges: SL / TP on the entry are taken off the chart and come back when pulled out', () => {
    const chart = fakeChart(false);
    const lines = new NS.Lines(chart, doc, handlers);
    assert.equal(chart.onChart.size, 3);
    lines.set('entry', { price: 100, text: 'E', qty: '1' });
    lines.set('stop', { hidden: true, price: 100, text: 'S', qty: '$0' });
    lines.set('target', { hidden: true, price: 100, text: 'T', qty: '$0' });
    assert.deepEqual(prices(chart), [100]);
    assert.equal(lines.bodyBox('stop', 500, 10), null); // nothing for the pill to avoid
    lines.set('target', { price: 104, text: 'T', qty: '$4' });
    assert.deepEqual(prices(chart), [100, 104]);
    lines.set('target', { price: 105, text: 'T', qty: '$5' }); // moved: the same line
    assert.equal(chart.made, 4);
    assert.deepEqual(prices(chart), [100, 105]);
    lines.remove();
    assert.equal(chart.onChart.size, 0);
  });

  await t('tradingview.com: a line hidden or shown while on its way ends up as asked', async () => {
    const chart = fakeChart(true);
    const lines = new NS.Lines(chart, doc, handlers);
    lines.set('entry', { price: 100, text: 'E', qty: '1' });
    lines.set('stop', { hidden: true, price: 100, text: 'S', qty: '$0' });
    lines.set('target', { price: 110, text: 'T', qty: '$10' });
    await chart.deliver();
    assert.deepEqual(prices(chart), [100, 110]); // the hidden one was removed on arrival
    lines.set('stop', { price: 99, text: 'S', qty: '−$1' });
    lines.set('stop', { price: 98, text: 'S', qty: '−$2' }); // still on its way: not made twice
    assert.equal(chart.made, 4);
    await chart.deliver();
    assert.deepEqual(prices(chart), [98, 100, 110]);
    lines.set('stop', { hidden: true, price: 100, text: 'S', qty: '$0' });
    lines.set('stop', { price: 97, text: 'S', qty: '−$3' });
    lines.set('stop', { hidden: true, price: 100, text: 'S', qty: '$0' }); // back before it arrived
    await chart.deliver();
    assert.deepEqual(prices(chart), [100, 110]);
    lines.remove();
    lines.set('stop', { price: 90, text: 'S', qty: '−$10' }); // removed: nothing new is made
    await chart.deliver();
    assert.equal(chart.onChart.size, 0);
  });

  console.log(`\n${n} tests passed`);
})().catch((e) => { console.error(e); process.exit(1); });
