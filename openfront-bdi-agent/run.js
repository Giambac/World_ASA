#!/usr/bin/env node
/**
 * run.js — entry point CLI dell'agente BDI per OpenFront.io.
 *
 * Fase 8 del brief. Avvia *un* agente che:
 *  1. apre il `GameClient` verso il server WS configurato;
 *  2. istanzia `Agent` con la commitment strategy scelta;
 *  3. collega l'`ExplainLogger` su `logs/run-<timestamp>.jsonl`;
 *  4. resta in ascolto fino a `gameEnd` o SIGINT.
 *
 * Flag CLI (tutti opzionali, valori di default in `DEFAULTS`):
 *   --nick <name>          — nickname mostrato in lobby
 *   --map <name>           — nome della mappa di lobby (es. "World")
 *   --commitment <strat>   — single-minded | blind | open-minded
 *   --log-level <level>    — info | warn | debug (filtra meta-record)
 *   --host <hostname>      — host WS (default: openfront.io)
 *   --gameID <id>          — id partita pubblica (vedi `npm run probe:lobbies`)
 *   --insecure             — usa ws:// invece di wss:// (per server locale)
 *   --dry-run              — non si collega; stampa la configurazione effettiva
 *
 * Note operative: il server pubblico richiede un `turnstileToken` di
 * Cloudflare che non è ottenibile da Node senza browser. Per partite reali
 * occorre o (a) un server self-hosted (cfr. README) o (b) un token catturato
 * da una sessione browser tramite il devtools. La modalità `--dry-run`
 * permette di verificare la pipeline senza rete.
 *
 * Riferimenti:
 *  - Rao & Georgeff (1995), §3 — il run-loop pratico è proprio questo.
 *  - PROTOCOL.md (Fase 1) — vincoli del trasporto OpenFront.
 */

import { randomUUID } from "node:crypto";
import { Agent } from "./src/bdi/Agent.js";
import { ExplainLogger } from "./src/logging/ExplainLogger.js";
import { GameClient } from "./src/transport/GameClient.js";

const DEFAULTS = Object.freeze({
  nick: "BDIBot",
  map: "World",
  commitment: "single-minded",
  logLevel: "info",
  host: "openfront.io",
  gameID: null,
  numWorkers: 16,
  insecure: false,
  dryRun: false,
});

/**
 * Parser CLI minimale. Niente librerie esterne (zero deps oltre `ws`).
 * Riconosce `--flag value` e booleani standalone (`--insecure`, `--dry-run`).
 */
function parseArgs(argv) {
  const out = { ...DEFAULTS };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case "--nick":        out.nick = argv[++i]; break;
      case "--map":         out.map = argv[++i]; break;
      case "--commitment":  out.commitment = argv[++i]; break;
      case "--log-level":   out.logLevel = argv[++i]; break;
      case "--host":        out.host = argv[++i]; break;
      case "--gameID":      out.gameID = argv[++i]; break;
      case "--turnstile":   out.turnstile = argv[++i]; break;
      case "--workers":     out.numWorkers = Number(argv[++i]); break;
      case "--insecure":    out.insecure = true; break;
      case "--dry-run":     out.dryRun = true; break;
      case "-h":
      case "--help":
        printHelp();
        process.exit(0);
        break;
      default:
        console.error(`Flag sconosciuto: ${a}`);
        printHelp();
        process.exit(2);
    }
  }
  if (!["blind", "single-minded", "open-minded"].includes(out.commitment)) {
    console.error(`commitment non valido: ${out.commitment}`);
    process.exit(2);
  }
  if (!["info", "warn", "debug"].includes(out.logLevel)) {
    console.error(`log-level non valido: ${out.logLevel}`);
    process.exit(2);
  }
  return out;
}

function printHelp() {
  console.log(`Uso: node run.js [opzioni]

Opzioni:
  --nick <name>          Nickname (default: ${DEFAULTS.nick})
  --map <name>           Mappa lobby (default: ${DEFAULTS.map})
  --commitment <strat>   blind | single-minded | open-minded (default: ${DEFAULTS.commitment})
  --log-level <level>    info | warn | debug (default: ${DEFAULTS.logLevel})
  --host <hostname>      Host del server WS (default: ${DEFAULTS.host})
  --gameID <id>          ID partita (richiesto per il join reale)
  --workers <n>          Numero worker WS (default: ${DEFAULTS.numWorkers})
  --insecure             ws:// invece di wss://
  --dry-run              Stampa la configurazione e termina senza connettersi
  -h, --help             Mostra questo messaggio
`);
}

async function main() {
  const cfg = parseArgs(process.argv);
  const logger = new ExplainLogger({ filePath: ExplainLogger.defaultLogPath() });

  // Filtro su log-level: i record di ciclo passano sempre, i meta-record
  // (info/warn/debug) sono filtrati per non rumorizzare il file.
  const levelOrder = { debug: 0, info: 1, warn: 2 };
  const minLevel = levelOrder[cfg.logLevel];
  const origWrite = logger.write.bind(logger);
  logger.write = (rec) => {
    if (rec?.level && levelOrder[rec.level] < minLevel) return;
    origWrite(rec);
  };

  console.log(`[run] config: ${JSON.stringify(cfg)}`);
  console.log(`[run] log file: ${ExplainLogger.defaultLogPath()}`);

  if (cfg.dryRun) {
    console.log("[run] --dry-run: pipeline pronta ma niente connessione. Esco.");
    logger.close();
    return;
  }

  if (!cfg.gameID) {
    console.error(
      "[run] --gameID mancante. Usa `npm run probe:lobbies` per scoprire una partita pubblica.",
    );
    logger.close();
    process.exit(2);
  }

  const gameClient = new GameClient({
    host: cfg.host,
    gameID: cfg.gameID,
    numWorkers: cfg.numWorkers,
    username: cfg.nick,
    token: randomUUID(),                // dev token (UUID) — su prod servirebbe JWT
    turnstileToken: cfg.turnstile,
    secure: !cfg.insecure,
  });

  const agent = new Agent({
    gameClient,
    commitment: cfg.commitment,
    logger,
  });

  gameClient.on("connected", (info) => console.log("[run] connected", info));
  gameClient.on("lobby", (info) => console.log("[run] lobby", info?.lobby?.lobbyId ?? ""));
  gameClient.on("gameStart", () => console.log("[run] gameStart"));
  gameClient.on("gameEnd", (info) => {
    console.log("[run] gameEnd", info);
    logger.close();
    process.exit(0);
  });
  gameClient.on("error", (err) => console.error("[run] error", err.message));

  process.on("SIGINT", () => {
    console.log("\n[run] SIGINT — chiusura ordinata.");
    try { agent.detach(); gameClient.close(); } catch { /* noop */ }
    logger.close();
    process.exit(0);
  });

  try {
    gameClient.connect();
  } catch (err) {
    console.error("[run] connect failed:", err.message);
    logger.close();
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("[run] uncaught:", err);
  process.exit(1);
});
