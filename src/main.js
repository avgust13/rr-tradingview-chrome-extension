// Controller: tool state, update loop, chart lifecycle.
(function () {
  'use strict';
  const NS = (window.__utexRR = window.__utexRR || {});
  if (NS.started) return;
  NS.started = true;

  const { calc, settings, site, bridge: B, Lines, Overlay, orderForm } = NS;
  const BOOT_POLL_MS = 1000;
  const SYMBOL_FALLBACK_MS = 3000;
  // Qty decimals. Fixed per site, except where each coin has its own precision
  // (Hyperliquid): then it follows the ticker, see syncDecimals().
  let QD = site.qtyDecimals;

  const cfg = settings.load();
  const sz0 = settings.sizing(null) || { qty: 1, step: 1 }; // the ticker's own come on activation
  const S = {
    active: false,
    side: cfg.side === -1 ? -1 : 1,
    qty: Math.max(1, sz0.qty | 0),
    step: sz0.step,
    entry: null,       // fixed: set on placement, by dragging the line or by → Price
    stop: null,
    target: null,
    ticker: null,
    auto: true,        // levels not placed by the user on this ticker: it opens at the price again
    rebuildAt: 0,      // >0: waiting for new symbol data, rebuild by this time at the latest
    needSpace: false,  // make room for the labels right of the last candle on next frame
  };

  let ctx = null;      // { bridge, overlay, unsubs }
  let lines = null;
  let raf = 0;

  // ---------- helpers ----------

  const tick = () => ctx.bridge.tick();
  const round = (p) => calc.roundToTick(p, tick());
  const fmtPrice = (p) => calc.fmtNum(p, calc.decimalsFromTick(tick()));
  const fmtMoney = (v, signed) => calc.fmtMoney(v, signed, ctx.bridge.quote());
  const fmtQty = (q) => calc.fmtQty(q, QD);
  // Shift+click / wheel / arrows step; also the smallest Qty (1 share on UTEX).
  const fineStep = () => Math.max(calc.roundQty(site.fineStep(S.step), QD), minQty());
  const clampQty = (q) => calc.stepQty(q, 0, fineStep(), QD);

  const minQty = () => Math.pow(10, -QD);
  const clampStep = (s) => Math.max(calc.roundQty(s, QD), minQty(), site.minStep || 0);

  // Picks up the current ticker's size precision. Returns true when it changed.
  // On Hyperliquid it comes from the API and may arrive after the tool is already on;
  // on tradingview.com it follows the kind of symbol (coins or shares).
  function syncDecimals() {
    const d = site.sizeDecimals ? site.sizeDecimals(S.ticker, ctx.bridge.symbolInfo()) : null;
    const qd = d == null ? site.qtyDecimals : d;
    if (qd === QD) return false;
    QD = qd;
    return true;
  }

  // Qty and step for the current ticker, as last set there. A ticker not sized yet: on UTEX
  // the minimum step (10 shares) and the Qty set last; elsewhere a round step worth about
  // $10 and Qty = 10 steps, one step if that alone is worth over $10,000 (an ES contract,
  // a BRK.A share on tradingview.com).
  function loadSizing(price) {
    S.ticker = ctx.bridge.ticker();
    syncDecimals();
    const sz = settings.sizing(S.ticker);
    if (sz) {
      S.step = clampStep(sz.step || 0);
      S.qty = clampQty(sz.qty);
    } else if (site.minStep) {
      S.step = clampStep(site.minStep);
      S.qty = clampQty(settings.load().qty);
    } else {
      const unit = price * ctx.bridge.pointValue(); // money per 1 of Qty
      const small = site.stepValue(ctx.bridge.quote());
      S.step = calc.autoStep(unit, small, QD);
      S.qty = clampQty((S.step * unit > 1000 * small ? 1 : 10) * S.step);
    }
  }

  // A line was moved by the user: from now on this ticker opens with exactly these levels
  // and this side, not at the current price.
  function rememberLevels() {
    S.auto = false;
    saveLevels();
  }

  // Writes the levels as they stand. Not during a symbol switch: S still holds the old
  // ticker's levels then, and they are already saved.
  function saveLevels() {
    if (!S.ticker || S.rebuildAt) return;
    settings.savePosition(S.ticker, { entry: S.entry, stop: S.stop, target: S.target, side: S.side });
  }

  // Levels for S.ticker. Placed by the user there before: the same prices and side again,
  // wherever the price is now. Otherwise entry at `price` (tick-rounded) with SL and TP on it,
  // as ↺ leaves them: the ears pull them out. Returns true when the saved ones came back.
  function placeLevels(price) {
    const p = settings.position(S.ticker);
    if (p) {
      S.auto = false;
      S.side = p.side;
      S.entry = round(p.entry);
      S.stop = round(p.stop);
      S.target = round(p.target);
      return true;
    }
    // A restored ticker may have left its own side on: back to the one chosen last.
    S.side = settings.load().side === -1 ? -1 : 1;
    S.entry = price;
    const d = settings.distances(S.ticker); // adjusted before 0.6: only the distances are known
    if (d) {
      const lv = calc.levelsFromPct(price, S.side, d.slPct, d.tpPct, tick());
      S.stop = lv.stop;
      S.target = lv.target;
      S.auto = false;
    } else {
      S.stop = price;
      S.target = price;
      S.auto = true;
    }
    return false;
  }

  // Saved levels can be far from the current price, off the screen: say why nothing is at
  // the price and how to get the lines back there.
  function toastRestored() {
    ctx.overlay.toast(`${S.ticker}: уровни восстановлены · прицел — вход к цене`);
  }

  function buildLines() {
    if (lines) lines.remove();
    lines = new Lines(ctx.bridge.chart(), ctx.bridge.doc, {
      onMove: onLineMove,
      onClose: deactivate,
      // tradingview.com makes the lines asynchronously: a failure shows up here, not in activate().
      onFail(e) {
        console.warn('[R/R] createOrderLine failed', e);
        deactivate();
        if (ctx) ctx.overlay.toast('Не удалось нарисовать линии на графике');
      },
    });
    S.ticker = ctx.bridge.ticker();
    S.needSpace = true;
  }

  // ---------- activation ----------

  function activate() {
    if (!ctx) return;
    const price = ctx.bridge.lastPrice();
    if (price == null) { ctx.overlay.toast('Нет цены — график ещё грузится'); return; }
    loadSizing(price);
    const restored = placeLevels(round(price));
    try {
      buildLines();
    } catch (e) {
      console.warn('[R/R] createOrderLine failed', e);
      ctx.overlay.toast('Не удалось нарисовать линии на графике');
      return;
    }
    S.active = true;
    if (restored) toastRestored();
    startLoop();
  }

  function deactivate() {
    S.active = false;
    S.rebuildAt = 0;
    if (lines) { lines.remove(); lines = null; }
    stopLoop();
    if (ctx) ctx.overlay.update(viewState());
  }

  function toggle() {
    S.active ? deactivate() : activate();
  }

  // ---------- events from lines and overlay ----------

  function onLineMove(name, price, final) {
    if (!Number.isFinite(price)) return;
    const p = round(price);
    if (name === 'entry') moveEntry(p);
    else if (name === 'stop') S.stop = p;
    else if (name === 'target') S.target = p;
    if (final) rememberLevels();
  }

  // A SL / TP still on the entry (not pulled out yet) goes along with it; placed ones stay.
  function moveEntry(p) {
    if (S.stop === S.entry) S.stop = p;
    if (S.target === S.entry) S.target = p;
    S.entry = p;
  }

  const overlayHandlers = {
    onToggle: toggle,
    onClose: deactivate,
    onStep(dir, fine) {
      setQty(calc.stepQty(S.qty, dir * (fine ? fineStep() : S.step), fineStep(), QD));
    },
    onQty: (n) => setQty(clampQty(n)),
    onSide() {
      if (S.entry != null) {
        const m = calc.mirror(S.entry, S.stop, S.target, tick());
        S.stop = m.stop;
        S.target = m.target;
      }
      S.side = -S.side;
      settings.save({ side: S.side });
      if (!S.auto) saveLevels(); // this ticker's own levels: remembered mirrored, with the new side
    },
    // → Price: entry jumps to the current price, SL and TP pulled out of it stay where they
    // are. Levels the user placed are remembered as they now stand; an untouched ticker
    // stays untouched (opens at the price next time).
    onPrice() {
      const live = ctx.bridge.lastPrice();
      if (live == null || S.rebuildAt) return;
      moveEntry(round(live));
      if (!S.auto) saveLevels();
    },
    // Reset button: SL and TP onto the entry line, wherever the entry is (above or below
    // the price alike). From there they are pulled out by the ears, see placeControls().
    // Remembered for the ticker like any placement by hand.
    onReset() {
      if (S.rebuildAt || S.entry == null || ctx.bridge.ticker() !== S.ticker) {
        ctx.overlay.toast('График переключается на другой тикер — подождите секунду');
        return;
      }
      S.stop = S.entry;
      S.target = S.entry;
      rememberLevels();
      ctx.overlay.toast('SL и TP — на входе: вытягивайте их за ушки над и под подписью');
    },
    // An ear is being dragged: y is where its level's line goes, in pane px.
    onEar(name, y, final) {
      if (S.rebuildAt || !lines) return;
      onLineMove(name, ctx.bridge.yToPrice(y), final);
    },
    onForm() {
      // Qty belongs to S.ticker. Right after a symbol switch the chart is already on the new
      // one: don't hand the old coin's Qty to the new market (10000 DOGE → 10000 TSLA).
      if (S.rebuildAt || ctx.bridge.ticker() !== S.ticker) {
        ctx.overlay.toast('График переключается на другой тикер — подождите секунду');
        return;
      }
      const base = site.base(S.ticker);
      const r = orderForm.fillQty(S.side, fmtQty(S.qty), base);
      const btn = S.side > 0 ? 'Buy' : 'Sell';
      ctx.overlay.toast(
        r.ok ? `Qty ${fmtQty(S.qty)}${r.unit ? ' ' + r.unit : ''} → форма, жмите ${btn}`
        : r.reason === 'market' ? `Форма ордера на ${r.unit}, а график — ${base}`
        : r.reason === 'unit' ? `Размер в форме — в ${r.unit}, переключите на ${base}`
        : 'Поле Qty в форме ордера не найдено');
    },
    onSettings(patch) {
      if (patch.step != null) {
        S.step = clampStep(patch.step);
        delete patch.step;
        setQty(clampQty(S.qty));
      }
      // Labels moved to the right: make room for them there, as on activation.
      if (patch.labelSide === 'right' && settings.load().labelSide !== 'right') S.needSpace = true;
      ctx.overlay.settings = settings.save(patch);
    },
  };

  function setQty(n) {
    S.qty = n;
    settings.saveSizing(S.ticker, S.qty, S.step);
  }

  // ---------- render loop ----------

  function viewState() {
    return { active: S.active, qty: fmtQty(S.qty), side: S.side, step: fmtQty(S.step) };
  }

  function render(live) {
    const r = calc.compute({
      // Live price to the tick like the entry: some feeds carry extra decimals (UTEX 387.109).
      // Futures on tradingview.com: Qty in contracts, each worth pointValue per 1.0 of price.
      side: S.side, qty: S.qty * ctx.bridge.pointValue(), entry: S.entry, stop: S.stop, target: S.target,
      last: live != null ? round(live) : null,
    });
    const sideTxt = S.side > 0 ? 'LONG' : 'SHORT';
    // Value for sizing; P&L shows how far the price has moved off the planned entry.
    const entryText = `${sideTxt} @ ${fmtPrice(S.entry)} · ${fmtMoney(r.value)}`
      + (r.live != null ? ` · P&L ${fmtMoney(r.live, true)}` : '');
    lines.set('entry', { price: S.entry, text: entryText, qty: fmtQty(S.qty) });
    // On the entry (↺): not drawn under Entry's label, the ears stand in for them.
    lines.set('stop', {
      hidden: S.stop === S.entry,
      price: S.stop,
      text: `SL ${fmtPrice(S.stop)} (${calc.fmtPct(r.atStopPct)})`,
      qty: fmtMoney(r.atStop, true),
    });
    lines.set('target', {
      hidden: S.target === S.entry,
      price: S.target,
      text: `TP ${fmtPrice(S.target)} (${calc.fmtPct(r.atTargetPct)})` + (r.rr != null ? ` · R:R ${r.rr.toFixed(2)}` : ''),
      qty: fmtMoney(r.atTarget, true),
    });
    return r;
  }

  function frame() {
    raf = 0;
    if (!S.active || !ctx) return;
    const br = ctx.bridge;
    const now = Date.now();

    // Symbol changed: drop our lines and rebuild at the new price once new data is in.
    const tk = br.ticker();
    if (tk && !S.ticker) S.ticker = tk;
    else if (tk && !S.rebuildAt && tk !== S.ticker) {
      if (lines) { lines.remove(); lines = null; }
      S.rebuildAt = now + SYMBOL_FALLBACK_MS;
    }

    if (S.rebuildAt) {
      if (now >= S.rebuildAt) rebuildForNewSymbol();
    } else {
      if (syncDecimals()) {
        // Precision arrived late or differs from the guess: snap step and Qty to it.
        S.step = clampStep(S.step);
        setQty(clampQty(S.qty));
      }
      const live = br.lastPrice();
      if (lines && lines.broken) { try { buildLines(); } catch (e) { /* retry next frame */ } }
      const r = lines && S.entry != null ? render(live) : null;
      placeControls(r);
    }
    ctx.overlay.update(viewState());
    raf = ctx.bridge.win.requestAnimationFrame(frame);
  }

  // The ± pill goes beside the Entry label (on its inner side) and avoids covering any line
  // label. Labels sit at the price scale or the left edge (settings.labelSide).
  // r: numbers from render(); SL/TP scrolled off the pane get repeated in the dock.
  function placeControls(r) {
    const br = ctx.bridge;
    const rect = br.paneRect();
    ctx.overlay.placeDock(rect);
    const yE = br.priceToY(S.entry);
    const yS = br.priceToY(S.stop);
    const yT = br.priceToY(S.target);
    if (rect && r) {
      const off = (y) => y == null || y < 0 || y > rect.height;
      const parts = [];
      if (off(yS)) parts.push({ cls: 'loss', text: 'SL ' + fmtMoney(r.atStop, true) });
      if (off(yT)) parts.push({ cls: 'gain', text: 'TP ' + fmtMoney(r.atTarget, true) });
      ctx.overlay.setSummary(parts);
    }
    if (!rect || !lines) {
      ctx.overlay.placeEars(null);
      return ctx.overlay.placePill(rect, yE);
    }
    const left = settings.load().labelSide === 'left';
    lines.place(rect.width, left);
    const boxes = [
      lines.bodyBox('entry', rect.width, yE),
      lines.bodyBox('stop', rect.width, yS),
      lines.bodyBox('target', rect.width, yT),
    ];
    if (S.needSpace) makeRoomForLabels(rect, boxes);
    // SL / TP on (or right next to) the entry hide their labels under Entry's: ears above and
    // below the Entry label pull them out. Above: TP for a long, SL for a short.
    const up = S.side > 0 ? 'target' : 'stop';
    const down = S.side > 0 ? 'stop' : 'target';
    const yOf = { stop: yS, target: yT };
    const ears = ctx.overlay.placeEars(rect, boxes[0], yE, left,
      { up: { name: up, y: yOf[up] }, down: { name: down, y: yOf[down] } });
    // On the left the labels are over history candles anyway: no empty zone to prefer.
    ctx.overlay.placePill(rect, yE, boxes[0], boxes.concat(ears), left ? null : br.freeZoneX(), left);
  }

  // Once per placement: scroll the chart so the labels (at the price scale) sit in the
  // empty space right of the last candle instead of on top of it.
  function makeRoomForLabels(rect, boxes) {
    S.needSpace = false;
    const c = settings.load();
    if (c.autoSpace === false || c.labelSide === 'left') return;
    const span = (b) => (b ? rect.width - b.left : 0);
    // The qty pill sits beside the Entry label, so that row needs the pill's width too.
    const need = Math.max(span(boxes[1]), span(boxes[2]), span(boxes[0]) + 6 + ctx.overlay.pillWidth());
    if (need > 0) ctx.bridge.ensureRightSpace(need + 16);
  }

  function rebuildForNewSymbol() {
    const price = ctx.bridge.lastPrice();
    S.rebuildAt = 0;
    if (price == null) { S.rebuildAt = Date.now() + 500; return; }
    loadSizing(price);
    const restored = placeLevels(round(price));
    try { buildLines(); } catch (e) { S.rebuildAt = Date.now() + 500; return; }
    if (restored) toastRestored();
  }

  function startLoop() {
    if (!raf && ctx) raf = ctx.bridge.win.requestAnimationFrame(frame);
  }

  function stopLoop() {
    if (raf && ctx) ctx.bridge.win.cancelAnimationFrame(raf);
    raf = 0;
  }

  // ---------- chart lifecycle ----------

  function onKey(e) {
    if (e.altKey && e.shiftKey && e.code === 'KeyR') {
      e.preventDefault();
      e.stopImmediatePropagation();
      toggle();
    }
  }

  function setup(bridge) {
    const overlay = new Overlay(bridge.doc, overlayHandlers);
    overlay.settings = settings.load();
    ctx = { bridge, overlay, unsubs: [] };

    // New data after a symbol change: rebuild right away instead of waiting for the fallback.
    ctx.unsubs.push(bridge.subscribe('onDataLoaded', () => {
      if (S.active && S.rebuildAt) S.rebuildAt = Date.now();
    }));

    // Keys pressed inside the chart iframe. On tradingview.com the chart is this page, where
    // the document listener below already has them.
    if (bridge.win !== window) {
      bridge.win.addEventListener('keydown', onKey, true);
      ctx.unsubs.push(() => { try { bridge.win.removeEventListener('keydown', onKey, true); } catch (e) { /* gone */ } });
    }

    const placeDock = () => overlay.placeDock(bridge.paneRect());
    placeDock();
    bridge.win.addEventListener('resize', placeDock);
    ctx.unsubs.push(() => { try { bridge.win.removeEventListener('resize', placeDock); } catch (e) { /* gone */ } });
    // tradingview.com: the watchlist and the bottom panels resize the chart, not the window.
    if (typeof bridge.win.ResizeObserver === 'function') {
      const ro = new bridge.win.ResizeObserver(placeDock);
      ro.observe(bridge.paneEl());
      ctx.unsubs.push(() => ro.disconnect());
    }

    overlay.update(viewState());
    if (S.active) {
      // Iframe was replaced while the tool was on, or (tradingview.com) another chart of the
      // layout was made active: bring it back there.
      S.active = false;
      activate();
    }
  }

  function teardown() {
    stopLoop();
    if (lines) { lines.remove(); lines = null; }
    if (ctx) {
      ctx.unsubs.forEach((f) => f());
      try { ctx.overlay.destroy(); } catch (e) { /* iframe gone */ }
    }
    ctx = null;
  }

  function boot() {
    if (ctx) {
      if (ctx.bridge.alive()) {
        ctx.overlay.placeDock(ctx.bridge.paneRect());
        return;
      }
      const wasActive = S.active;
      teardown();
      S.active = wasActive;
    }
    const bridge = B.find();
    if (!bridge || bridge.lastPrice() == null || !bridge.paneEl()) return; // chart not ready yet
    setup(bridge);
  }

  document.addEventListener('keydown', onKey, true);
  window.addEventListener('pagehide', teardown);
  const bootTimer = setInterval(boot, BOOT_POLL_MS);
  boot();

  // Called by the toolbar icon (background.js).
  NS.toggle = toggle;

  // DevTools helpers: __utexRR.debug(), __utexRR.stop() (removes everything, allows re-inject).
  NS.debug = () => ({ state: Object.assign({}, S), hasChart: !!ctx, hasLines: !!lines });
  NS.stop = () => {
    clearInterval(bootTimer);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('pagehide', teardown);
    teardown();
    NS.started = false;
  };
})();
