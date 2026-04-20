/**
 * probe.js — strumento di ricognizione del protocollo WebSocket di OpenFront.io.
 *
 * Fase 1: connettersi al server pubblico e registrare i messaggi grezzi.
 * Fase 2: lo stesso script gira ora sopra `GameClient` per dimostrare che
 * l'eventing del livello trasporto (connected/lobby/prestart/gameStart/turn/
 * gameEnd/disconnected/error) è coerente con il flusso reale.
 *
 * Modalità supportate:
 *  - `lobbies` (default): collegamento raw all'endpoint `/lobbies` per
 *    osservare `PublicGames`. Non richiede autenticazione.
 *  - `game`   : ci si collega a una gameID nota usando `GameClient` e si
 *    stampano gli eventi di alto livello. In produzione è atteso un rifiuto
 *    (code 1002) senza JWT + Turnstile validi; utile contro un server dev
 *    locale (`GAME_ENV=dev`) per debugging end-to-end.
 *
 * Riferimenti alle sorgenti (repo `OpenFrontIO-ref/`):
 *  - `src/core/Schemas.ts`                                 — definizione messaggi.
 *  - `src/core/configuration/DefaultConfig.ts`             — turnIntervalMs = 100.
 *  - `src/core/configuration/ProdConfig.ts`                — numWorkers = 20.
 *  - `src/client/LobbySocket.ts`                           — endpoint `/lobbies`.
 *  - `src/client/Transport.ts`                             — endpoint `w<N>` di gioco.
 *  - `src/server/WorkerLobbyService.ts`                    — routing del server.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import WebSocket from "ws";

import {
  browserHeaders,
  buildLobbiesUrl,
} from "../src/transport/protocol.js";
import { GameClient } from "../src/transport/GameClient.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ---------------------------------------------------------------------------
// Parametri CLI semplici.
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) out[key] = true;
      else {
        out[key] = next;
        i++;
      }
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const MODE = args.mode ?? "lobbies";
const HOST = args.host ?? "openfront.io";           // prod: openfront.io, preprod: openfront.dev, dev: localhost:3000
const NUM_WORKERS = Number(args.workers ?? 20);     // prod: 20, preprod: 2, dev: 1
const DURATION_MS = Number(args.duration ?? 30_000);
const GAME_ID = args["game-id"] ?? null;
const NICK = args.nick ?? "Probe_" + Math.floor(Math.random() * 10_000);
const SECURE = args.insecure !== true;

// ---------------------------------------------------------------------------
// Logger su JSONL (una riga per evento) + eco compatta su stdout.
// ---------------------------------------------------------------------------
const samplesDir = path.join(__dirname, "samples");
fs.mkdirSync(samplesDir, { recursive: true });
const outFile = path.join(samplesDir, `raw-traffic-${MODE}.jsonl`);
const stream = fs.createWriteStream(outFile, { flags: "w" });

function logEvent(event) {
  const line = JSON.stringify({ ts: new Date().toISOString(), ...event });
  stream.write(line + "\n");
  const preview =
    typeof event.data === "string"
      ? event.data.slice(0, 160)
      : JSON.stringify(event.data ?? {}).slice(0, 160);
  // eslint-disable-next-line no-console
  console.log(`[${event.dir ?? "sys"}] ${event.kind}  ${preview}`);
}

// ---------------------------------------------------------------------------
// Modalità 1: LOBBIES — endpoint pubblico, nessuna autenticazione.
// Uso diretto di `ws` perché `GameClient` è specializzato sul canale di
// gioco (`/wN`) che parla il protocollo `ClientMessage/ServerMessage`.
// ---------------------------------------------------------------------------
async function probeLobbies() {
  const url = buildLobbiesUrl({ host: HOST, numWorkers: NUM_WORKERS, secure: SECURE });
  logEvent({ kind: "connect", dir: "out", data: { url } });

  const ws = new WebSocket(url, { headers: browserHeaders(HOST) });
  ws.on("open", () => logEvent({ kind: "open", dir: "sys" }));
  ws.on("message", (raw) => {
    const text = raw.toString();
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      /* non-JSON: lasciamo parsed = null */
    }
    logEvent({
      kind: "message",
      dir: "in",
      data: parsed ?? text,
      bytes: raw.length,
    });
  });
  ws.on("close", (code, reason) =>
    logEvent({ kind: "close", dir: "sys", data: { code, reason: reason.toString() } }),
  );
  ws.on("error", (err) =>
    logEvent({ kind: "error", dir: "sys", data: { message: err.message } }),
  );

  await new Promise((resolve) => setTimeout(resolve, DURATION_MS));
  if (ws.readyState === WebSocket.OPEN) ws.close(1000, "probe done");
}

