// server.mjs — PO Terminal : pont PocketOption WS -> UI (HTTP + SSE)
// Deux comptes : demo (flux marché + ordres) et réel (lecture seule par défaut).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PoClient } from "./po-client.mjs";
import { Bot } from "./bot.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);

const session = JSON.parse(fs.readFileSync(path.join(__dirname, "session.json"), "utf8"));
const TOKEN = process.env.PO_TOKEN || session.token;
const UID = Number(process.env.PO_UID || session.uid);
const HOST = process.env.PO_REGION || "eu";
const ALLOW_REAL = session.allowRealTrading === true || process.env.PO_ALLOW_REAL === "1";

// jeton réel : session.json (real.token) sinon cookie ci_session décodé
let REAL_TOKEN = null;
if (session.real && session.real.token) {
  REAL_TOKEN = session.real.token;
} else {
  const f = path.join(__dirname, "real_cookie.txt");
  if (fs.existsSync(f)) {
    const raw = fs.readFileSync(f, "utf8").trim();
    if (raw) {
      try { REAL_TOKEN = decodeURIComponent(raw); } catch { REAL_TOKEN = raw; }
    }
  }
}

// ---------- état ----------
const state = {
  assets: [],
  current: null,
  period: 60,
  history: null,
  connected: false,
};

const accounts = {
  demo: { name: "demo", client: null, connected: false, balance: null, opened: [], closed: [], error: null, timer: null },
  real: { name: "real", client: null, connected: false, balance: null, opened: [], closed: [], error: null, timer: null },
};

// ---------- SSE ----------
const sseClients = new Set();
function send(res, obj) { res.write(`data: ${JSON.stringify(obj)}\n\n`); }
function broadcast(obj) {
  for (const res of sseClients) { try { send(res, obj); } catch { sseClients.delete(res); } }
}

function summarizeAssets(rows) {
  return rows.map((r) => ({
    id: r[0], symbol: r[1], name: r[2], category: r[3],
    payout: r[5],
    timeframes: Array.isArray(r[15]) ? r[15].map((t) => t.time) : [],
  }));
}

function subscribe(asset, period) {
  state.current = asset;
  state.period = Number(period) || 60;
  state.history = null;
  let sent = 0;
  for (const acc of Object.values(accounts)) {
    const c = acc.client;
    if (!c || !c.ws) continue;
    try {
      // l'actif précédent n'est pas connu ici, on laisse le serveur gérer (même actif accepté)
      c.changeSymbol(asset, state.period);
      c.subscribe(asset);
      sent++;
    } catch { /* ignore */ }
  }
  return sent > 0;
}

let lastOrderAccount = "demo";
function placeOrder(accountName, { asset, amount, action, time, requestId }) {
  const acc = accounts[accountName];
  if (!acc || !acc.client || !acc.client.ws) throw new Error("compte " + accountName + " non connecté");
  if (accountName === "real" && !ALLOW_REAL) throw new Error("trading réel désactivé (lecture seule)");
  lastOrderAccount = accountName;
  const rid = Number.isFinite(Number(requestId)) && requestId != null
    ? Number(requestId)
    : Math.floor(Date.now() / 1000) % 1000000 * 1000 + Math.floor(Math.random() * 1000);
  const payload = {
    asset,
    amount: Number(amount),
    action: action === "put" ? "put" : "call",
    isDemo: accountName === "demo" ? 1 : 0,
    requestId: rid,
    optionType: 100,
    time: Number(time) || 60,
  };
  acc.client.emitEvent("openOrder", payload);
  return payload;
}

// ---------- bot ----------
const bot = new Bot({
  placeOrder,
  getPayout: (sym) => {
    const a = state.assets.find((x) => x.symbol === sym);
    return a ? a.payout : 0;
  },
  getBalance: () => {
    const name = bot.config?.account === "real" ? "real" : "demo";
    return accounts[name].balance;
  },
  journalPath: path.join(__dirname, "bot-journal.jsonl"),
  allowRealGlobal: ALLOW_REAL,
});
bot.on("log", (line) => {
  broadcast({ type: "bot_log", line });
  console.log("[bot]", line);
});
bot.on("state", (s) => broadcast({ type: "bot_state", bot: s }));
bot.on("trade", (t) => broadcast({ type: "bot_trade", trade: t }));

