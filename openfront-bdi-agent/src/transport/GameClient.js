/**
 * GameClient — livello di trasporto verso il server WebSocket di OpenFront.io.
 *
 * Fase 2 del brief. Questo modulo NON contiene alcuna logica BDI:
 * espone al layer superiore (`Agent`) un'interfaccia a eventi pulita
 * (`EventEmitter`) sopra il WebSocket nativo `ws`.
 *
 * Responsabilità:
 *  1. Aprire la connessione WebSocket verso `wss://<host>/w<N>` usando
 *     `workerPath(gameID)` per il routing, con gli header HTTP necessari
 *     a superare l'edge Cloudflare di produzione.
 *  2. Mandare il `ClientJoinMessage` o `ClientRejoinMessage` non appena
 *     il socket si apre.
 *  3. Gestire la macchina a stati del protocollo:
 *        CONNECTING → JOIN_SENT → LOBBY → PRESTART → IN_GAME → ENDED
 *     e tradurre ogni `ServerMessage` in un evento di alto livello.
 *  4. Mantenere una coda di intents prodotti dall'agente e svuotarla ad
 *     ogni turno ricevuto dal server (equivale al "next turn boundary"
 *     del brief: quando arriva il turno N, tutti gli intents accumulati
 *     finiscono nel bundle che il server chiuderà per il turno N+1).
 *  5. Riconnettersi con backoff esponenziale in caso di chiusura non
 *     richiesta, riprendendo dal `lastTurn` osservato (rejoin).
 *
 * Eventi emessi:
 *  - `connected`       ()                   → WS aperto, `join`/`rejoin` inviato.
 *  - `lobby`           (payload.lobby, myClientID)  → ricevuto `lobby_info`.
 *  - `prestart`        (payload)            → partita imminente, info mappa.
 *  - `gameStart`       (gameStartInfo, myClientID, backlog:Turn[]) → `start`.
 *  - `turn`            (turn)               → turno di gioco.
 *  - `desync`          (payload)            → hash divergente (solo log).
 *  - `gameEnd`         ({ reason, code? })  → partita terminata (chiusura o error).
 *  - `disconnected`    ({ code, reason, willReconnect })
 *  - `error`           (Error)              → errore non fatale del socket.
 *
 * Iniezione di dipendenze:
 *  - `wsConstructor`: per default la classe `WebSocket` di `ws`, ma i
 *    test passano una fake per verificare encode/decode e la sequenza di
 *    join senza aprire socket reali.
 *  - `setTimeoutFn` / `clearTimeoutFn`: stessi motivi (timer fittizi nei test).
 *
 * Riferimenti:
 *  - OpenFrontIO-ref/src/client/Transport.ts:321-417 (connectRemote, joinGame).
 *  - OpenFrontIO-ref/src/server/Worker.ts:297-500    (validazione ClientMessage).
 *  - Rao & Georgeff (1995), §3: il livello trasporto è il "sensor/effector"
 *    interface tra l'agente e l'ambiente esterno.
 */

import { EventEmitter } from "node:events";
import WebSocketDefault from "ws";

import {
  ClientMessageType,
  CloseCode,
  ServerMessageType,
  browserHeaders,
  buildGameUrl,
  decode,
  encode,
  makeIntentMessage,
  makeJoinMessage,
  makePingMessage,
  makeRejoinMessage,
} from "./protocol.js";

/** Stati finiti della connessione. */
export const State = Object.freeze({
  IDLE: "idle",
  CONNECTING: "connecting",
  JOIN_SENT: "join_sent",
  LOBBY: "lobby",
  PRESTART: "prestart",
  IN_GAME: "in_game",
  ENDED: "ended",
  CLOSED: "closed",
});

const DEFAULT_PING_MS = 5_000;
const DEFAULT_BACKOFF_BASE_MS = 500;
const DEFAULT_BACKOFF_MAX_MS = 30_000;

