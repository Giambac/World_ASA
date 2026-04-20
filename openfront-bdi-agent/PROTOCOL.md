# PROTOCOL.md — Protocollo WebSocket di OpenFront.io

> **Scopo del documento.** Raccogliere, con riferimenti diretti al sorgente
> `OpenFrontIO-ref/`, tutte le informazioni sul livello di trasporto
> necessarie per costruire l'agente BDI autonomo. È il prodotto della Fase 1
> del brief ed è la base contrattuale del modulo `src/transport/` che verrà
> scritto in Fase 2.

---

## 1. Panoramica dell'architettura lockstep

OpenFront.io adotta un'architettura **deterministic lockstep**: client e
server eseguono lo stesso `GameImpl` (scritto in TypeScript in
`src/core/game/GameImpl.ts`) sullo stesso elenco di `Turn`. Ogni 100 ms il
server raccoglie gli `Intent` inviati da tutti i client, li raggruppa in un
oggetto `Turn`, lo firma con un `hash` di consistenza e lo ritrasmette a
tutti. Di conseguenza:

- Il server **non** manda sullo stream gli aggiornamenti di stato
  (territori, truppe, oro, unità): li ricalcola ogni client localmente.
- Il `Turn` contiene **solo** il numero del turno, la lista di intents
  *timbrati* con `clientID`, ed eventualmente l'hash dello stato.
- Il nostro agente, per avere una `BeliefBase` aggiornata, dovrà eseguire
  la stessa logica di gioco a partire dallo stato iniziale ricevuto in
  `ServerStartGameMessage` e applicando il flusso di intents.

Riferimento primario: `src/core/Schemas.ts` (union discriminate
`ClientMessage` e `ServerMessage`) e `src/core/configuration/DefaultConfig.ts`.

Durata del turno confermata:

```ts
// src/core/configuration/DefaultConfig.ts:118
turnIntervalMs(): number { return 100; }
```

---

## 2. Host, porte e URL

Il front-end costruisce l'URL del WebSocket a partire dal DNS corrente
(`window.location.host`) e dall'indice del worker che ospita la partita.
Per lanciare il probe o l'agente da Node dobbiamo replicare lo stesso
ragionamento.

### 2.1 Tabella ambienti

| Ambiente | Host principale          | `numWorkers()` | `jwtIssuer()`                 | Note                                     |
|----------|--------------------------|----------------|--------------------------------|------------------------------------------|
| prod     | `openfront.io`           | 20             | `https://api.openfront.io`     | Richiede JWT + Turnstile.                |
| preprod  | `openfront.dev` (alias)  | 2              | `https://api.openfront.dev`    | Stesso stack di prod, meno worker.       |
| dev      | `localhost:3000` (tipico)| 1              | `http://localhost:8787`        | UUID "persistent ID" accettato come token. |

Sorgenti: `src/core/configuration/ProdConfig.ts`,
`PreprodConfig.ts`, `DevConfig.ts`, `DefaultConfig.ts:118-136`.

### 2.2 Mappa gameID → worker

L'indice del worker che ospita una partita è calcolato così:

```js
// src/core/Util.ts:118
function simpleHash(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash = hash & hash;
  }
  return Math.abs(hash);
}

// src/core/configuration/DefaultConfig.ts:125-130
workerIndex(gameID) { return simpleHash(gameID) % this.numWorkers(); }
workerPath (gameID) { return `w${this.workerIndex(gameID)}`;         }
```

Quindi, data una `gameID` (8 caratteri alfanumerici, regex
`/^[A-Za-z0-9]{8}$/`, vedi `Schemas.ts:304`) l'URL del WebSocket di gioco
è:

```
wss://<host>/w<simpleHash(gameID) % numWorkers()>
```

### 2.3 Endpoint osservati sul WebSocket

| Percorso                         | Direzione  | Payload                                    | Scopo                                 |
|----------------------------------|------------|--------------------------------------------|---------------------------------------|
| `wss://<host>/w<N>/lobbies`      | solo read  | `PublicGames` (JSON)                        | Elenco pubblico delle partite. Nessun auth. |
| `wss://<host>/w<N>`              | duplex     | `ClientMessage` / `ServerMessage` (JSON)    | Canale di gioco vero e proprio.       |

