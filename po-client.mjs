#!/usr/bin/env node
// po-client.mjs — client minimal PocketOption (Socket.IO v4 / Engine.IO 4)
// Node >= 22 (WebSocket global). Zéro dépendance.
//
// Auth:
//   démo : PO_TOKEN = AppData.demoSessionId, PO_DEMO=1
//   réel : PO_TOKEN = cookie ci_session,      PO_DEMO=0
//   PO_UID = AppData.uid
//
// Usage CLI:
//   node po-client.mjs assets
//   node po-client.mjs stream EURUSD_otc 10
//   node po-client.mjs history EURUSD_otc 60
//   node po-client.mjs balance

import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";

const SERVERS = {
  demo: {
    eu: "wss://demo-api-eu.po.market/socket.io/?EIO=4&transport=websocket",
    eu2: "wss://try-demo-eu.po.market/socket.io/?EIO=4&transport=websocket",
  },
  real: {
    eu: "wss://api-eu.po.market/socket.io/?EIO=4&transport=websocket",
    us: "wss://api-us.po.market/socket.io/?EIO=4&transport=websocket",
    "us-north": "wss://api-us-north.po.market/socket.io/?EIO=4&transport=websocket",
    us2: "wss://api-us2.po.market/socket.io/?EIO=4&transport=websocket",
  },
};

export class PoClient extends EventEmitter {
  constructor({ token, uid, demo = true, region = "eu", origin = "https://pocketoption.com" }) {
    super();
    if (!token) throw new Error("token manquant (PO_TOKEN)");
    this.token = token;
    this.uid = Number(uid);
    this.demo = !!demo;
    this.origin = origin;
    const table = this.demo ? SERVERS.demo : SERVERS.real;
    this.url = table[region] || table[Object.keys(table)[0]];
    this.ws = null;
    this._pending = null;
    this._authed = false;
    this.assets = [];
    this.balance = null;
  }

  connect(timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url, { headers: { Origin: this.origin } });
      this.ws = ws;
      ws.binaryType = "arraybuffer";
      const timer = setTimeout(() => reject(new Error("auth timeout")), timeoutMs);
      const done = (err) => { clearTimeout(timer); err ? reject(err) : resolve(this); };

      ws.onerror = () => done(new Error("ws error"));
      ws.onclose = (e) => { if (!this._authed) done(new Error("ws closed " + e.code)); else this.emit("disconnect", e.code); };

      ws.onmessage = async (ev) => {
        if (typeof ev.data === "string") {
          const s = ev.data;
          if (s === "2") { ws.send("3"); return; }           // Engine.IO ping
          if (s === "41" || s === "3") return;
          if (s.startsWith("0")) { ws.send("40"); return; }   // open -> connect namespace
          if (s.startsWith("40{")) { // namespace connecté -> auth
            const frame = ["auth", {
              session: this.token,
              isDemo: this.demo ? 1 : 0,
              uid: this.uid,
              platform: 2,
              isFastHistory: true,
              isOptimized: true,
            }];
            ws.send("42" + JSON.stringify(frame));
            return;
          }
          const m451 = s.match(/^451-\["([^"]+)"/);
          if (m451) { this._pending = m451[1]; return; }
          if (s.startsWith("42")) {
            try {
              const [name, payload] = JSON.parse(s.slice(2));
              if (name === "successauth") { this._authed = true; }
              if (name === "NotAuthorized") return done(new Error("NotAuthorized"));
              this.emit(name, payload);
            } catch { /* ignore */ }
          }
          return;
        }
        // binaire
        const name = this._pending; this._pending = null;
        if (!name) return;
        let data;
        try {
          const txt = Buffer.from(ev.data).toString("utf8");
          data = txt.length ? JSON.parse(txt) : null;
        } catch { data = null; }
        if (name === "updateAssets") this.assets = data || [];
        if (name === "successupdateBalance") { this.balance = data; done(); }
        this.emit(name, data);
        if (name === "successauth") { this._authed = true; setTimeout(() => done(), 1500); }
      };
    });
  }

  emitEvent(name, payload) {
    if (!this.ws) throw new Error("non connecté");
    this.ws.send("42" + JSON.stringify([name, payload]));
  }

  // --- raccourcis vérifiés ---
  changeSymbol(asset, period = 60) { this.emitEvent("changeSymbol", { asset, period }); }
  subscribe(asset) { this.emitEvent("subscribeSymbol", asset); }
  unsubscribe(asset) { this.emitEvent("unSubscribeSymbol", asset); }
  sentiment(asset) { this.emitEvent("subfor", { asset }); }
  updateBalance() { this.emitEvent("updateBalance", {}); }
  refillDemo() { this.emitEvent("td/refill", {}); }
  // payloads à confirmer sur ton compte avant usage réel
  openOrder(payload) { this.emitEvent("openOrder", payload); }   // {asset, amount, action, isDemo, time, ...}
  closeOrder(payload) { this.emitEvent("closeOrder", payload); }

  close() { try { this.ws?.close(); } catch {} }
}

// ---------- CLI ----------
async function main() {
  const [, , cmd = "assets", a1, a2] = process.argv;
  const demo = process.env.PO_DEMO !== "0";
  const client = new PoClient({
    token: process.env.PO_TOKEN,
    uid: process.env.PO_UID,
    demo,
    region: process.env.PO_REGION || "eu",
  });
  console.log(`→ ${client.url} (${demo ? "démo" : "réel"})`);
  await client.connect();
  console.log(`✓ auth — solde=${JSON.stringify(client.balance)} actifs=${client.assets.length}`);

  if (cmd === "assets") {
    for (const r of client.assets.slice(0, 15)) console.log(r[0], r[1], r[2], "payout=" + r[5]);
    client.close(); return;
  }
  if (cmd === "balance") {
    await new Promise(r => { client.once("successupdateBalance", d => { console.log(d); r(); }); client.updateBalance(); });
    client.close(); return;
  }
  if (cmd === "history") {
    const asset = a1 || "EURUSD_otc", period = Number(a2 || 60);
    const done = new Promise(resolve => {
      client.once("updateHistoryNewFast", d => {
        console.log(JSON.stringify(d).slice(0, 300) + " …");
        console.log("barres:", d.history?.length ?? 0);
        resolve();
      });
      setTimeout(resolve, 8000);
    });
    client.changeSymbol(asset, period);
    await done; client.close(); return;
  }
  if (cmd === "stream") {
    const asset = a1 || "EURUSD_otc", n = Number(a2 || 10);
    let seen = 0;
    client.on("updateStream", d => {
      console.log(new Date().toISOString(), JSON.stringify(d));
      if (++seen >= n) { client.close(); process.exit(0); }
    });
    client.changeSymbol(asset, 60);
    client.subscribe(asset);
    setTimeout(() => { console.log("fin (ticks reçus:", seen + ")"); client.close(); }, 20000);
    return;
  }
  console.log("commande inconnue:", cmd);
  client.close();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(e => { console.error("✗", e.message); process.exit(1); });
}
