// bot-backtest.mjs — backtest de la stratégie EMA cross sur l'historique PocketOption
// Usage:
//   node bot-backtest.mjs                     (défauts: EURUSD_otc 60 3 8)
//   node bot-backtest.mjs EURUSD_otc 60 3 8
//   node bot-backtest.mjs EURUSD_otc 60 grid  (balayage fast x slow)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PoClient } from "./po-client.mjs";
import { buildCandles, emaCrossSignal } from "./bot.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const [, , aAsset = "EURUSD_otc", aPeriod = "60", aFast = "3", aSlow = "8"] = process.argv;
const asset = aAsset;
const period = Number(aPeriod) || 60;

const session = JSON.parse(fs.readFileSync(path.join(__dirname, "session.json"), "utf8"));

async function fetchHistory() {
  const c = new PoClient({ token: session.token, uid: session.uid, demo: true, region: process.env.PO_REGION || "eu" });
  const hist = await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout historique")), 15000);
    c.once("updateHistoryNewFast", (d) => { clearTimeout(t); resolve(d); });
    c.connect().then(() => c.changeSymbol(asset, period)).catch(reject);
  });
  c.close();
  return hist;
}

function backtest(candles, { fast, slow, stake = 1, payout = 0, martingale = 0, martingaleFactor = 2 }) {
  let pnl = 0, peak = 0, maxDD = 0, trades = 0, wins = 0, step = 0, streak = 0, maxStreak = 0;
  for (let i = slow + 2; i < candles.length; i++) {
    const sig = emaCrossSignal(candles.slice(0, i), fast, slow);
    if (!sig) continue;
    const c = candles[i];
    const win = sig === "call" ? c.c > c.o : c.c < c.o;
    const amount = stake * Math.pow(martingaleFactor, step);
    if (win) { pnl += (amount * payout) / 100; wins++; step = 0; streak = 0; }
    else {
      pnl -= amount; streak++; maxStreak = Math.max(maxStreak, streak);
      if (martingale > 0) step = Math.min(step + 1, martingale);
    }
    trades++;
    peak = Math.max(peak, pnl);
    maxDD = Math.min(maxDD, pnl - peak);
  }
  return {
    trades, wins,
    winRate: trades ? (wins / trades) * 100 : 0,
    pnl, maxDD, maxStreak,
  };
}

const hist = await fetchHistory();
const ticks = hist.history || [];
const candles = buildCandles(ticks, period);
const payouts = { EURUSD_otc: 92, GBPUSD_otc: 92, "BTCUSDT_otc": 92 };
const payout = Number(process.env.PAYOUT || payouts[asset] || 92);

console.log(`actif=${asset} période=${period}s  ticks=${ticks.length}  bougies=${candles.length}  payout=${payout}%`);
if (candles.length < 20) { console.log("historique trop court pour un backtest utile."); process.exit(0); }
const span = candles[candles.length - 1].t - candles[0].t;
console.log(`plage: ${new Date(candles[0].t * 1000).toLocaleString("fr-FR")} → ${new Date(candles[candles.length - 1].t * 1000).toLocaleString("fr-FR")} (${Math.round(span / 3600)} h)\n`);

if (aFast === "grid") {
  const rows = [];
  for (let fast = 2; fast <= 8; fast++) {
    for (let slow = fast + 2; slow <= 20; slow++) {
      const r = backtest(candles, { fast, slow, payout });
      if (r.trades >= 5) rows.push({ fast, slow, ...r });
    }
  }
  rows.sort((a, b) => b.pnl - a.pnl);
  console.log("fast slow | trades  win%    P&L $   maxDD $  série");
  for (const r of rows.slice(0, 12)) {
    console.log(
      `${String(r.fast).padStart(4)} ${String(r.slow).padStart(4)} | ${String(r.trades).padStart(6)} ${r.winRate.toFixed(1).padStart(6)} ${r.pnl.toFixed(2).padStart(8)} ${r.maxDD.toFixed(2).padStart(8)} ${String(r.maxStreak).padStart(5)}`
    );
  }
  if (!rows.length) console.log("aucune combinaison avec assez de trades.");
} else {
  const fast = Math.max(2, Number(aFast) || 3), slow = Math.max(fast + 1, Number(aSlow) || 8);
  const r = backtest(candles, { fast, slow, payout });
  console.log(`EMA ${fast}/${slow} — ${r.trades} trades · ${r.winRate.toFixed(1)}% gagnants · P&L ${r.pnl >= 0 ? "+" : ""}${r.pnl.toFixed(2)}$ · maxDD ${r.maxDD.toFixed(2)}$ · pire série ${r.maxStreak}`);
  const mr = backtest(candles, { fast, slow, payout, martingale: 2 });
  console.log(`+ martingale(2) — ${mr.trades} trades · ${mr.winRate.toFixed(1)}% · P&L ${mr.pnl >= 0 ? "+" : ""}${mr.pnl.toFixed(2)}$ · maxDD ${mr.maxDD.toFixed(2)}$`);
}
process.exit(0);
