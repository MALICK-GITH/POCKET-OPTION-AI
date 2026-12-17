/* app.js — PO Terminal (UI) */
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  const state = {
    assets: [],
    current: null,
    period: 60,
    candles: [],
    lastPrice: null,
    connected: false,
    tickCount: 0,
    clockOffset: 0,
    cw: 0,
    ch: 0,
    dpr: 1,
    account: "demo",
    allowRealTrading: false,
    accounts: {
      demo: { connected: false, balance: null, opened: [], closed: [], error: null },
      real: { connected: false, balance: null, opened: [], closed: [], error: null },
    },
  };

  /* ---------- formats ---------- */
  function fmtPrice(p) {
    const n = Number(p);
    if (!isFinite(n)) return "—";
    if (n >= 1000) return n.toFixed(2);
    if (n >= 100) return n.toFixed(3);
    if (n >= 10) return n.toFixed(4);
    return n.toFixed(5);
  }
  const fmtMoney = (n) => (Number(n) || 0).toFixed(2);
  const fmtBal = (b) => (b && b.balance != null ? fmtMoney(b.balance) + " $" : "—");
  const fmtDur = (s) => {
    s = Math.max(0, Math.round(s));
    if (s >= 3600) return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
    return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
  };
  const fmtHHMM = (ts) => {
    const d = new Date(ts * 1000);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  };
  const fmtHMS = (ts) => {
    const d = new Date(ts * 1000);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
  };

  /* ---------- toasts / log ---------- */
  function toast(msg, kind = "ok") {
    const el = document.createElement("div");
    el.className = `toast ${kind}`;
    el.textContent = msg;
    $("toasts").appendChild(el);
    setTimeout(() => { el.remove(); }, 3600);
  }
  function log(msg) {
    const el = $("log");
    const line = document.createElement("div");
    const t = document.createElement("span");
    t.className = "t";
    t.textContent = new Date().toLocaleTimeString("fr-FR", { hour12: false }) + " ";
    line.appendChild(t);
    line.appendChild(document.createTextNode(msg));
    el.appendChild(line);
    while (el.childNodes.length > 80) el.removeChild(el.firstChild);
    el.scrollTop = el.scrollHeight;
  }

  /* ---------- comptes ---------- */
  const activeAcc = () => state.accounts[state.account];

  function updateStatusLine() {
    const d = state.accounts.demo.connected, r = state.accounts.real.connected;
    $("dot").className = "dot " + (d ? "on" : "off");
    $("statusText").textContent = d ? (r ? "connecté · démo + réel" : "connecté · démo") : "démo hors ligne";
  }

  function updateTicketMode() {
    const real = state.account === "real";
    const locked = real && !state.allowRealTrading;
    $("btnCall").disabled = locked;
    $("btnPut").disabled = locked;
    const hint = $("ticketHint");
    if (real && locked) hint.textContent = "RÉEL — lecture seule (observation).";
    else if (real) hint.textContent = "⚠ Compte RÉEL — argent réel engagé.";
    else hint.textContent = "Démo — argent fictif.";
    hint.className = "hint" + (real ? " real" : "");
  }

  function renderAccountUI() {
    for (const b of document.querySelectorAll("#acctSwitch button")) b.classList.toggle("on", b.dataset.account === state.account);
    document.body.dataset.account = state.account;
    $("balLabel").textContent = state.account === "demo" ? "Solde démo" : "Solde réel";
    $("balance").textContent = fmtBal(activeAcc().balance);
    renderOpened();
    renderClosed();
    updateTicketMode();
    updateStatusLine();
  }

  function renderBalance() {
    if (state.account === "demo") $("balLabel").textContent = "Solde démo";
    else $("balLabel").textContent = "Solde réel";
    $("balance").textContent = fmtBal(activeAcc().balance);
  }

  function switchAccount(name) {
    if (!state.accounts[name] || name === state.account) return;
    state.account = name;
    renderAccountUI();
    log("compte actif : " + name.toUpperCase());
  }

  /* ---------- header ---------- */
  function updateHeader() {
    const a = state.assets.find((x) => x.symbol === state.current);
    $("symName").textContent = state.current || "Aucun actif";
    $("symMeta").textContent = a ? `${a.name} · ${a.category} · payout ${a.payout}%` : "sélectionne un actif à gauche";
  }

  /* ---------- assets list ---------- */
  function markActive() {
    for (const el of document.querySelectorAll(".asset")) {
      el.classList.toggle("active", el.dataset.symbol === state.current);
    }
  }
  function renderAssets() {
    const q = ($("search").value || "").trim().toLowerCase();
    const list = $("assetList");
    const items = state.assets.filter(
      (a) => !q || a.symbol.toLowerCase().includes(q) || (a.name || "").toLowerCase().includes(q) || (a.category || "").toLowerCase().includes(q)
    );
    list.innerHTML = "";
    if (!items.length) {
      const d = document.createElement("div");
      d.className = "empty";
      d.textContent = state.assets.length ? "Aucun résultat." : "Chargement des actifs…";
      list.appendChild(d);
      return;
    }
    const frag = document.createDocumentFragment();
    for (const a of items) {
      const el = document.createElement("div");
      el.className = "asset" + (a.symbol === state.current ? " active" : "");
      el.dataset.symbol = a.symbol;
      el.title = `${a.name} · ${a.category}`;
      const left = document.createElement("div");
      left.className = "a-left";
      const s = document.createElement("div");
      s.className = "sym";
      s.textContent = a.symbol;
      const n = document.createElement("div");
      n.className = "nm";
      n.textContent = a.name || a.category || "";
      left.append(s, n);
      const pay = document.createElement("div");
      pay.className = "payout " + (a.payout >= 85 ? "hi" : a.payout >= 70 ? "mid" : "");
      pay.textContent = a.payout + "%";
      el.append(left, pay);
      frag.appendChild(el);
    }
    list.appendChild(frag);
  }

  async function selectAsset(symbol) {
    if (!symbol || symbol === state.current) return;
    state.current = symbol;
    state.candles = [];
    state.lastPrice = null;
    state.tickCount = 0;
    markActive();
    updateHeader();
    updateQuote();
    $("lastTick").textContent = "Chargement de l'historique…";
    requestDraw();
    try {
      const r = await fetch("/api/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ asset: symbol, period: state.period }),
      });
      if (!r.ok) toast("Abonnement refusé", "err");
    } catch {
      toast("Serveur injoignable", "err");
    }
    log(`abonnement ${symbol} · ${state.period}s`);
  }

  /* ---------- candles ---------- */
  function buildCandles(ticks, period) {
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
    return [...map.values()].sort((a, b) => a.t - b.t).slice(-180);
  }

  function onTick(ts, price) {
    state.tickCount++;
    state.lastPrice = price;
    state.clockOffset = ts - Date.now() / 1000;
    const k = Math.floor(ts / state.period) * state.period;
    const last = state.candles[state.candles.length - 1];
    if (!last || k > last.t) {
      state.candles.push({ t: k, o: price, h: price, l: price, c: price });
      if (state.candles.length > 180) state.candles.shift();
    } else if (k === last.t) {
      if (price > last.h) last.h = price;
      if (price < last.l) last.l = price;
      last.c = price;
    }
    updateQuote();
    $("lastTick").textContent = `${state.current} · ${fmtPrice(price)} · ${fmtHMS(ts)} · ${state.tickCount} ticks`;
    requestDraw();
  }

  function updateQuote() {
    const p = $("price");
    if (state.lastPrice == null) {
      p.textContent = "—";
      $("priceDelta").textContent = "—";
      $("priceDelta").className = "delta";
      return;
    }
    p.textContent = fmtPrice(state.lastPrice);
    const first = state.candles[0];
    const ref = first ? first.o : state.lastPrice;
    const pct = ref ? ((state.lastPrice - ref) / ref) * 100 : 0;
    const d = $("priceDelta");
    d.textContent = `${pct >= 0 ? "+" : ""}${pct.toFixed(3)}% sur la vue`;
    d.className = "delta " + (pct >= 0 ? "up" : "down");
  }

  /* ---------- chart ---------- */
  const canvas = $("chart");
  const ctx = canvas.getContext("2d");
  let rafPending = false;
  function requestDraw() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => { rafPending = false; draw(); });
  }

  function draw() {
    const wrap = canvas.parentElement;
    const W = wrap.clientWidth, H = wrap.clientHeight;
    if (!W || !H) return;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    state.cw = W; state.ch = H; state.dpr = dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    const padL = 10, padR = 66, padT = 14, padB = 24;
    const plotW = Math.max(10, W - padL - padR);
    const plotH = Math.max(10, H - padT - padB);
    const cs = state.candles;
    const mono = "ui-monospace, Consolas, monospace";

    ctx.font = `10px ${mono}`;
    if (!cs.length) {
      ctx.fillStyle = "#5c6b80";
      ctx.font = `12px "Segoe UI", sans-serif`;
      ctx.fillText(state.current ? "En attente de l'historique…" : "Choisis un actif à gauche.", padL + 8, padT + 26);
      return;
    }

    const n = cs.length;
    let hi = -Infinity, lo = Infinity;
    for (const c of cs) { if (c.h > hi) hi = c.h; if (c.l < lo) lo = c.l; }
    const span = (hi - lo) || (Math.abs(hi) * 0.0005) || 1e-5;
    const top = hi + span * 0.08, bot = lo - span * 0.08;
    const y = (p) => padT + ((top - p) / (top - bot)) * plotH;
    const step = plotW / n;
    const bw = Math.max(2, Math.min(14, step * 0.64));

    // grille + axe des prix
    ctx.textAlign = "left";
    ctx.font = `10px ${mono}`;
    for (let i = 0; i <= 4; i++) {
      const p = bot + ((top - bot) * i) / 4;
      const yy = Math.round(y(p)) + 0.5;
      ctx.strokeStyle = "rgba(255,255,255,0.05)";
      ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(padL + plotW, yy); ctx.stroke();
      ctx.fillStyle = "#7b8aa0";
      ctx.fillText(fmtPrice(p), padL + plotW + 8, yy + 3);
    }

    // axe du temps
    const every = Math.max(1, Math.ceil(n / 7));
    ctx.textAlign = "center";
    ctx.fillStyle = "#5c6b80";
    for (let i = 0; i < n; i++) {
      if (i % every === 0) ctx.fillText(fmtHHMM(cs[i].t), padL + i * step + step / 2, H - 8);
    }
    ctx.textAlign = "left";

    // bougies
    for (let i = 0; i < n; i++) {
      const c = cs[i];
      const x = padL + i * step + step / 2;
      const up = c.c >= c.o;
      const col = up ? "#16c784" : "#ea3943";
      ctx.strokeStyle = col; ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, y(c.h));
      ctx.lineTo(Math.round(x) + 0.5, y(c.l));
      ctx.stroke();
      const yo = y(c.o), yc = y(c.c);
      ctx.fillRect(x - bw / 2, Math.min(yo, yc), bw, Math.max(1, Math.abs(yc - yo)));
    }

    // ligne dernier prix
    const lp = state.lastPrice ?? cs[n - 1].c;
    const yl = Math.round(y(lp)) + 0.5;
    ctx.strokeStyle = "rgba(76,141,255,0.7)";
    ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(padL, yl); ctx.lineTo(padL + plotW, yl); ctx.stroke();
    ctx.setLineDash([]);

    const tag = fmtPrice(lp);
    ctx.font = `700 10px ${mono}`;
    const tw = ctx.measureText(tag).width + 14;
    const ty = Math.min(Math.max(yl - 9, padT - 2), padT + plotH - 18);
    ctx.fillStyle = lp >= cs[n - 1].o ? "#16c784" : "#ea3943";
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(padL + plotW + 4, ty, Math.max(58, tw), 18, 4);
    else ctx.rect(padL + plotW + 4, ty, Math.max(58, tw), 18);
    ctx.fill();
    ctx.fillStyle = "#06131c";
    ctx.fillText(tag, padL + plotW + 11, ty + 13);
  }

  /* ---------- deals ---------- */
  function renderOpened() {
    const box = $("opened");
    const deals = activeAcc().opened || [];
    $("openedCount").textContent = deals.length;
    if (!deals.length) {
      box.innerHTML = `<div class="none">Aucune position en cours.</div>`;
      return;
    }
    const now = Math.floor(Date.now() / 1000 + (state.clockOffset || 0));
    box.innerHTML = "";
    for (const d of deals) {
      const dir = d.command === 0 ? "call" : "put";
      const left = Math.max(0, (d.closeTimestamp || 0) - now);
      const el = document.createElement("div");
      el.className = "deal";
      el.title = d.id || "";
      el.innerHTML =
        `<div><span class="d-sym">${esc(d.asset || "—")}</span> <span class="d-dir ${dir}">${dir === "call" ? "▲ CALL" : "▼ PUT"}</span></div>` +
        `<div class="d-right">${fmtMoney(d.amount)} $</div>` +
        `<div class="d-meta">entrée ${fmtPrice(d.openPrice)} · reste ${fmtDur(left)}</div>` +
        `<div class="d-right d-meta">${esc(d.currency || "")}</div>`;
      box.appendChild(el);
    }
  }

  function renderClosed() {
    const box = $("closed");
    const deals = activeAcc().closed || [];
    if (!deals.length) {
      box.innerHTML = `<div class="none">Aucun résultat récent.</div>`;
      return;
    }
    const list = [...deals].sort((a, b) => (b.closeTimestamp || 0) - (a.closeTimestamp || 0)).slice(0, 8);
    box.innerHTML = "";
    for (const d of list) {
      const dir = d.command === 0 ? "call" : "put";
      const win = (d.profit || 0) >= 0;
      const el = document.createElement("div");
      el.className = "deal";
      el.innerHTML =
        `<div><span class="d-sym">${esc(d.asset || "—")}</span> <span class="d-dir ${dir}">${dir === "call" ? "▲" : "▼"}</span></div>` +
        `<div class="d-right ${win ? "win" : "loss"}">${win ? "+" : ""}${fmtMoney(d.profit)} $</div>` +
        `<div class="d-meta">${fmtPrice(d.openPrice)} → ${fmtPrice(d.closePrice)}</div>` +
        `<div class="d-meta" style="text-align:right">${esc((d.closeTime || "").slice(11, 19))}</div>`;
      box.appendChild(el);
    }
  }

  /* ---------- ordres ---------- */
  async function sendOrder(action) {
    if (!state.current) return toast("Choisis d'abord un actif", "warn");
    const accName = state.account;
    if (!activeAcc().connected) return toast(accName === "real" ? "Compte réel non connecté" : "Connexion PocketOption inactive", "err");
    if (accName === "real" && !state.allowRealTrading) return toast("Trading réel désactivé (lecture seule)", "warn");
    const amount = Number($("amount").value);
    const time = Number($("duration").value);
    if (!(amount > 0)) return toast("Montant invalide", "warn");
    if (accName === "real" && !confirm(`Confirmer l'ordre RÉEL ?\n${action.toUpperCase()} ${state.current} · ${amount} $ · ${time} s`)) return;
    $("btnCall").disabled = $("btnPut").disabled = true;
    try {
      const r = await fetch("/api/order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ account: accName, asset: state.current, amount, action, time }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) toast(j.error || "Ordre refusé", "err");
      else log(`→ openOrder ${accName.toUpperCase()} ${action.toUpperCase()} ${state.current} ${amount}$ ${time}s`);
    } catch {
      toast("Serveur injoignable", "err");
    }
    setTimeout(updateTicketMode, 700);
  }

  /* ---------- bot ---------- */
  function renderBot(b) {
    if (!b) return;
    state.bot = b;
    const on = !!b.running;
    $("botState").textContent = on ? "en course" : "arrêté";
    $("botState").className = "count" + (on ? " on" : "");
    $("btnBotStart").disabled = on;
    $("btnBotStop").disabled = !on;
    const s = b.stats || {};
    const parts = [
      `${s.trades || 0} trades`,
      `${s.wins || 0}W/${s.losses || 0}L`,
      s.trades ? `${s.winRate}%` : null,
      `P&L ${(s.pnl || 0) >= 0 ? "+" : ""}${fmtMoney(s.pnl || 0)}$`,
    ];
    if (b.config?.martingale) parts.push(`cran ${s.step || 0}/${b.config.martingale}`);
    parts.push(`${b.candles || 0} bougies`);
    if (b.active) parts.push(`pos ${b.active.action.toUpperCase()} ${b.active.stake}$`);
    if (b.pending) parts.push("ordre en vol…");
    if (!on && b.stopReason) parts.push(b.stopReason);
    $("botStats").textContent = parts.filter(Boolean).join(" · ");
    const hint = $("botHint");
    if (on && b.config) hint.textContent = `${b.config.account === "real" ? "RÉEL" : "DÉMO"} · ${b.config.asset} ${b.config.period}s · EMA ${b.config.fast}/${b.config.slow} · SL ${b.config.stopLoss}$ · max ${b.config.maxTrades}`;
    else hint.textContent = "Croisement EMA sur clôture · 1 position à la fois · démo.";
    hint.className = "hint" + (b.config?.account === "real" ? " real" : "");
  }

  async function startBot() {
    if (!state.current) return toast("Choisis d'abord un actif", "warn");
    const acc = state.account;
    if (!activeAcc().connected) return toast("Compte non connecté", "err");
    if (acc === "real") {
      if (!state.allowRealTrading) return toast("Trading réel désactivé (lecture seule)", "warn");
      if (!confirm("Lancer le bot sur le compte RÉEL ?")) return;
    }
    const body = {
      account: acc,
      asset: state.current,
      period: state.period,
      stake: Number($("botStake").value),
      fast: Number($("botFast").value),
      slow: Number($("botSlow").value),
      maxTrades: Number($("botMax").value),
      stopLoss: Number($("botSL").value),
      martingale: Number($("botMart").value),
      allowReal: acc === "real",
    };
    try {
      const r = await fetch("/api/bot/start", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) return toast(j.error || "Démarrage refusé", "err");
      renderBot(j.bot);
      toast(`Bot lancé — ${acc.toUpperCase()} ${state.current}`, "ok");
    } catch {
      toast("Serveur injoignable", "err");
    }
  }

  async function stopBot() {
    try {
      const r = await fetch("/api/bot/stop", { method: "POST" });
      const j = await r.json().catch(() => ({}));
      if (j.bot) renderBot(j.bot);
      toast("Bot arrêté", "warn");
    } catch {
      toast("Serveur injoignable", "err");
    }
  }

  /* ---------- SSE ---------- */
  function handle(msg) {
    switch (msg.type) {
      case "snapshot": {
        state.assets = msg.assets || [];
        renderAssets();
        state.allowRealTrading = !!msg.allowRealTrading;
        if (msg.uid) $("uid").textContent = "uid " + msg.uid;
        if (msg.accounts) {
          for (const k of ["demo", "real"]) {
            const a = msg.accounts[k];
            if (!a) continue;
            state.accounts[k] = {
              connected: !!a.connected,
              balance: a.balance || null,
              opened: a.opened || [],
              closed: a.closed || [],
              error: a.error || null,
            };
          }
        }
        const realBtn = $("acctSwitch").querySelector('[data-account="real"]');
        realBtn.disabled = msg.realAvailable === false;
        if (msg.current) {
          state.current = msg.current;
          state.period = msg.period || 60;
          markActive();
          updateHeader();
          syncPeriodButtons();
        }
        if (msg.history && msg.history.asset === state.current) applyHistory(msg.history);
        if (msg.bot) renderBot(msg.bot);
        renderAccountUI();
        if (!msg.current && !state.current && state.assets.length) {
          const def = state.assets.find((a) => a.symbol === "EURUSD_otc") || state.assets[0];
          setTimeout(() => selectAsset(def.symbol), 60);
        }
        break;
      }
      case "assets":
        state.assets = msg.assets || [];
        renderAssets();
        updateHeader();
        break;
      case "balance": {
        const k = msg.account || "demo";
        if (state.accounts[k]) state.accounts[k].balance = msg.balance;
        if (k === state.account) renderBalance();
        break;
      }
      case "opened": {
        const k = msg.account || "demo";
        if (state.accounts[k]) state.accounts[k].opened = msg.deals || [];
        if (k === state.account) renderOpened();
        break;
      }
      case "closed": {
        const k = msg.account || "demo";
        if (!state.accounts[k]) break;
        state.accounts[k].closed = msg.deals || [];
        const doneIds = new Set(state.accounts[k].closed.map((d) => d.id));
        state.accounts[k].opened = state.accounts[k].opened.filter((d) => !doneIds.has(d.id));
        if (k === state.account) { renderOpened(); renderClosed(); }
        break;
      }
      case "bot_state":
        renderBot(msg.bot);
        break;
      case "bot_log":
        log(msg.line);
        break;
      case "bot_trade":
        if (msg.trade?.phase === "close") {
          const w = msg.trade.win;
          toast(`Bot ${w ? "gagné" : "perdu"} ${msg.trade.profit >= 0 ? "+" : ""}${fmtMoney(msg.trade.profit)}$`, w ? "ok" : "err");
        }
        break;
      case "tick":
        for (const row of msg.data || []) {
          if (row[0] === state.current) onTick(row[1], row[2]);
        }
        break;
      case "history":
        if (msg.data && msg.data.asset === state.current) applyHistory(msg.data);
        break;
      case "open_ok": {
        const k = msg.account || "demo";
        const data = msg.data;
        if (data && data.id && state.accounts[k]) {
          state.accounts[k].opened = [...state.accounts[k].opened.filter((d) => d.id !== data.id), data];
        }
        if (k === state.account) renderOpened();
        toast(`${k === "real" ? "RÉEL" : "DÉMO"} — ordre accepté ${data?.asset || state.current}`, "ok");
        log(`✓ open_ok ${k.toUpperCase()} ${data?.asset || ""} ${data?.amount ?? ""}$ #${data?.requestId ?? ""}`);
        break;
      }
      case "open_fail":
        toast("Ordre refusé par le serveur", "err");
        log("✗ failopenOrder " + JSON.stringify(msg.data).slice(0, 110));
        break;
      case "close": {
        const k = msg.account || "demo";
        toast(`${k === "real" ? "RÉEL" : "DÉMO"} — ordre clôturé`, "ok");
        log(`✓ close ${k.toUpperCase()} ` + JSON.stringify(msg.data).slice(0, 90));
        break;
      }
      case "order_sent":
        log(`envoyé ${(msg.account || "demo").toUpperCase()} #${msg.payload?.requestId ?? ""}`);
        break;
      case "status": {
        const k = msg.account || "demo";
        if (!state.accounts[k]) break;
        state.accounts[k].connected = !!msg.connected;
        if (msg.balance) state.accounts[k].balance = msg.balance;
        state.accounts[k].error = msg.error || null;
        updateStatusLine();
        if (k === state.account) renderBalance();
        if (k === "real") {
          if (msg.connected) log("compte RÉEL connecté (lecture seule)");
          else log("compte RÉEL hors ligne" + (msg.error ? " — " + msg.error : ""));
        }
        break;
      }
    }
  }

  function applyHistory(h) {
    state.candles = buildCandles(h.history || [], state.period);
    const last = state.candles[state.candles.length - 1];
    state.lastPrice = last ? last.c : null;
    state.tickCount = (h.history || []).length;
    if (h.history && h.history.length) state.clockOffset = h.history[h.history.length - 1][0] - Date.now() / 1000;
    updateQuote();
    $("lastTick").textContent = `${h.asset} · ${state.candles.length} bougies (${(h.history || []).length} ticks)`;
    requestDraw();
    log(`historique ${h.asset} ${h.period}s → ${(h.history || []).length} ticks, ${state.candles.length} bougies`);
  }

  function syncPeriodButtons() {
    for (const b of document.querySelectorAll("#periods button")) {
      b.classList.toggle("on", Number(b.dataset.p) === state.period);
    }
  }

  /* ---------- wiring ---------- */
  $("assetList").addEventListener("click", (e) => {
    const el = e.target.closest(".asset");
    if (el) selectAsset(el.dataset.symbol);
  });
  $("search").addEventListener("input", renderAssets);
  $("acctSwitch").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || b.disabled) return;
    switchAccount(b.dataset.account);
  });
  $("periods").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const p = Number(b.dataset.p);
    if (p === state.period) return;
    state.period = p;
    syncPeriodButtons();
    if (state.current) {
      state.candles = [];
      state.lastPrice = null;
      updateQuote();
      requestDraw();
      fetch("/api/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ asset: state.current, period: p }),
      }).catch(() => {});
      log(`période ${p}s sur ${state.current}`);
    }
  });
  $("btnCall").addEventListener("click", () => sendOrder("call"));
  $("btnPut").addEventListener("click", () => sendOrder("put"));
  $("btnBotStart").addEventListener("click", startBot);
  $("btnBotStop").addEventListener("click", stopBot);
  window.addEventListener("resize", requestDraw);
  new ResizeObserver(requestDraw).observe(canvas.parentElement);
  setInterval(() => { if ((activeAcc().opened || []).length) renderOpened(); }, 1000);

  /* ---------- boot ---------- */
  draw();
  log("PO Terminal prêt.");
  const es = new EventSource("/events");
  es.onmessage = (ev) => { try { handle(JSON.parse(ev.data)); } catch (e) { console.error(e); } };
  es.onerror = () => { $("dot").className = "dot off"; $("statusText").textContent = "flux interrompu — reconnexion…"; };
})();