// ---------------------------------------------------------------------------
// Modalità 2: GAME — passa attraverso `GameClient` e registra gli eventi di
// alto livello. Dimostra il "end-of-phase check" richiesto dal brief:
// node scripts/probe.js deve stampare puliti gli eventi di una partita vera.
// ---------------------------------------------------------------------------
async function probeGame() {
  if (!GAME_ID) {
    console.error(
      "Modalità game: fornire --game-id <ID 8 caratteri>. Suggerimento: eseguire prima `--mode lobbies` per scoprire ID pubbliche.",
    );
    process.exit(1);
  }

  const token = args.token ?? randomUUID();
  const client = new GameClient({
    host: HOST,
    gameID: GAME_ID,
    numWorkers: NUM_WORKERS,
    username: NICK,
    token,
    turnstileToken: args["turnstile-token"] ?? null,
    secure: SECURE,
    reconnect: false,              // durante il probe vogliamo osservare, non ri-entrare.
  });

  client.on("connected", (e) =>
    logEvent({ kind: "connected", dir: "sys", data: e }),
  );
  client.on("lobby", (e) =>
    logEvent({
      kind: "lobby",
      dir: "in",
      data: { myClientID: e.myClientID, clients: e.lobby?.clients?.length ?? 0 },
    }),
  );
  client.on("prestart", (e) =>
    logEvent({ kind: "prestart", dir: "in", data: e }),
  );
  client.on("gameStart", (e) =>
    logEvent({
      kind: "gameStart",
      dir: "in",
      data: {
        myClientID: e.myClientID,
        backlog: e.backlog.length,
        map: e.gameStartInfo?.config?.gameMap,
        players: e.gameStartInfo?.players?.length ?? 0,
      },
    }),
  );
  client.on("turn", (turn) =>
    logEvent({
      kind: "turn",
      dir: "in",
      data: {
        turnNumber: turn.turnNumber,
        intents: Array.isArray(turn.intents) ? turn.intents.length : 0,
      },
    }),
  );
  client.on("desync", (e) => logEvent({ kind: "desync", dir: "in", data: e }));
  client.on("gameEnd", (e) =>
    logEvent({ kind: "gameEnd", dir: "sys", data: e }),
  );
  client.on("disconnected", (e) =>
    logEvent({ kind: "disconnected", dir: "sys", data: e }),
  );
  client.on("error", (err) =>
    logEvent({ kind: "error", dir: "sys", data: { message: err.message } }),
  );

  logEvent({ kind: "connect", dir: "out", data: { host: HOST, gameID: GAME_ID, nick: NICK } });
  client.connect();

  await new Promise((resolve) => setTimeout(resolve, DURATION_MS));
  client.close();
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------
(async () => {
  console.log(
    `probe.js — mode=${MODE} host=${HOST} workers=${NUM_WORKERS} duration=${DURATION_MS}ms out=${outFile}`,
  );
  try {
    if (MODE === "lobbies") await probeLobbies();
    else if (MODE === "game") await probeGame();
    else {
      console.error(`Modalità sconosciuta: ${MODE}`);
      process.exit(2);
    }
  } finally {
    stream.end();
    console.log(`Traccia salvata in ${outFile}`);
  }
})();