// ---------- connexion d'un compte ----------
function connectAccount(name) {
  const acc = accounts[name];
  clearTimeout(acc.timer);
  const isDemo = name === "demo";
  const token = isDemo ? TOKEN : REAL_TOKEN;
  if (!token) {
    acc.connected = false;
    acc.error = "jeton absent";
    broadcast({ type: "status", account: name, connected: false, error: acc.error });
    return;
  }
  const client = new PoClient({ token, uid: UID, demo: isDemo, region: HOST });
  acc.client = client;

  client.on("successupdateBalance", (d) => {
    acc.balance = d;
    broadcast({ type: "balance", account: name, balance: d });
  });
  client.on("updateOpenedDeals", (d) => {
    acc.opened = d || [];
    broadcast({ type: "opened", account: name, deals: acc.opened });
  });
  client.on("updateClosedDeals", (d) => {
    acc.closed = (d || []).slice(0, 40);
    broadcast({ type: "closed", account: name, deals: acc.closed });
    bot.onClosed(acc.closed);
  });
  client.on("successopenOrder", (d) => {
    broadcast({ type: "open_ok", account: lastOrderAccount, data: d });
    bot.onOpenOk(d);
  });
  client.on("failopenOrder", (d) => {
    broadcast({ type: "open_fail", account: lastOrderAccount, data: d });
    bot.onOpenFail(d);
  });
  client.on("successcloseOrder", (d) => broadcast({ type: "close", account: name, data: d }));
  client.on("NotAuthorized", () => {
    acc.connected = false;
    acc.error = "NotAuthorized";
    broadcast({ type: "status", account: name, connected: false, error: acc.error });
    acc.timer = setTimeout(() => connectAccount(name), isDemo ? 5000 : 15000);
  });
  client.on("disconnect", () => {
    acc.connected = false;
    broadcast({ type: "status", account: name, connected: false });
    acc.timer = setTimeout(() => connectAccount(name), isDemo ? 3000 : 8000);
  });

  if (isDemo) {
    client.on("updateAssets", (d) => {
      state.assets = summarizeAssets(d || []);
      broadcast({ type: "assets", assets: state.assets });
    });
    client.on("updateStream", (d) => {
      broadcast({ type: "tick", data: d });
      bot.feedTicks(d);
    });
    client.on("updateHistoryNewFast", (d) => {
      state.history = d;
      broadcast({ type: "history", data: d });
      bot.feedHistory(d);
    });
  }

  client.connect().then(() => {
    acc.connected = true;
    acc.error = null;
    console.log(`[po] ${name} connecté uid=${UID} login=${acc.balance?.login ?? "-"} solde=${JSON.stringify(acc.balance)}`);
    broadcast({ type: "status", account: name, connected: true, balance: acc.balance });
    if (name === "demo") {
      state.connected = true;
      if (state.current) subscribe(state.current, state.period);
    }
  }).catch((e) => {
    acc.connected = false;
    acc.error = e.message;
    console.log(`[po] ${name} échec: ${e.message} — retry`);
    broadcast({ type: "status", account: name, connected: false, error: e.message });
    acc.timer = setTimeout(() => connectAccount(name), isDemo ? 4000 : 10000);
  });
}

// ---------- HTTP ----------
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (c) => { body += c; if (body.length > 1e6) req.destroy(); });
    req.on("end", () => { try { resolve(body ? JSON.parse(body) : {}); } catch (e) { reject(e); } });
    req.on("error", reject);
  });
}

function accountSnapshot() {
  const out = {};
  for (const [k, a] of Object.entries(accounts)) {
    out[k] = { connected: a.connected, balance: a.balance, opened: a.opened, closed: a.closed, error: a.error };
  }
  return out;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");

  // ---- SSE ----
  if (req.method === "GET" && url.pathname === "/events") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write(": ok\n\n");
    sseClients.add(res);
    send(res, {
      type: "snapshot",
      assets: state.assets,
      accounts: accountSnapshot(),
      allowRealTrading: ALLOW_REAL,
      realAvailable: !!REAL_TOKEN,
      current: state.current,
      period: state.period,
      history: state.history,
      connected: state.connected,
      uid: UID,
      bot: bot.snapshot(),
    });
    const hb = setInterval(() => { try { res.write(": hb\n\n"); } catch {} }, 15000);
    req.on("close", () => { clearInterval(hb); sseClients.delete(res); });
    return;
  }

  // ---- API ----
  if (req.method === "GET" && url.pathname === "/api/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    const acc = {};
    for (const [k, a] of Object.entries(accounts)) acc[k] = { connected: a.connected, balance: a.balance, opened: a.opened.length, closed: a.closed.length, error: a.error };
    res.end(JSON.stringify({
      ok: true, uid: UID, assets: state.assets.length, current: state.current, period: state.period,
      sse: sseClients.size, allowRealTrading: ALLOW_REAL, accounts: acc,
      bot: { running: bot.running, trades: bot.stats.trades, pnl: bot.stats.pnl },
    }));
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/bot") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, bot: bot.snapshot() }));
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/bot/start") {
    try {
      const b = await readJson(req);
      const cfg = {
        ...b,
        asset: b.asset || state.current || "EURUSD_otc",
        period: Number(b.period || state.period || 60),
        account: b.account === "real" ? "real" : "demo",
      };
      const snap = bot.start(cfg);
      subscribe(bot.config.asset, bot.config.period);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, bot: snap }));
    } catch (e) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: e.message }));
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/bot/stop") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, bot: bot.stop("arrêt manuel") }));
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/subscribe") {
    try {
      const b = await readJson(req);
      if (!b.asset) throw new Error("asset manquant");
      const ok = subscribe(String(b.asset), Number(b.period) || 60);
      res.writeHead(ok ? 200 : 503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok, current: state.current, period: state.period }));
    } catch (e) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: e.message }));
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/order") {
    try {
      const b = await readJson(req);
      const account = b.account === "real" ? "real" : "demo";
      if (!b.asset) throw new Error("asset manquant");
      if (!(Number(b.amount) > 0)) throw new Error("montant invalide");
      const payload = placeOrder(account, b);
      broadcast({ type: "order_sent", account, payload });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, payload }));
    } catch (e) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: e.message }));
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/refill") {
    try {
      const c = accounts.demo.client;
      if (!c || !c.ws) throw new Error("démo non connectée");
      c.refillDemo();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    } catch (e) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: e.message }));
    }
    return;
  }

  // ---- statique ----
  if (req.method === "GET") {
    const p = url.pathname === "/" ? "/index.html" : url.pathname;
    const rel = p.replace(/^\/+/, "");
    const file = path.normalize(path.join(__dirname, "public", rel));
    if (file.startsWith(path.join(__dirname, "public")) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      res.writeHead(200, { "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream" });
      fs.createReadStream(file).pipe(res);
      return;
    }
  }

  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("not found");
});

server.listen(PORT, () => {
  console.log(`[po-terminal] http://localhost:${PORT}  uid=${UID}  réel=${REAL_TOKEN ? "oui" : "non"}  allowReal=${ALLOW_REAL}`);
});

connectAccount("demo");
if (REAL_TOKEN) connectAccount("real");