/**
 * @typedef {Object} GameClientOptions
 * @property {string}  host                — es. "openfront.io" o "localhost:3000"
 * @property {string}  gameID              — 8 caratteri alfanumerici
 * @property {number}  numWorkers          — numero di worker dell'ambiente
 * @property {string}  username            — 3..27 caratteri
 * @property {string}  token               — UUID persistente (dev) o JWT (prod)
 * @property {string|null} [turnstileToken]— Cloudflare Turnstile (prod). null=dev.
 * @property {string|null} [clanTag]
 * @property {object}  [cosmetics]
 * @property {boolean} [secure]            — true => wss, false => ws (default true)
 * @property {boolean} [reconnect]         — abilita il backoff (default true)
 * @property {number}  [pingIntervalMs]    — heartbeat client (default 5000)
 * @property {number}  [backoffBaseMs]
 * @property {number}  [backoffMaxMs]
 * @property {number}  [maxReconnectAttempts]
 * @property {Function}[wsConstructor]     — iniezione per i test
 * @property {Function}[setTimeoutFn]
 * @property {Function}[clearTimeoutFn]
 * @property {object}  [extraHeaders]      — header HTTP aggiuntivi
 */

export class GameClient extends EventEmitter {
  /** @param {GameClientOptions} options */
  constructor(options) {
    super();
    this.#validate(options);
    this.opts = {
      secure: true,
      reconnect: true,
      pingIntervalMs: DEFAULT_PING_MS,
      backoffBaseMs: DEFAULT_BACKOFF_BASE_MS,
      backoffMaxMs: DEFAULT_BACKOFF_MAX_MS,
      maxReconnectAttempts: Infinity,
      clanTag: null,
      cosmetics: {},
      turnstileToken: null,
      extraHeaders: {},
      wsConstructor: WebSocketDefault,
      setTimeoutFn: setTimeout,
      clearTimeoutFn: clearTimeout,
      ...options,
    };

    /** @type {string} */
    this.state = State.IDLE;
    /** @type {any|null} */
    this.socket = null;
    /** @type {Array<object>} coda di intents non ancora spediti */
    this.intentQueue = [];
    /** @type {number} ultimo turno visto — usato dal rejoin */
    this.lastTurn = -1;
    /** @type {string|null} assegnato dal server in `lobby_info`/`start` */
    this.myClientID = null;
    /** @type {number} tentativi di riconnessione consecutivi */
    this.reconnectAttempts = 0;
    this.pingTimer = null;
    this.reconnectTimer = null;
    this.manuallyClosed = false;
    /** true se abbiamo già sparato almeno una volta `gameStart`. */
    this.gameStarted = false;
  }

  // ---------------------------------------------------------------------
  // API pubblica
  // ---------------------------------------------------------------------

  /**
   * Apre la connessione. Se la partita era già iniziata e stiamo
   * riconnettendoci, usa `rejoin` con l'ultimo turno osservato.
   */
  connect() {
    if (this.state !== State.IDLE && this.state !== State.CLOSED) {
      throw new Error(`connect() non valido dallo stato ${this.state}`);
    }
    this.manuallyClosed = false;
    this.#openSocket();
  }

  /**
   * Accoda un intent per la prossima finestra di turno. Il server OpenFront
   * gira a 100 ms: chiamare `sendIntent(i)` subito dopo aver ricevuto il
   * turno N fa sì che `i` finisca nel turno N+1 (o N+2, a seconda della
   * latenza). Se il socket non è aperto l'intent viene comunque messo in
   * coda e spedito al primo turno utile dopo la riconnessione.
   * @param {object} intent
   */
  sendIntent(intent) {
    if (!intent || typeof intent !== "object" || typeof intent.type !== "string") {
      throw new TypeError("sendIntent richiede un oggetto con `type` stringa");
    }
    this.intentQueue.push(intent);
    // Se siamo già in partita e il socket è pronto, uno `sendIntent` può
    // partire subito: il server li accumula comunque fino alla prossima
    // `turn boundary`. Per rigore al brief ("shipped at next turn boundary")
    // non svuotiamo la coda finché non arriva un `turn`: vedi `#flushQueue`.
  }

  /** Snapshot (read-only) della coda attuale. Utile ai test. */
  pendingIntents() {
    return [...this.intentQueue];
  }

  /**
   * Chiude volontariamente la connessione senza riconnettere.
   * @param {number} [code]  — default 1000 (normal closure)
   * @param {string} [reason]
   */
  close(code = CloseCode.NORMAL, reason = "client close") {
    this.manuallyClosed = true;
    this.#clearTimers();
    if (this.socket && this.socket.readyState <= 1 /* OPEN */) {
      try {
        this.socket.close(code, reason);
      } catch {
        /* il socket può essere già chiuso */
      }
    }
    this.state = State.CLOSED;
  }

  // ---------------------------------------------------------------------
  // Validazione e costruzione socket
  // ---------------------------------------------------------------------

