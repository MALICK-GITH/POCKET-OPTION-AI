// bot.mjs — moteur de bot pour PO Terminal
// Stratégie par défaut : croisement de deux EMA sur clôtures de bougies.
// Démo par défaut ; le réel exige un opt-in explicite (config.allowReal + serveur ALLOW_REAL).
import { EventEmitter } from "node:events";
import fs from "node:fs";

/* ---------- fonctions pures (réutilisées par le backtest) ---------- */

export function buildCandles(ticks, period) {
  const map = new Map();
  for (const [ts, price] of ticks || []) {
    const k = Math.floor(ts / period) * period;
    const c = map.get(k);
    if (!c) map.set(k, { t: k, o: price, h: price, l: price, c: price });
    else {
      if (price > c.h) c.h = price;
      if (price < c.l) c.l = price;
      c.c = price;
    }
  }
  return [...map.values()].sort((a, b) => a.t - b.t);
}

export function ema(values, n) {
  if (!values.length) return null;
  const k = 2 / (n + 1);
  let e = values[0];
  for (let i = 1; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}

// closed : bougies clôturées, la dernière étant celle qui vient de fermer.
// Retourne "call" | "put" | null (croisement uniquement).
export function emaCrossSignal(closed, fast, slow) {
  if (!closed || closed.length < slow + 2) return null;
  const closes = closed.map((c) => c.c);
  const prev = closes.slice(0, -1);
  const fPrev = ema(prev, fast);
  const sPrev = ema(prev, slow);
  const fNow = ema(closes, fast);
  const sNow = ema(closes, slow);
  if (fPrev <= sPrev && fNow > sNow) return "call";
  if (fPrev >= sPrev && fNow < sNow) return "put";
  return null;
}

/* ---------- configuration ---------- */

export const DEFAULT_CONFIG = {
  asset: "EURUSD_otc",
  period: 60,
  account: "demo",
  stake: 1,
  fast: 3,
  slow: 8,
  minPayout: 70,
  martingale: 0,          // nombre de crans (0 = désactivé)
  martingaleFactor: 2,
  cooldownCandles: 0,     // bougies à attendre après une clôture (en plus de la suivante)
  takeProfit: 0,          // $ — 0 = désactivé
  stopLoss: 10,           // $ — perte max session
  maxTrades: 20,
  maxConsecutiveLosses: 4,
  allowReal: false,
};

export function validateConfig(input, { allowRealGlobal = false } = {}) {
  const c = { ...DEFAULT_CONFIG, ...(input || {}) };
  c.asset = String(c.asset || "").trim();
  if (!c.asset) throw new Error("asset manquant");
  c.period = Number(c.period);
  if (![60, 120, 180, 300, 600, 900].includes(c.period)) c.period = 60;
  c.account = c.account === "real" ? "real" : "demo";
  c.stake = Number(c.stake);
  if (!(c.stake > 0)) throw new Error("mise invalide");
  c.fast = Math.max(2, Math.floor(Number(c.fast) || DEFAULT_CONFIG.fast));
  c.slow = Math.max(c.fast + 1, Math.floor(Number(c.slow) || DEFAULT_CONFIG.slow));
  c.minPayout = Math.max(0, Number(c.minPayout) || 0);
  c.martingale = Math.max(0, Math.min(5, Math.floor(Number(c.martingale) || 0)));
  c.martingaleFactor = Math.max(1, Number(c.martingaleFactor) || 2);
  c.cooldownCandles = Math.max(0, Math.floor(Number(c.cooldownCandles) || 0));
  c.takeProfit = Math.max(0, Number(c.takeProfit) || 0);
  c.stopLoss = Math.max(0, Number(c.stopLoss) || 0);
  c.maxTrades = Math.max(1, Math.floor(Number(c.maxTrades) || 20));
  c.maxConsecutiveLosses = Math.max(0, Math.floor(Number(c.maxConsecutiveLosses) || 0));
  c.allowReal = c.allowReal === true;
  if (c.account === "real" && !(c.allowReal && allowRealGlobal)) {
    throw new Error("trading réel désactivé pour le bot (allowReal + PO_ALLOW_REAL requis)");
  }
  return c;
}

/* ---------- moteur ---------- */

export class Bot extends EventEmitter {
  constructor({ placeOrder, getPayout, getBalance, journalPath, allowRealGlobal = false } = {}) {
    super();
    this.placeOrder = placeOrder || (() => { throw new Error("placeOrder absent"); });
    this.getPayout = getPayout || (() => 0);
    this.getBalance = getBalance || (() => null);
    this.journalPath = journalPath || null;
    this.allowRealGlobal = !!allowRealGlobal;

    this.running = false;
    this.config = null;
    this.closed = [];        // bougies clôturées
    this.forming = null;     // bougie en cours
    this.pending = null;     // ordre envoyé, en attente de confirmation
    this.active = null;      // position ouverte (id confirmé)
    this.readyAt = 0;        // timestamp de bougie avant lequel on ne trade pas
    this.lastSignal = null;
    this.lastOutcome = null;
    this.stopReason = null;
    this.stats = this._emptyStats();
    this.recentLog = [];
  }

  _emptyStats() {
    return {
      trades: 0, wins: 0, losses: 0, pnl: 0,
      consecutiveLosses: 0, step: 0,
      startedAt: null, stoppedAt: null,
      startBalance: null,
    };
  }

  log(line) {
    const stamped = `${new Date().toLocaleTimeString("fr-FR", { hour12: false })} ${line}`;
    this.recentLog.push(stamped);
    if (this.recentLog.length > 60) this.recentLog.shift();
    this.emit("log", stamped);
  }

  journal(rec) {
    if (!this.journalPath) return;
    try {
      fs.appendFileSync(this.journalPath, JSON.stringify({ ts: new Date().toISOString(), ...rec }) + "\n", "utf8");
    } catch { /* journal best-effort */ }
  }

  start(input) {
    const c = validateConfig(input, { allowRealGlobal: this.allowRealGlobal });
    if (this.running) throw new Error("bot déjà en cours");
    this.config = c;
    this.running = true;
    this.closed = [];
    this.forming = null;
    this.pending = null;
    this.active = null;
    this.readyAt = 0;
    this.lastSignal = null;
    this.lastOutcome = null;
    this.stopReason = null;
    this.recentLog = [];
    this.stats = this._emptyStats();
    this.stats.startedAt = Date.now();
    const bal = this.getBalance();
    this.stats.startBalance = bal && typeof bal.balance === "number" ? bal.balance : null;
    this.log(`▶ bot démarré ${c.account.toUpperCase()} · ${c.asset} ${c.period}s · EMA ${c.fast}/${c.slow} · mise ${c.stake}$ · max ${c.maxTrades} trades`);
    this.journal({ type: "start", config: c });
    this.emitState();
    return this.snapshot();
  }

  stop(reason = "arrêt manuel") {
    if (!this.running && !this.config) return this.snapshot();
    const wasRunning = this.running;
    this.running = false;
    this.pending = null;
    this.stopReason = reason;
    if (wasRunning) {
      this.stats.stoppedAt = Date.now();
      this.log(`■ bot arrêté — ${reason} · ${this.stats.trades} trades · P&L ${this.stats.pnl >= 0 ? "+" : ""}${this.stats.pnl.toFixed(2)}$`);
      this.journal({ type: "stop", reason, stats: this.stats });
    }
    this.emitState();
    return this.snapshot();
  }

  /* ----- flux marché ----- */

  feedHistory(h) {
    if (!this.running || !this.config || !h) return;
    if (h.asset !== this.config.asset || Number(h.period) !== this.config.period) return;
    const candles = buildCandles(h.history || [], this.config.period);
    if (!candles.length) return;
    this.forming = { ...candles[candles.length - 1] };
    this.closed = candles.slice(0, -1);
    if (this.closed.length > 240) this.closed = this.closed.slice(-240);
    this.log(`historique ${h.asset} ${h.period}s — ${this.closed.length} bougies clôturées`);
    this.emitState();
  }

  feedTicks(rows) {
    if (!this.running || !this.config) return;
    for (const row of rows || []) {
      if (!Array.isArray(row) || row[0] !== this.config.asset) continue;
      this.onTick(Number(row[1]), Number(row[2]));
    }
  }

  onTick(ts, price) {
    if (!isFinite(ts) || !isFinite(price)) return;
    const period = this.config.period;
    const k = Math.floor(ts / period) * period;
    if (!this.forming) {
      this.forming = { t: k, o: price, h: price, l: price, c: price };
      return;
    }
    if (k > this.forming.t) {
      const closedCandle = this.forming;
      this.closed.push(closedCandle);
      if (this.closed.length > 240) this.closed.shift();
      this.forming = { t: k, o: price, h: price, l: price, c: price };
      this.onCandleClose(closedCandle);
      return;
    }
    if (k === this.forming.t) {
      if (price > this.forming.h) this.forming.h = price;
      if (price < this.forming.l) this.forming.l = price;
      this.forming.c = price;
    }
  }

  onCandleClose(closedCandle) {
    const c = this.config;
    const lookback = this.closed.slice(-(c.slow + 6));
    const signal = emaCrossSignal(lookback, c.fast, c.slow);
    this.lastSignal = {
      candle: closedCandle.t,
      close: closedCandle.c,
      signal,
      fast: ema(lookback.map((x) => x.c), c.fast),
      slow: ema(lookback.map((x) => x.c), c.slow),
    };
    this.emitState();
    if (!signal) return;
    if (this.active || this.pending) return;
    if (this.forming.t < this.readyAt) return;
    if (this.stats.trades >= c.maxTrades) return this.stop("max-trades");
    const payout = Number(this.getPayout(c.asset)) || 0;
    if (payout < c.minPayout) {
      this.log(`signal ${signal} ignoré — payout ${payout}% < ${c.minPayout}%`);
      return;
    }
    this.place(signal);
  }

  place(action) {
    const c = this.config;
    const stake = Number((c.stake * Math.pow(c.martingaleFactor, this.stats.step)).toFixed(2));
    const requestId = Math.floor(Date.now() / 1000) % 1000000 * 1000 + Math.floor(Math.random() * 1000);
    this.pending = { requestId, action, stake, candle: this.forming?.t ?? 0, ts: Date.now() };
    try {
      this.placeOrder(c.account, { asset: c.asset, amount: stake, action, time: c.period, requestId });
      this.log(`→ ordre ${action.toUpperCase()} ${c.asset} ${stake}$ (cran ${this.stats.step}) #${requestId}`);
    } catch (e) {
      this.pending = null;
      this.log(`✗ envoi impossible: ${e.message}`);
    }
    this.emitState();
  }

  /* ----- retours du serveur ----- */

  onOpenOk(d) {
    if (!this.pending || !d) return;
    if (d.requestId !== this.pending.requestId) return;
    const p = this.pending;
    this.pending = null;
    this.active = {
      id: d.id,
      requestId: p.requestId,
      action: p.action,
      stake: p.stake,
      openTs: d.openTimestamp,
      closeTs: d.closeTimestamp,
      openPrice: d.openPrice,
      percentProfit: d.percentProfit,
    };
    this.journal({ type: "open", id: d.id, action: p.action, stake: p.stake, asset: d.asset, openPrice: d.openPrice, openTs: d.openTimestamp, closeTs: d.closeTimestamp });
    this.log(`✓ ouvert #${p.requestId} ${p.action.toUpperCase()} ${p.stake}$ @ ${d.openPrice}`);
    this.emit("trade", { phase: "open", ...this.active });
    this.emitState();
  }

  onOpenFail(d) {
    if (!this.pending) return;
    if (d && d.requestId != null && d.requestId !== this.pending.requestId) return;
    const p = this.pending;
    this.pending = null;
    this.readyAt = (this.forming?.t ?? 0) + this.config.period;
    this.log(`✗ ordre refusé #${p.requestId} ` + JSON.stringify(d || {}).slice(0, 100));
    this.emitState();
  }

  onClosed(deals) {
    if (!this.active) return;
    const deal = (deals || []).find((x) => x && x.id === this.active.id);
    if (!deal) return;
    this.settle(deal);
  }

  settle(deal) {
    const c = this.config;
    const a = this.active;
    const profit = Number(deal.profit) || 0;
    const win = profit > 0;
    this.stats.trades++;
    if (win) this.stats.wins++; else this.stats.losses++;
    this.stats.pnl = Number((this.stats.pnl + profit).toFixed(2));
    this.stats.consecutiveLosses = win ? 0 : this.stats.consecutiveLosses + 1;
    this.lastOutcome = { win, profit, action: a.action, stake: a.stake, id: a.id, asset: c.asset, closePrice: deal.closePrice };
    this.active = null;
    this.readyAt = (this.forming?.t ?? 0) + c.period * (1 + c.cooldownCandles);
    this.journal({ type: "close", id: a.id, action: a.action, stake: a.stake, profit, openPrice: a.openPrice, closePrice: deal.closePrice, pnl: this.stats.pnl });
    this.log(`${win ? "✓" : "✗"} ${a.action.toUpperCase()} ${a.stake}$ → ${profit >= 0 ? "+" : ""}${profit.toFixed(2)}$ · P&L ${this.stats.pnl >= 0 ? "+" : ""}${this.stats.pnl.toFixed(2)}$`);
    this.emit("trade", { phase: "close", ...this.lastOutcome });

    // martingale
    let martingaleDead = false;
    if (win) this.stats.step = 0;
    else if (c.martingale > 0) {
      if (this.stats.step >= c.martingale) martingaleDead = true;
      else this.stats.step++;
    }

    // garde-fous
    if (martingaleDead) return this.stop("martingale épuisée");
    if (c.maxConsecutiveLosses > 0 && this.stats.consecutiveLosses >= c.maxConsecutiveLosses) return this.stop("pertes consécutives");
    if (c.stopLoss > 0 && this.stats.pnl <= -c.stopLoss) return this.stop("stop-loss");
    if (c.takeProfit > 0 && this.stats.pnl >= c.takeProfit) return this.stop("take-profit");
    if (this.stats.trades >= c.maxTrades) return this.stop("max-trades");
    this.emitState();
  }

  /* ----- état ----- */

  snapshot() {
    return {
      running: this.running,
      config: this.config,
      stats: { ...this.stats, winRate: this.stats.trades ? Math.round((this.stats.wins / this.stats.trades) * 100) : 0 },
      active: this.active ? { ...this.active } : null,
      pending: this.pending ? { ...this.pending } : null,
      candles: this.closed.length,
      forming: this.forming ? { ...this.forming } : null,
      lastSignal: this.lastSignal ? { ...this.lastSignal } : null,
      lastOutcome: this.lastOutcome ? { ...this.lastOutcome } : null,
      stopReason: this.stopReason,
      recentLog: this.recentLog.slice(-12),
    };
  }

  emitState() { this.emit("state", this.snapshot()); }
}