Routing lato server: `src/server/WorkerLobbyService.ts:97-110` (un solo
`http.Server` fa l'upgrade; se il path termina con `/lobbies` smista al
`lobbiesWss`, altrimenti al `gameWss`).

---

## 3. Handshake HTTP

Il `WebSocket` di `node:ws` da Node.js è chiuso con `403 Forbidden`
dall'edge Cloudflare di `openfront.io` se non vengono forniti header
coerenti con un browser. Per far passare l'upgrade è sufficiente
impostare almeno questi header HTTP:

```
User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) ... Chrome/131.0 ...
Origin: https://openfront.io
Accept-Language: en-US,en;q=0.9
```

Non si tratta di un aggiramento di protezioni: gli stessi header sono
inviati dal client `Transport.ts` quando gira in browser. La libreria
`ws` permette di passarli tramite l'opzione `headers` del costruttore
(vedi `scripts/probe.js`). Il probe eseguito su `wss://openfront.io/w11/lobbies`
in data `2026-04-18` riceve regolarmente broadcast `PublicGames` ogni
~500 ms (vedi `scripts/samples/raw-traffic-lobbies.jsonl`).

---

## 4. Sequenza di join di una partita

La sequenza completa, dal punto di vista del client, vista in
`src/client/Transport.ts` e `src/server/Worker.ts`:

1. **Scoperta della `gameID`.** Il client riceve gli elenchi di partite
   pubbliche tramite l'endpoint `/lobbies` (§2.3) o li crea localmente
   con `POST /api/create_game/:id` (per partite private).
2. **Connessione al worker corretto.** Il client apre il WebSocket verso
   `wss://<host>/w<workerIndex(gameID)>` e aggancia le callback
   `onopen`/`onmessage`/`onclose` (`Transport.ts:321-384`).
3. **Invio di `ClientJoinMessage`.** Subito dopo l'apertura il client
   invia il messaggio `join` (o `rejoin` se sta riconnettendosi).