  #validate(o) {
    if (!o || typeof o !== "object") {
      throw new TypeError("GameClient: options obbligatorio");
    }
    const required = ["host", "gameID", "numWorkers", "username", "token"];
    for (const k of required) {
      if (o[k] === undefined || o[k] === null || o[k] === "") {
        throw new TypeError(`GameClient: opzione obbligatoria mancante: ${k}`);
      }
    }
  }

  #openSocket() {
    const url = buildGameUrl({
      host: this.opts.host,
      gameID: this.opts.gameID,
      numWorkers: this.opts.numWorkers,
      secure: this.opts.secure,
    });
    this.state = State.CONNECTING;
    const headers = { ...browserHeaders(this.opts.host), ...this.opts.extraHeaders };

    let ws;
    try {
      ws = new this.opts.wsConstructor(url, { headers });
    } catch (err) {
      // Errore sincrono (URL malformato, ecc.) → propaghiamo e pianifichiamo
      // la riconnessione se configurata.
      this.emit("error", err);
      this.#scheduleReconnectIfNeeded({ code: 0, reason: String(err.message ?? err) });
      return;
    }
    this.socket = ws;
    this.#wireSocket(ws);
  }

  #wireSocket(ws) {
    // `ws` (Node) usa `on('open'|'message'|'close'|'error')`. Per robustezza
    // supportiamo anche l'API browser (`onopen`, ecc.) nel caso di mock.
    const bind = (event, handler) => {
      if (typeof ws.on === "function") ws.on(event, handler);
      else ws[`on${event}`] = handler;
    };
    bind("open", () => this.#onOpen());
    bind("message", (data) => this.#onRawMessage(data));
    bind("close", (code, reason) => this.#onClose(code, reason));
    bind("error", (err) => this.emit("error", err instanceof Error ? err : new Error(String(err))));
  }

  // ---------------------------------------------------------------------
  // Handlers eventi WebSocket
  // ---------------------------------------------------------------------

  #onOpen() {
    // Scegli join vs rejoin sulla base dello stato: se avevamo visto
    // almeno un turno, siamo in un tentativo di riconnessione e il server
    // si aspetta `rejoin` + `lastTurn` per replayarci i turni persi.
    const msg =
      this.lastTurn >= 0
        ? makeRejoinMessage({
            gameID: this.opts.gameID,
            token: this.opts.token,
            lastTurn: this.lastTurn,
          })
        : makeJoinMessage({
            gameID: this.opts.gameID,
            username: this.opts.username,
            token: this.opts.token,
            turnstileToken: this.opts.turnstileToken,
            clanTag: this.opts.clanTag,
            cosmetics: this.opts.cosmetics,
          });

    this.#rawSend(msg);
    this.state = State.JOIN_SENT;
    this.reconnectAttempts = 0;
    this.#startPing();
    this.emit("connected", { rejoin: msg.type === ClientMessageType.REJOIN });
  }

  #onRawMessage(data) {
    const msg = decode(data);
    if (!msg) {
      this.emit("error", new Error("messaggio non decodificabile"));
      return;
    }
    this.#dispatchServerMessage(msg);
  }

  #dispatchServerMessage(msg) {
    switch (msg.type) {
      case ServerMessageType.LOBBY_INFO: {
        this.myClientID = msg.myClientID ?? this.myClientID;
        this.state = State.LOBBY;
        this.emit("lobby", { lobby: msg.lobby, myClientID: this.myClientID });
        return;
      }
      case ServerMessageType.PRESTART: {
        this.state = State.PRESTART;
        this.emit("prestart", {
          gameMap: msg.gameMap,
          gameMapSize: msg.gameMapSize,
        });
        return;
      }
      case ServerMessageType.START: {
        this.state = State.IN_GAME;
        if (msg.myClientID) this.myClientID = msg.myClientID;
        // I `turns` inclusi in `start` sono eventuali turn persi: li
        // consegnamo come backlog, poi emettiamo `gameStart` una volta sola.
        const backlog = Array.isArray(msg.turns) ? msg.turns : [];
        for (const t of backlog) this.#consumeTurn(t, /*emit=*/ true);
        if (!this.gameStarted) {
          this.gameStarted = true;
          this.emit("gameStart", {
            gameStartInfo: msg.gameStartInfo,
            myClientID: this.myClientID,
            backlog,
          });
        }
        // Il flush degli intents avviene al primo `turn` ricevuto da qui.
        return;
      }
      case ServerMessageType.TURN: {
        if (this.state !== State.IN_GAME) this.state = State.IN_GAME;
        this.#consumeTurn(msg.turn, /*emit=*/ true);
        // Al turn boundary: svuotiamo la coda degli intents.
        this.#flushQueue();
        return;
      }
      case ServerMessageType.PING: {
        // Il server ci risponde al ping — niente da fare, è solo keepalive.
        return;
      }
      case ServerMessageType.DESYNC: {
        this.emit("desync", msg);
        return;
      }
      case ServerMessageType.ERROR: {
        this.emit("error", new Error(`${msg.error}: ${msg.message ?? ""}`));
        return;
      }
      default:
        this.emit("error", new Error(`tipo messaggio sconosciuto: ${msg.type}`));
    }
  }

  #consumeTurn(turn, emit) {
    if (!turn || typeof turn.turnNumber !== "number") return;
    this.lastTurn = Math.max(this.lastTurn, turn.turnNumber);
    if (emit) this.emit("turn", turn);
  }

  #onClose(code, reason) {
    this.#clearTimers();
    const reasonStr = typeof reason === "string" ? reason : reason?.toString?.() ?? "";
    const willReconnect =
      !this.manuallyClosed &&
      this.opts.reconnect &&
      code !== CloseCode.PROTOCOL_ERROR &&
      this.reconnectAttempts < this.opts.maxReconnectAttempts;

    this.emit("disconnected", { code, reason: reasonStr, willReconnect });

    // Un close dopo `gameStart` è, per semantica del server, fine partita
    // (lato transport non abbiamo un evento `end` distinto: il server non
    // replica `GameUpdateViewData` via WS — vedi PROTOCOL.md §7). Se la
    // chiusura non è dovuta a un errore di rete recuperabile la trattiamo
    // come `gameEnd`; altrimenti la riconnessione tenterà il rejoin.
    if (this.gameStarted && !willReconnect) {
      this.emit("gameEnd", { reason: reasonStr, code });
    }

    if (willReconnect) {
      this.state = State.CONNECTING;
      this.#scheduleReconnectIfNeeded({ code, reason: reasonStr });
    } else {
      this.state = State.CLOSED;
    }
  }

  // ---------------------------------------------------------------------
  // Invio / coda
  // ---------------------------------------------------------------------

  #rawSend(msg) {
    if (!this.socket || this.socket.readyState !== 1 /* OPEN */) return false;
    try {
      this.socket.send(encode(msg));
      return true;
    } catch (err) {
      this.emit("error", err);
      return false;
    }
  }

  #flushQueue() {
    if (!this.intentQueue.length) return;
    // Drain in ordine FIFO: ogni intent diventa un `ClientIntentMessage`.
    const toSend = this.intentQueue;
    this.intentQueue = [];
    for (const intent of toSend) {
      if (!this.#rawSend(makeIntentMessage(intent))) {
        // Se lo send fallisce, rimettiamo in coda i restanti e stop.
        this.intentQueue.unshift(intent);
        break;
      }
    }
  }

  // ---------------------------------------------------------------------
  // Timer: ping e riconnessione
  // ---------------------------------------------------------------------

  #startPing() {
    this.#stopPing();
    if (!this.opts.pingIntervalMs) return;
    const tick = () => {
      if (this.state === State.CLOSED) return;
      this.#rawSend(makePingMessage());
      this.pingTimer = this.opts.setTimeoutFn(tick, this.opts.pingIntervalMs);
    };
    this.pingTimer = this.opts.setTimeoutFn(tick, this.opts.pingIntervalMs);
  }

  #stopPing() {
    if (this.pingTimer) {
      this.opts.clearTimeoutFn(this.pingTimer);
      this.pingTimer = null;
    }
  }

  #clearTimers() {
    this.#stopPing();
    if (this.reconnectTimer) {
      this.opts.clearTimeoutFn(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  #scheduleReconnectIfNeeded(_info) {
    if (this.manuallyClosed || !this.opts.reconnect) return;
    if (this.reconnectAttempts >= this.opts.maxReconnectAttempts) return;
    const attempt = this.reconnectAttempts++;
    // Backoff esponenziale con jitter modesto (±20%).
    const base = Math.min(
      this.opts.backoffBaseMs * 2 ** attempt,
      this.opts.backoffMaxMs,
    );
    const jitter = base * 0.2 * (Math.random() * 2 - 1);
    const delay = Math.max(0, Math.round(base + jitter));
    this.reconnectTimer = this.opts.setTimeoutFn(() => {
      this.reconnectTimer = null;
      this.#openSocket();
    }, delay);
  }
}
