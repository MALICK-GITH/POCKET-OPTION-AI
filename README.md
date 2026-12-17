# PO Terminal — PocketOption AI

Terminal de trading web local pour PocketOption (démo + réel en lecture seule), construit sur l'API WebSocket non officielle de la plateforme.

```
public/          UI (HTML/CSS/JS, zéro dépendance)
server.mjs       pont PocketOption WebSocket -> HTTP + SSE
po-client.mjs    client Socket.IO v4 (auth, trames binaires 451-)
bot.mjs          moteur du bot (EMA cross + garde-fous)
bot-backtest.mjs backtest sur l'historique fast
test_bot.mjs     test moteur hors réseau
```

## Ce que ça fait

- Flux marché temps réel : catalogue d'actifs (payouts), ticks (`updateStream`), historique (`updateHistoryNewFast`).
- Graphique en bougies construit depuis les ticks, périodes 1m / 2m / 5m / 15m.
- Ticket d'ordre CALL/PUT (payload exact du front PocketOption), positions ouvertes avec compte à rebours, derniers résultats, journal.
- Deux comptes connectés en parallèle : **démo** (flux marché + ordres) et **réel** (observation, lecture seule par défaut).
- Reconnexion automatique, flux SSE vers l'interface.

## Démarrage

Prérequis : **Node.js ≥ 22** (WebSocket global). Aucune dépendance npm.

```powershell
cp session.example.json session.json   # puis renseigner les jetons
node server.mjs
# ouvrir http://localhost:8787
```

Variables d'environnement : `PORT` (8787), `PO_TOKEN`, `PO_UID`, `PO_REGION` (`eu` | `us` | `us-north` | `us2`),
`PO_DEMO` (`0` pour réel), `PO_ALLOW_REAL=1` pour autoriser les ordres réels.

## session.json

```json
{
  "token": "<AppData.demoSessionId>",
  "uid": 100000000,
  "demo": true,
  "allowRealTrading": false
}
```

- Démo : `token` = `AppData.demoSessionId` de la page cabinet démo (DevTools : `AppData.demoSessionId`).
- Réel : `real.token` ou fichier `real_cookie.txt` contenant le cookie `ci_session` (URL-encodé ou décodé — décodé recommandé).
- `allowRealTrading: true` débloque les boutons CALL/PUT sur le compte réel (confirmation `confirm()` côté UI). À n'activer qu'en connaissance de cause.

## Bot

Moteur dans `bot.mjs`, piloté depuis le panneau **Bot** de l'interface ou par l'API. Démo par défaut, jamais de réel sans opt-in explicite.

- **Stratégie** : croisement de deux EMA sur clôtures de bougies (bougies construites depuis `updateStream`, réamorcées par `updateHistoryNewFast`). Signal haussier → CALL, baissier → PUT. Une position à la fois.
- **Garde-fous** : `stopLoss`, `takeProfit`, `maxTrades`, `maxConsecutiveLosses`, `martingale` (crans, optionnel, s'arrête quand épuisée), filtre `minPayout`.
- **Réel** : refusé tant que `allowRealTrading` (session.json) / `PO_ALLOW_REAL=1` n'est pas actif ET que le panneau n'est pas en mode RÉEL avec confirmation.
- **Journal** : `bot-journal.jsonl` (start / open / close / stop), plus le flux SSE (`bot_state`, `bot_log`, `bot_trade`).

### Backtest

```powershell
node bot-backtest.mjs EURUSD_otc 60 3 8      # EMA 3/8 + variante martingale
node bot-backtest.mjs EURUSD_otc 60 grid     # balayage fast x slow, top 12
```

Précision : l'historique fast de PocketOption ne couvre qu'une poignée de bougies (~13 en 1 min) — le backtest est indicatif. Pour un vrai échantillon, accumuler les ticks dans le temps.

### Test moteur hors réseau

```powershell
node test_bot.mjs     # bougies synthétiques, croisement, gain, martingale, stop-loss, garde-fou réel
```

## API locale

| Route | Rôle |
|---|---|
| `GET /events` | flux SSE (snapshot, assets, balance, opened, closed, tick, history, open_ok, open_fail, close, status, bot_state, bot_log, bot_trade) |
| `POST /api/subscribe` `{asset, period}` | change d'actif / de période |
| `POST /api/order` `{account, asset, amount, action, time}` | `openOrder` (`account`: `demo` (défaut) ou `real`) |
| `POST /api/refill` | refill solde démo (`td/refill`) |
| `GET /api/health` | état des connexions et compteurs |
| `GET /api/bot` | snapshot du bot (config, stats, position active, journal récent) |
| `POST /api/bot/start` | démarre le bot (`asset`, `period`, `stake`, `fast`, `slow`, `maxTrades`, `stopLoss`, `takeProfit`, `martingale`, `account`) |
| `POST /api/bot/stop` | arrête le bot (kill-switch) |

## Protocole PocketOption (résumé)

- Serveurs démo : `wss://demo-api-eu.po.market`, `wss://try-demo-eu.po.market`
- Serveurs réels : `wss://api-eu.po.market`, `wss://api-us.po.market`, `wss://api-us-north.po.market`, `wss://api-us2.po.market`
- Chemin : `/socket.io/?EIO=4&transport=websocket`, en-tête `Origin: https://pocketoption.com` obligatoire.
- Handshake : `0{...}` → client `40` → `40{...}` → client `42["auth",{...}]`.
- Auth démo : `session` = `demoSessionId`, `isDemo: 1`. Auth réelle : `session` = `ci_session` décodé, `isDemo: 0`.
- Beaucoup d'événements arrivent en **pièce jointe binaire** : `451-["updateAssets",{"_placeholder":true,"num":0}]` puis une frame binaire JSON.
- Événements clés : `updateAssets`, `updateStream`, `updateHistoryNewFast`, `successupdateBalance`,
  `updateOpenedDeals`, `updateClosedDeals`, `successopenOrder`, `failopenOrder`, `successcloseOrder`, `updatePayouts`, `chafor`.
- Commandes : `changeSymbol {asset, period}`, `subscribeSymbol "asset"`, `unSubscribeSymbol "asset"`,
  `subfor {asset}`, `openOrder {asset, amount, action:"call"|"put", isDemo, requestId, optionType:100, time}`.

## Avertissements

- API **non officielle** : elle peut changer sans préavis. L'automatisation peut contrevenir aux CGU de la plateforme.
- Ne commitez **jamais** `session.json`, `real_cookie.txt` ni un cookie `ci_session` / `demoSessionId` : ce sont des jetons de session vivants.
- Les jetons de session sont courts : en cas de `NotAuthorized`, recapturer la session dans le navigateur.

## Licence

Usage personnel et éducatif. Aucune affiliation avec PocketOption.