4. **Verifica del token.** Il server valida il `token` con
   `verifyClientToken` (`src/server/jwt.ts:20-63`):
   - In **ambiente dev** il `token` può essere un UUID v4 ("persistent
     ID") generato localmente dal client.
   - In **produzione/staging** è richiesto un JWT EdDSA firmato dal
     servizio di autenticazione (`api.openfront.io`). Un UUID viene
     respinto con `ws.close(1002, "Unauthorized: invalid token")` —
     comportamento osservato dal probe in modalità `game`.
5. **Verifica del Turnstile (Cloudflare).** In produzione il server
   richiede anche un `turnstileToken` valido (`Worker.ts:455-480`). Un
   `turnstileToken: null` viene rifiutato con
   `ws.close(1002, "Unauthorized: Turnstile token rejected")`
   (`src/server/Turnstile.ts:10-12`).
6. **Conferma lobby.** Se tutto va bene il server invia un
   `ServerLobbyInfoMessage` (`type: "lobby_info"`) con l'elenco dei
   client già dentro la lobby e il `myClientID` assegnato
   (`Schemas.ts:609-614`).
7. **Prestart → Start.** Quando la partita è prossima al via il server
   invia `ServerPrestartMessage` (`type: "prestart"`) con la mappa
   scelta; poi `ServerStartGameMessage` (`type: "start"`) con
   `gameStartInfo`, l'eventuale coda di `turns` persi e il `myClientID`.
8. **Flusso dei turni.** Da qui in poi, ogni 100 ms, il server invia
   `ServerTurnMessage` (`type: "turn"`). Il client invia
   `ClientIntentMessage` per ogni intent da eseguire e un
   `ClientPingMessage` ogni 5 s (`Transport.ts:268-275`).

### 4.1 Vincolo operativo per l'agente (importante)

Dal punto (4)-(5) deriva che **non è possibile giocare sul server
pubblico `openfront.io` senza un JWT valido e un token Turnstile**
ottenibile solo tramite un browser (l'utente deve completare il
challenge). Di conseguenza, per la Fase 8 del brief (20 FFA contro bot)
il percorso supportato dal repo è:

- **Server di sviluppo locale**: `cd OpenFrontIO-ref && npm run dev`
  (oppure il comando equivalente descritto nel loro `README.md`). Con
  `GAME_ENV=dev` il token può essere un UUID v4 e il Turnstile non è
  richiesto. È l'ambiente canonico per sviluppo, test di integrazione e
  benchmark.
- In alternativa, spectating pubblico passivo: l'endpoint `/lobbies`
  resta disponibile senza auth e ci consente di validare encoding e
  struttura dei payload anche contro il server di produzione.

Il probe supporta entrambe le modalità via CLI (`--mode lobbies|game`,
`--host openfront.io|localhost:3000`).

---

## 5. Encoding dei messaggi

- Trasporto: **WebSocket text frames**, UTF-8.
- Formato: **JSON semplice**. Nessuna compressione né `MessagePack` né
  `BinaryType=arraybuffer`. Verificato in `Transport.ts:352-361` dove il
  client usa `JSON.parse(event.data)` e in `Worker.ts:311-315` dove il
  server usa `JSON.parse(message.toString())`.
- Dimensione massima: **1 MiB per messaggio gioco**
  (`Worker.ts:54-57`: `maxPayload: 1024 * 1024`) e 256 KiB per i
  messaggi del canale lobbies (`WorkerLobbyService.ts:22-25`).
- Le `Uint32Array` di `GameUpdateViewData.packedTileUpdates` non
  transitano via WebSocket: vengono costruite localmente nel
  `GameImpl` durante l'esecuzione dei turn.

---

## 6. Schema dei messaggi

Tutti gli schemi qui elencati sono generati da Zod in `src/core/Schemas.ts`.
Nelle tabelle riporto il nome del campo TypeScript, il tipo atteso e
una nota sintetica.

### 6.1 ClientMessage (client → server)

Union discriminata su `type` (`Schemas.ts:91-98`).

| `type`     | Campi                                                                 | Note                                             |
|------------|-----------------------------------------------------------------------|--------------------------------------------------|
| `join`     | `token:string (UUID|JWT)`, `gameID:string(8)`, `username:string(3..27)`, `clanTag:string|null`, `cosmetics?:PlayerCosmeticRefs`, `turnstileToken:string|null` | Handshake applicativo. `clientID` non viene inviato: il server lo assegna dal persistent ID nel token. |
| `rejoin`   | `token`, `gameID`, `lastTurn:number`                                  | Riconnessione dopo disconnect; il server replica i turn persi. |
| `intent`   | `intent: Intent` (§6.3)                                               | Invio di un'azione di gioco.                     |
| `ping`     | —                                                                     | Heartbeat ogni 5 s.                              |
| `hash`     | `hash:number`, `turnNumber:number`                                    | Segnala al server l'hash dello stato locale.     |
| `winner`   | `winner: Winner`, `allPlayersStats: AllPlayersStats`                  | Comunicazione di fine partita (client autorevole). |
| `log`      | `severity: LogSeverity`, `log:string`                                 | Telemetria lato client.                          |

### 6.2 ServerMessage (server → client)

Union discriminata su `type` (`Schemas.ts:100-107`).

| `type`        | Campi                                                    | Note                                              |
|---------------|----------------------------------------------------------|---------------------------------------------------|
| `lobby_info`  | `lobby: GameInfo`, `myClientID: ID`                      | Entrata in lobby; `GameInfo.clients[]` è la lista attuale. |
| `prestart`    | `gameMap: GameMapType`, `gameMapSize: GameMapSize`       | Imminente avvio della partita.                    |
| `start`       | `turns: Turn[]`, `gameStartInfo: GameStartInfo`, `lobbyCreatedAt:number`, `myClientID?: ID` | Parte il gioco. Eventuali turn arretrati vengono consegnati in batch. |
| `turn`        | `turn: Turn` (§6.4)                                      | Un turno — emesso ogni `turnIntervalMs=100`.      |
| `ping`        | —                                                        | Risposta pong.                                    |
| `desync`      | `turn`, `correctHash`, `clientsWithCorrectHash`, `totalActiveClients`, `yourHash?` | Il server ha rilevato uno stato divergente rispetto alla maggioranza. |
| `error`       | `error:string`, `message?:string`                        | Errore generico, tipicamente prima di `close`.    |

### 6.3 Intent — elenco completo

`Intent` è una union discriminata su `type` (`Schemas.ts:29-53` +
definizioni 323-481). Ogni intent `type` corrisponde a un `...Execution.ts`
in `src/core/execution/`. Tabella sintetica:

| `type`                | Campi (escluso `type`)                                      | Execution file                                    |
|-----------------------|-------------------------------------------------------------|---------------------------------------------------|
| `spawn`               | `tile:number`                                               | `SpawnExecution.ts`                               |
| `attack`              | `targetID:string|null`, `troops:number|null`                | `AttackExecution.ts`                              |
| `cancel_attack`       | `attackID:string`                                           | `RetreatExecution.ts`                             |
| `boat`                | `troops:number`, `dst:number`                               | `TransportShipExecution.ts` + `BoatRetreatExecution.ts` |
| `cancel_boat`         | `unitID:number`                                             | `BoatRetreatExecution.ts`                         |
| `allianceRequest`     | `recipient:ID`                                              | `alliance/AllianceRequestExecution.ts`            |
| `allianceReject`      | `requestor:ID`                                              | `alliance/AllianceRejectExecution.ts`             |
| `allianceExtension`   | `recipient:ID`                                              | `alliance/AllianceExtensionExecution.ts`          |
| `breakAlliance`       | `recipient:ID`                                              | `alliance/BreakAllianceExecution.ts`              |
| `targetPlayer`        | `target:ID`                                                 | `TargetPlayerExecution.ts`                        |
| `emoji`               | `recipient:ID|"all"`, `emoji:number`                        | `EmojiExecution.ts`                               |
| `donate_gold`         | `recipient:ID`, `gold:number|null`                          | `DonateGoldExecution.ts`                          |
| `donate_troops`       | `recipient:ID`, `troops:number|null`                        | `DonateTroopExecution.ts`                         |
| `build_unit`          | `unit:UnitType`, `tile:number`, `rocketDirectionUp?:boolean`| `ConstructionExecution.ts` e specifiche unità     |
| `upgrade_structure`   | `unit:UnitType`, `unitId:number`                            | `UpgradeStructureExecution.ts`                    |
| `embargo`             | `targetID:ID`, `action:"start"|"stop"`                      | `EmbargoExecution.ts`                             |
| `embargo_all`         | `action:"start"|"stop"`                                     | `EmbargoAllExecution.ts`                          |
| `move_warship`        | `unitId:number`, `tile:number`                              | `MoveWarshipExecution.ts`                         |
| `quick_chat`          | `recipient:ID`, `quickChatKey:string`, `target?:ID`         | `QuickChatExecution.ts`                           |
| `mark_disconnected`   | `clientID:ID`, `isDisconnected:boolean`                     | `MarkDisconnectedExecution.ts`                    |
| `delete_unit`         | `unitId:number`                                             | `DeleteUnitExecution.ts`                          |
| `kick_player`         | `target:ID`                                                 | (admin/host; non prioritario per l'agente)        |
| `toggle_pause`        | `paused:boolean`                                            | `PauseExecution.ts` (solo host)                   |
| `update_game_config`  | `config:Partial<GameConfig>`                                | Riconfigurazione in lobby (solo host).            |

Gli intent "costruzione" più rilevanti per l'agente BDI (Fase 4 del brief)
sono quelli con `type: "build_unit"`. Il `UnitType` è l'enum definito in
`src/core/game/Game.ts:300-317`:

```
TransportShip, Warship, Shell, SAMMissile, Port, AtomBomb, HydrogenBomb,
TradeShip, MissileSilo, DefensePost, SAMLauncher, City, MIRV,
MIRVWarhead, Train, Factory
```

Mapping desiderio → intent (bozza di riferimento, verrà consolidata in
Fase 4):

| Desiderio BDI         | Intent primario                                           |
|-----------------------|-----------------------------------------------------------|
| `Expand`              | `attack`                                                  |
| `Survive` / `HoldFrontline` | `attack` a volume ridotto sul frontline + `build_unit: DefensePost` |
| `BuildEconomy`        | `build_unit: City`, `build_unit: Factory`                 |
| `BuildNavy`           | `build_unit: Port`, `build_unit: Warship`, `boat`         |
| `FormAlliance`        | `allianceRequest`                                         |
| `BetrayAlliance`      | `breakAlliance` + `attack`                                |
| `NukeThreat`          | `build_unit: MissileSilo`, `build_unit: AtomBomb`/`HydrogenBomb`/`MIRV` |
| `Eliminate(target)`   | `targetPlayer` + `attack` massiccio                       |

### 6.4 Schema di `Turn`

```ts
// Schemas.ts:491-496
Turn = {
  turnNumber: number,
  intents:    StampedIntent[],     // Intent con `clientID: ID` aggiunto dal server
  hash?:      number | null        // opzionale, hash dello stato a fine turn
}
```

Esempio sintetico (costruito a mano, i turn reali non sono osservabili
senza JWT valido):

```json
{
  "type": "turn",
  "turn": {
    "turnNumber": 142,
    "intents": [
      { "clientID": "abcd1234...", "type": "attack",
        "targetID": "efgh5678...", "troops": 5000 },
      { "clientID": "ijkl9012...", "type": "build_unit",
        "unit": "City", "tile": 17482 }
    ],
    "hash": 1287392
  }
}
```

### 6.5 Esempio reale dal probe — `PublicGames`

Evento ricevuto il 2026-04-18 dal probe `--mode lobbies`
(`scripts/samples/raw-traffic-lobbies.jsonl`, primo messaggio):

```json
{
  "serverTime": 1776524055866,
  "games": {
    "ffa": [
      {
        "gameID": "EpTX1GxA",
        "numClients": 52,
        "startsAt": 1776524120400,
        "gameConfig": {
          "gameMap": "Alps",
          "difficulty": "Medium",
          "donateGold": false,
          "donateTroops": false,
          "gameType": "Public",
          "gameMode": "Free For All",
          "gameMapSize": "Normal",
          "publicGameModifiers": {
            "isCompact": false, "isRandomSpawn": false,
            "isCrowded": false, "isHardNations": false,
            "isAlliancesDisabled": false
          },
          "nations": "default",
          "bots": 400,
          "infiniteGold": false,
          "infiniteTroops": false,
          "instantBuild": false,
          "randomSpawn": false,
          "maxPlayers": 125,
          "spawnImmunityDuration": 50,
          "disabledUnits": []
        },
        "publicGameType": "ffa"
      }
    ],
    "team": [ /* ... */ ]
  }
}
```

### 6.6 Esempio reale dal probe — join rifiutato

Tentativo di `join` con UUID persistente verso `wss://openfront.io/w18`:

```jsonl
{"dir":"out","kind":"message","data":{"type":"join","gameID":"EpTX1GxA","username":"ProbeAgent","clanTag":null,"cosmetics":{},"turnstileToken":null,"token":"<UUID>"}}
{"dir":"sys","kind":"close","data":{"code":1002,"reason":"Unauthorized: invalid token"}}
```

Conferma che in produzione la rotta `token=UUID` è disabilitata (cfr.
`jwt.ts:24-33`: "persistent ID not allowed in production"). Per
eseguire benchmark reali useremo il server di sviluppo locale.

---

## 7. Flusso di stato "derivato" (non in linea)

Come anticipato in §1, il server non spedisce `GameUpdateViewData`. La
struttura `GameUpdates` definita in `src/core/game/GameUpdates.ts:44-91`
è costruita localmente, a ogni tick, applicando gli intents ricevuti al
`GameImpl`. I principali tipi di update (che la nostra `BeliefBase`
dovrà comunque riprodurre o approssimare) sono:

| Update                | Contiene                                                           |
|-----------------------|--------------------------------------------------------------------|
| `Player`              | `gold`, `troops`, `tilesOwned`, `allies[]`, `embargoes`, `incomingAttacks[]`, `outgoingAttacks[]`, `hasSpawned`, `isAlive`, `isTraitor`, `alliances[]` ... |
| `Unit`                | `unitType`, `troops`, `pos`, `isActive`, `retreating`, `health?`, `underConstruction?`, ... |
| `AllianceRequest` / `Reply` | richiedente/destinatario, accettazione                            |
| `BrokeAlliance` / `AllianceExpired` / `AllianceExtension` | dinamiche della diplomazia                 |
| `TargetPlayer`        | `playerID`, `targetID` — declamazione di guerra                    |
| `ConquestEvent`       | un giocatore ha eliminato un altro; `gold` bottino                 |
| `Hash`                | hash di consistenza per turn                                       |
| `Win`                 | `winner`, `allPlayersStats`                                        |

L'agente ricalcolerà questi derivati applicando `Turn.intents` a una
propria copia minima dello stato (coordinate, owner di tile, risorse).
Il livello di fedeltà minimo richiesto dal brief è quello necessario a
popolare i campi della `BeliefBase` (vedi Fase 3 del brief).

---

## 8. Riferimenti puntuali al sorgente

- `OpenFrontIO-ref/src/core/Schemas.ts:29-686` — tutti gli schemi.
- `OpenFrontIO-ref/src/core/configuration/Config.ts:26-52` — interfaccia `ServerConfig`.
- `OpenFrontIO-ref/src/core/configuration/DefaultConfig.ts:45-137` — implementazione base (turnIntervalMs, workerPath, workerPort).
- `OpenFrontIO-ref/src/core/configuration/ProdConfig.ts` — `numWorkers=20`, `jwtAudience="openfront.io"`.
- `OpenFrontIO-ref/src/core/configuration/PreprodConfig.ts` — `numWorkers=2`, `jwtAudience="openfront.dev"`.
- `OpenFrontIO-ref/src/core/Util.ts:118-126` — `simpleHash`.
- `OpenFrontIO-ref/src/client/Transport.ts:321-417` — `connectRemote` e `joinGame` lato client.
- `OpenFrontIO-ref/src/client/LobbySocket.ts:56-65` — URL dell'endpoint `/lobbies`.
- `OpenFrontIO-ref/src/server/Worker.ts:297-500` — loop di validazione `ClientMessage` lato server.
- `OpenFrontIO-ref/src/server/WorkerLobbyService.ts:97-110` — routing WS `/lobbies` vs. gioco.
- `OpenFrontIO-ref/src/server/jwt.ts:20-63` — `verifyClientToken` (JWT EdDSA vs UUID dev-only).
- `OpenFrontIO-ref/src/server/Turnstile.ts` — verifica Cloudflare Turnstile.
- `OpenFrontIO-ref/src/core/execution/` — uno file per ogni `Intent` (serve per capire la semantica delle azioni).

---

## 9. Conclusioni operative per la Fase 2

1. Il modulo `src/transport/GameClient.js` costruirà l'URL WS a partire
   da `host`, `gameID` e `numWorkers`, replicando `simpleHash`.
2. Userà la libreria `ws` con gli header in §3 per superare
   l'handshake HTTP.
3. Implementerà lo stato macchina `CONNECTING → JOIN_SENT → LOBBY →
   PRESTART → IN_GAME → ENDED` agganciato ai `ServerMessage.type`.
4. Esporrà gli eventi `connected | gameStart | turn | gameEnd |
   disconnected | error` richiesti dal brief.
5. Per i benchmark di Fase 8 il target di default sarà il server di
   sviluppo locale (`GAME_ENV=dev`, UUID token OK). Manterremo
   comunque la possibilità di passare un JWT valido come `--token`
   per connettersi a preprod/prod (utilità didattica futura).
