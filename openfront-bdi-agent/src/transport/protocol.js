/**
 * protocol.js — costanti e funzioni pure di (de)serializzazione del
 * protocollo WebSocket di OpenFront.io.
 *
 * Questo modulo è intenzionalmente *senza stato* e *senza I/O*:
 *  - espone i nomi dei messaggi come costanti (per evitare stringhe
 *    magiche sparse nel codice);
 *  - fornisce factory che costruiscono i `ClientMessage` rispettando lo
 *    schema Zod di `src/core/Schemas.ts` del repo di riferimento;
 *  - offre `encode`/`decode` testabili offline e `workerPath` per il
 *    routing dell'URL WS a partire dalla `gameID`.
 *
 * Tutta la logica di rete (apertura socket, riconnessione, gestione
 * eventi) vive in `GameClient.js`. Questo separa il trasporto fisico
 * dal formato di messaggio ed è ciò che rende il livello trasporto
 * verificabile senza un server reale.
 *
 * Riferimenti al sorgente OpenFront:
 *  - OpenFrontIO-ref/src/core/Schemas.ts       (ClientMessage/ServerMessage/Intent/Turn)
 *  - OpenFrontIO-ref/src/core/Util.ts          (simpleHash)
 *  - OpenFrontIO-ref/src/core/configuration/*  (numWorkers, workerPath)
 */

// ---------------------------------------------------------------------------
// Enumerazioni dei `type` di messaggio. Corrispondono ai literal Zod di
// `Schemas.ts`. Usarle al posto di stringhe letterali evita typo silenziosi.
// ---------------------------------------------------------------------------

/** Messaggi che il client invia al server. */
export const ClientMessageType = Object.freeze({
  JOIN: "join",
  REJOIN: "rejoin",
  INTENT: "intent",
  PING: "ping",
  HASH: "hash",
  WINNER: "winner",
  LOG: "log",
});

/** Messaggi che il server invia al client. */
export const ServerMessageType = Object.freeze({
  LOBBY_INFO: "lobby_info",
  PRESTART: "prestart",
  START: "start",
  TURN: "turn",
  PING: "ping",
  DESYNC: "desync",
  ERROR: "error",
});

/** Tipi di `Intent` previsti da `Schemas.ts:29-53` (union discriminata). */
export const IntentType = Object.freeze({
  SPAWN: "spawn",
  ATTACK: "attack",
  CANCEL_ATTACK: "cancel_attack",
  BOAT: "boat",
  CANCEL_BOAT: "cancel_boat",
  ALLIANCE_REQUEST: "allianceRequest",
  ALLIANCE_REJECT: "allianceReject",
  ALLIANCE_EXTENSION: "allianceExtension",
  BREAK_ALLIANCE: "breakAlliance",
  TARGET_PLAYER: "targetPlayer",
  EMOJI: "emoji",
  DONATE_GOLD: "donate_gold",
  DONATE_TROOPS: "donate_troops",
  BUILD_UNIT: "build_unit",
  UPGRADE_STRUCTURE: "upgrade_structure",
  EMBARGO: "embargo",
  EMBARGO_ALL: "embargo_all",
  MOVE_WARSHIP: "move_warship",
  QUICK_CHAT: "quick_chat",
  MARK_DISCONNECTED: "mark_disconnected",
  DELETE_UNIT: "delete_unit",
  KICK_PLAYER: "kick_player",
  TOGGLE_PAUSE: "toggle_pause",
  UPDATE_GAME_CONFIG: "update_game_config",
});

/** Chiusure WebSocket (RFC 6455) utilizzate dal protocollo di OpenFront. */
export const CloseCode = Object.freeze({
  NORMAL: 1000,
  PROTOCOL_ERROR: 1002,
});

// ---------------------------------------------------------------------------
// simpleHash — replica bit-per-bit della funzione `simpleHash` di
// `OpenFrontIO-ref/src/core/Util.ts:118-126`. Serve a determinare il worker
// che ospita una partita: senza questo calcolo l'URL WebSocket sarebbe
// sbagliato e il server chiuderebbe la connessione.
// ---------------------------------------------------------------------------

/**
 * @param {string} str
 * @returns {number}
 */
export function simpleHash(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash = hash & hash; // forza l'aritmetica a 32 bit
  }
  return Math.abs(hash);
}

/**
 * Ritorna il segmento `wN` dell'URL WS a cui collegarsi per una data gameID.
 * @param {string} gameID
 * @param {number} numWorkers
 * @returns {string} es. `"w11"`
 */
export function workerPath(gameID, numWorkers) {
  if (!Number.isFinite(numWorkers) || numWorkers <= 0) {
    throw new RangeError(`numWorkers deve essere > 0 (ricevuto ${numWorkers})`);
  }
  return `w${simpleHash(gameID) % numWorkers}`;
}

