// test_bot.mjs — test déterministe du moteur (sans réseau, sans ordre réel)
import { Bot, buildCandles } from "./bot.mjs";

// 1) bougies synthétiques : 9 bougies de baisse, puis hausse -> croisement haussier en séance
const ticks = [];
let t = 1800000000, p = 1.1;
function addCandle(dir) {
  for (let j = 0; j < 12; j++) ticks.push([t + j * 5, p + dir * 0.00002 * j]);
  p += dir * 0.0002;
  t += 60;
}
for (let i = 0; i < 9; i++) addCandle(-1);
for (let i = 0; i < 2; i++) addCandle(+1);
const histEnd = ticks.length;          // l'historique s'arrête ici (2 bougies de hausse)
for (let i = 0; i < 6; i++) addCandle(+1); // ticks live : la hausse continue

const candles = buildCandles(ticks.slice(0, histEnd), 60);
console.log("bougies historique:", candles.length, "dernier close:", candles[candles.length - 1].c);

let placed = null;
const bot = new Bot({
  placeOrder: (account, o) => { placed = { account, ...o }; return o; },
  getPayout: () => 92,
  getBalance: () => ({ balance: 100 }),
  journalPath: null,
  allowRealGlobal: false,
});

bot.start({ asset: "TEST", period: 60, stake: 1, fast: 2, slow: 4, maxTrades: 5, stopLoss: 10 });
bot.feedHistory({ asset: "TEST", period: 60, history: ticks.slice(0, histEnd) });

for (let i = histEnd; i < ticks.length && !placed; i++) {
  bot.feedTicks([["TEST", ticks[i][0], ticks[i][1]]]);
}

console.log("signal:", JSON.stringify(bot.lastSignal));
console.log("ordre placé:", placed ? `${placed.action} ${placed.amount}$ #${placed.requestId}` : "aucun");
if (!placed) { console.log("✗ pas de signal — test non concluant"); process.exit(1); }

// 2) confirmation serveur puis clôture gagnante
bot.onOpenOk({ id: "deal-1", requestId: placed.requestId, openTimestamp: 1, closeTimestamp: 2, openPrice: 1.1, percentProfit: 92, asset: "TEST" });
console.log("actif:", bot.active?.id, bot.active?.action);
bot.onClosed([{ id: "deal-1", profit: 0.92, closePrice: 1.1001 }]);
const s = bot.snapshot();
console.log("stats:", JSON.stringify({ trades: s.stats.trades, wins: s.stats.wins, losses: s.stats.losses, pnl: s.stats.pnl, step: s.stats.step, running: s.running }));

// 3) perte -> cran martingale 1
bot.stop("test");
bot.start({ asset: "TEST", period: 60, stake: 1, fast: 2, slow: 4, maxTrades: 5, stopLoss: 10, martingale: 1 });
bot.place("put");
bot.onOpenOk({ id: "deal-2", requestId: bot.pending.requestId, openTimestamp: 1, closeTimestamp: 2, openPrice: 1.1, asset: "TEST" });
bot.onClosed([{ id: "deal-2", profit: -1, closePrice: 1.2 }]);
console.log("après perte: step=", bot.stats.step, "pnl=", bot.stats.pnl, "running=", bot.running);

// 4) stop-loss
bot.stop("test");
bot.start({ asset: "TEST", period: 60, stake: 1, fast: 2, slow: 4, maxTrades: 5, stopLoss: 0.5 });
bot.place("call");
bot.onOpenOk({ id: "deal-3", requestId: bot.pending.requestId, openTimestamp: 1, closeTimestamp: 2, openPrice: 1.1, asset: "TEST" });
bot.onClosed([{ id: "deal-3", profit: -1, closePrice: 1.2 }]);
console.log("stop-loss:", bot.running, bot.stopReason);

// 5) garde-fou réel
try { bot.start({ asset: "TEST", account: "real" }); console.log("✗ réel accepté à tort"); } catch (e) { console.log("✓ réel bloqué:", e.message); }
console.log("test bot OK");
process.exit(0);
