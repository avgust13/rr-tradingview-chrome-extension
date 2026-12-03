// Per-browser settings in the page's localStorage (MAIN world has no chrome.storage).
(function () {
  'use strict';
  const NS = (window.__utexRR = window.__utexRR || {});
  const KEY = 'utexRR.settings';
  // levels: per ticker, the Entry / SL / TP prices and the side as the user left them (up to
  // 0.5: only the SL/TP distances in % of entry). A ticker without them opens at the price
  // with SL and TP on the entry.
  // autoSpace: scroll the chart once on activation so the labels sit right of the last candle.
  // labelSide: 'right' — line labels and the ±Qty pill at the price scale; 'left' — at the
  // pane's left edge (autoSpace does nothing there).
  // byTicker: Qty and its step per ticker. qty: the Qty set last, which a UTEX ticker not
  // sized yet starts with.
  const DEFAULTS = {
    side: 1, qty: 10, autoSpace: true, labelSide: 'right',
    byTicker: {}, levels: {},
  };

  let cur = null;

  function load() {
    if (cur) return cur;
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { saved = {}; }
    cur = Object.assign({}, DEFAULTS, saved);
    // Old default SL/TP: one global % up to 0.4, multiples of the daily ATR in 0.5–0.7.
    for (const k of ['slPct', 'tpPct', 'slAtr', 'rr', 'atrDays']) delete cur[k];
    delete cur.step; // up to 0.7 one Qty step for every UTEX ticker
    return cur;
  }

  function save(patch) {
    cur = Object.assign(load(), patch);
    try { localStorage.setItem(KEY, JSON.stringify(cur)); } catch (e) { /* storage blocked */ }
    return cur;
  }

  // Qty and its step as last set on this ticker: { qty, step }, on every site (0.01 BTC and
  // 0.01 DOGE are different worlds, so are 10 shares of a $5 and a $500 stock). null = never
  // sized here: main.js picks a start. step null: a UTEX entry made before steps were per ticker.
  function sizing(ticker) {
    const c = load();
    const t = ticker && c.byTicker && c.byTicker[ticker];
    return t && t.qty > 0 ? { qty: t.qty, step: t.step > 0 ? t.step : null } : null;
  }

  // Also keeps qty as the one set last (DEFAULTS.qty).
  function saveSizing(ticker, qty, step) {
    if (!ticker) return load();
    const byTicker = Object.assign({}, load().byTicker);
    byTicker[ticker] = { qty, step };
    return save({ qty, byTicker });
  }

  const isPrice = (v) => Number.isFinite(v) && v > 0;

  // Entry / SL / TP and side as the user left them on this ticker: { entry, stop, target,
  // side }, prices as they were, wherever the market is now. null = never placed by hand
  // here. Per ticker on every site.
  function position(ticker) {
    const p = ticker && load().levels && load().levels[ticker];
    if (!p || !isPrice(p.entry) || !isPrice(p.stop) || !isPrice(p.target)) return null;
    return { entry: p.entry, stop: p.stop, target: p.target, side: p.side === -1 ? -1 : 1 };
  }

  function savePosition(ticker, { entry, stop, target, side }) {
    if (!ticker || !isPrice(entry) || !isPrice(stop) || !isPrice(target)) return load();
    const levels = Object.assign({}, load().levels);
    levels[ticker] = { entry, stop, target, side: side === -1 ? -1 : 1 };
    return save({ levels });
  }

  // Tickers adjusted before 0.6 have only the SL/TP distances: { slPct, tpPct } (% of entry).
  // They open at the current price with those until a line is moved again.
  function distances(ticker) {
    const d = ticker && load().levels && load().levels[ticker];
    return d && d.slPct > 0 && d.tpPct > 0 ? { slPct: d.slPct, tpPct: d.tpPct } : null;
  }

  // Another tab of this site saved: drop the cache, or this tab's next save would write its
  // old copy over that tab's levels.
  window.addEventListener('storage', (e) => {
    if (e.key === KEY || e.key === null) cur = null;
  });

  NS.settings = { load, save, sizing, saveSizing, position, savePosition, distances, DEFAULTS };
})();