/**
 * Costruisce l'URL WebSocket per il canale di gioco di una partita.
 * @param {{host:string, gameID:string, numWorkers:number, secure?:boolean}} opts
 * @returns {string}
 */
export function buildGameUrl({ host, gameID, numWorkers, secure = true }) {
  const scheme = secure ? "wss" : "ws";
  return `${scheme}://${host}/${workerPath(gameID, numWorkers)}`;
}

/**
 * Costruisce l'URL del canale `/lobbies` (elenco partite pubbliche).
 * Il worker è scelto a caso perché tutti espongono lo stesso broadcast.
 * @param {{host:string, numWorkers:number, workerIndex?:number, secure?:boolean}} opts
 * @returns {string}
 */
export function buildLobbiesUrl({
  host,
  numWorkers,
  workerIndex = Math.floor(Math.random() * numWorkers),
  secure = true,
}) {
  const scheme = secure ? "wss" : "ws";
  return `${scheme}://${host}/w${workerIndex}/lobbies`;
}

/**
 * Header HTTP compatibili con un browser reale, necessari per superare
 * l'edge Cloudflare di `openfront.io` quando ci colleghiamo da Node.
 * Non aggira Turnstile: replica solo ciò che fa `Transport.ts`.
 * @param {string} host
 */
export function browserHeaders(host) {
  return {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
      "(KHTML, like Gecko) Chrome/131.0 Safari/537.36",
    Origin: `https://${host}`,
    "Accept-Language": "en-US,en;q=0.9",
    "Cache-Control": "no-cache",
    Pragma: "no-cache",
  };
}

// ---------------------------------------------------------------------------
// Factory di `ClientMessage`. Sono funzioni pure, non toccano lo stato del
// socket: il caller le usa come `ws.send(encode(makeJoinMessage(...)))`.
// Questa separazione rende banali i test (nessun mock di rete richiesto).
// ---------------------------------------------------------------------------

/**
 * @param {{gameID:string, username:string, token:string,
 *          turnstileToken?:string|null, clanTag?:string|null,
 *          cosmetics?:object}} p
 */
export function makeJoinMessage({
  gameID,
  username,
  token,
  turnstileToken = null,
  clanTag = null,
  cosmetics = {},
}) {
  return {
    type: ClientMessageType.JOIN,
    gameID,
    username,
    clanTag,
    cosmetics,
    turnstileToken,
    token,
  };
}

/**
 * @param {{gameID:string, token:string, lastTurn:number}} p
 */
export function makeRejoinMessage({ gameID, token, lastTurn }) {
  return {
    type: ClientMessageType.REJOIN,
    gameID,
    lastTurn,
    token,
  };
}

/**
 * @param {object} intent — un oggetto conforme alla union `Intent` di Schemas.ts
 */
export function makeIntentMessage(intent) {
  if (!intent || typeof intent !== "object" || typeof intent.type !== "string") {
    throw new TypeError("intent deve essere un oggetto con un campo `type`");
  }
  return { type: ClientMessageType.INTENT, intent };
}

export function makePingMessage() {
  return { type: ClientMessageType.PING };
}

/**
 * @param {{hash:number, turnNumber:number}} p
 */
export function makeHashMessage({ hash, turnNumber }) {
  return { type: ClientMessageType.HASH, hash, turnNumber };
}

// ---------------------------------------------------------------------------
// encode / decode — confini del modulo verso il WebSocket.
// OpenFront usa JSON text frames UTF-8 senza compressione (verificato in
// `Transport.ts` lato client e `Worker.ts` lato server), quindi qui basta
// un thin wrapper su JSON che normalizzi gli input tipici di `ws` (Buffer,
// ArrayBuffer, string).
// ---------------------------------------------------------------------------

/**
 * Serializza un `ClientMessage` in una stringa JSON pronta per `ws.send`.
 * @param {object} msg
 * @returns {string}
 */
export function encode(msg) {
  if (!msg || typeof msg !== "object" || typeof msg.type !== "string") {
    throw new TypeError("encode: atteso oggetto con campo `type` stringa");
  }
  return JSON.stringify(msg);
}

/**
 * Deserializza un frame ricevuto via WebSocket. Accetta `string`, `Buffer`,
 * `ArrayBuffer`, o `Uint8Array` per compatibilità con la libreria `ws`.
 * Ritorna l'oggetto decodificato oppure `null` se il payload non è JSON
 * valido o non ha un campo `type` stringa.
 * @param {string|Buffer|ArrayBuffer|Uint8Array} data
 * @returns {object|null}
 */
export function decode(data) {
  let text;
  if (typeof data === "string") {
    text = data;
  } else if (data instanceof ArrayBuffer) {
    text = new TextDecoder("utf-8").decode(new Uint8Array(data));
  } else if (data && typeof data === "object" && "byteLength" in data) {
    // Buffer o Uint8Array → entrambi passano da qui.
    text = data.toString("utf-8");
  } else {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || typeof parsed.type !== "string") {
    return null;
  }
  return parsed;
}
