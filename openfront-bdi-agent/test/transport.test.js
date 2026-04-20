/**
 * transport.test.js — test offline del livello di trasporto (Fase 2).
 *
 * Strategia: la classe `GameClient` accetta in costruttore un `wsConstructor`
 * sostituibile, quindi iniettiamo qui un `MockWebSocket` che simula l'API di
 * `ws` senza toccare la rete. I test verificano:
 *   - le funzioni pure di `protocol.js` (encode/decode/workerPath/factories);
 *   - la sequenza di join inviata all'apertura;
 *   - la macchina a stati rispetto ai ServerMessage principali;
 *   - lo svuotamento della coda di intents al turn boundary;
 *   - la riemissione di `turn` e di `gameEnd` su chiusura.
 *
 * Eseguito con `node --test` (richiesto: Node ≥ 20).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import {
  ClientMessageType,
  IntentType,
  ServerMessageType,
  buildGameUrl,
  decode,
  encode,
  makeIntentMessage,
  makeJoinMessage,
  makePingMessage,
  simpleHash,
  workerPath,
} from "../src/transport/protocol.js";
import { GameClient, State } from "../src/transport/GameClient.js";

// ---------------------------------------------------------------------------
// MockWebSocket — interfaccia compatibile con la libreria `ws`.
// ---------------------------------------------------------------------------
class MockWebSocket extends EventEmitter {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  static instances = [];

  constructor(url, options = {}) {
    super();
    this.url = url;
    this.options = options;
    this.readyState = MockWebSocket.CONNECTING;
    this.sent = [];
    MockWebSocket.instances.push(this);
  }

  send(data) {
    if (this.readyState !== MockWebSocket.OPEN) {
      throw new Error("send on non-open socket");
    }
    this.sent.push(data);
  }

  close(code = 1000, reason = "") {
    if (this.readyState === MockWebSocket.CLOSED) return;
    this.readyState = MockWebSocket.CLOSED;
    this.emit("close", code, Buffer.from(reason));
  }

  // Helpers test-only (non fanno parte dell'API `ws`)
  _open() {
    this.readyState = MockWebSocket.OPEN;
    this.emit("open");
  }
  _inboundJson(obj) {
    this.emit("message", Buffer.from(JSON.stringify(obj)));
  }
  _serverClose(code, reason = "") {
    this.readyState = MockWebSocket.CLOSED;
    this.emit("close", code, Buffer.from(reason));
  }
  _error(err) {
    this.emit("error", err);
  }
}

// ---------------------------------------------------------------------------
// Fake timers semplici per evitare di attendere il backoff reale.
// ---------------------------------------------------------------------------
function makeFakeTimers() {
  const pending = new Map();
  let nextId = 1;
  let now = 0;
  const setTimeoutFn = (fn, ms) => {
    const id = nextId++;
    pending.set(id, { fn, runAt: now + ms });
    return id;
  };
  const clearTimeoutFn = (id) => pending.delete(id);
  const tick = (ms) => {
    now += ms;
    for (const [id, t] of [...pending.entries()]) {
      if (t.runAt <= now) {
        pending.delete(id);
        t.fn();
      }
    }
  };
  const pendingCount = () => pending.size;
  return { setTimeoutFn, clearTimeoutFn, tick, pendingCount };
}

function mkClient(overrides = {}) {
  const timers = makeFakeTimers();
  const client = new GameClient({
    host: "localhost:3000",
    gameID: "ABCDEFGH",
    numWorkers: 1,
    username: "TestAgent",
    token: "11111111-1111-1111-1111-111111111111",
    secure: false,
    reconnect: false,
    pingIntervalMs: 0, // disattiva il ping per i test deterministici
    wsConstructor: MockWebSocket,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    ...overrides,
  });
  return { client, timers };
}

// ---------------------------------------------------------------------------
// protocol.js — funzioni pure
// ---------------------------------------------------------------------------

describe("protocol.simpleHash", () => {
  it("is deterministic and non-negative", () => {
    const h1 = simpleHash("EpTX1GxA");
    const h2 = simpleHash("EpTX1GxA");
    assert.equal(h1, h2);
    assert.ok(h1 >= 0);
    assert.notEqual(h1, simpleHash("EpTX1GxB"));
  });
});

describe("protocol.workerPath", () => {
  it("returns 'w<index>' with index < numWorkers", () => {
    for (let n = 1; n <= 8; n++) {
      const p = workerPath("ABCDEFGH", n);
      assert.match(p, /^w\d+$/);
      const idx = Number(p.slice(1));
      assert.ok(idx < n, `index ${idx} should be < ${n}`);
    }
  });
  it("rejects numWorkers <= 0", () => {
    assert.throws(() => workerPath("ABCDEFGH", 0), RangeError);
  });
});

describe("protocol.buildGameUrl", () => {
  it("emits wss by default and ws when insecure", () => {
    const u1 = buildGameUrl({ host: "openfront.io", gameID: "ABCDEFGH", numWorkers: 20 });
    const u2 = buildGameUrl({ host: "localhost:3000", gameID: "ABCDEFGH", numWorkers: 1, secure: false });
    assert.match(u1, /^wss:\/\/openfront\.io\/w\d+$/);
    assert.match(u2, /^ws:\/\/localhost:3000\/w0$/);
  });
});

describe("protocol.encode / decode", () => {
  it("round-trips a join message", () => {
    const msg = makeJoinMessage({
      gameID: "ABCDEFGH",
      username: "Foo",
      token: "uuid",
    });
    const round = decode(encode(msg));
    assert.deepEqual(round, {
      type: "join",
      gameID: "ABCDEFGH",
      username: "Foo",
      clanTag: null,
      cosmetics: {},
      turnstileToken: null,
      token: "uuid",
    });
  });
  it("decode accepts Buffer, string and ArrayBuffer", () => {
    const payload = '{"type":"ping"}';
    assert.deepEqual(decode(payload), { type: "ping" });
    assert.deepEqual(decode(Buffer.from(payload)), { type: "ping" });
    const ab = new TextEncoder().encode(payload).buffer;
    assert.deepEqual(decode(ab), { type: "ping" });
  });
  it("decode returns null on malformed JSON and on missing type", () => {
    assert.equal(decode("not json"), null);
    assert.equal(decode('{"foo":1}'), null);
    assert.equal(decode(null), null);
  });
  it("encode rejects inputs without a type", () => {
    assert.throws(() => encode({ foo: 1 }), TypeError);
  });
});

describe("protocol.makeIntentMessage", () => {
  it("wraps intents in ClientIntentMessage", () => {
    const m = makeIntentMessage({ type: IntentType.SPAWN, tile: 42 });
    assert.equal(m.type, ClientMessageType.INTENT);
    assert.deepEqual(m.intent, { type: "spawn", tile: 42 });
  });
  it("rejects non-intent arguments", () => {
    assert.throws(() => makeIntentMessage({}), TypeError);
  });
});

// ---------------------------------------------------------------------------
// GameClient — sequenze di connessione
// ---------------------------------------------------------------------------

describe("GameClient.connect — join sequence", () => {
  it("opens WS and sends a join message on open", () => {
    MockWebSocket.instances = [];
    const { client } = mkClient();
    const connected = [];
    client.on("connected", (e) => connected.push(e));
    client.connect();

    const ws = MockWebSocket.instances.at(-1);
    assert.ok(ws, "il mock socket deve essere stato costruito");
    assert.equal(client.state, State.CONNECTING);

    ws._open();

    assert.equal(client.state, State.JOIN_SENT);
    assert.equal(ws.sent.length, 1);
    const sentMsg = JSON.parse(ws.sent[0]);
    assert.equal(sentMsg.type, ClientMessageType.JOIN);
    assert.equal(sentMsg.gameID, "ABCDEFGH");
    assert.equal(sentMsg.username, "TestAgent");
    assert.equal(sentMsg.turnstileToken, null);
    assert.equal(connected.length, 1);
    assert.equal(connected[0].rejoin, false);
  });

  it("uses the configured host and worker path in the URL", () => {
    MockWebSocket.instances = [];
    const { client } = mkClient({ host: "openfront.dev", numWorkers: 2, secure: true });
    client.connect();
    const ws = MockWebSocket.instances.at(-1);
    assert.match(ws.url, /^wss:\/\/openfront\.dev\/w[01]$/);
  });

  it("transitions LOBBY → PRESTART → IN_GAME on the expected ServerMessages", () => {
    MockWebSocket.instances = [];
    const { client } = mkClient();
    const events = [];
    client.on("lobby", (e) => events.push(["lobby", e.myClientID]));
    client.on("prestart", (e) => events.push(["prestart", e.gameMap]));
    client.on("gameStart", (e) => events.push(["start", e.myClientID]));
    client.on("turn", (t) => events.push(["turn", t.turnNumber]));

    client.connect();
    const ws = MockWebSocket.instances.at(-1);
    ws._open();

    ws._inboundJson({
      type: ServerMessageType.LOBBY_INFO,
      lobby: { clients: [] },
      myClientID: "client-1",
    });
    assert.equal(client.state, State.LOBBY);

    ws._inboundJson({
      type: ServerMessageType.PRESTART,
      gameMap: "Alps",
      gameMapSize: "Normal",
    });
    assert.equal(client.state, State.PRESTART);

    ws._inboundJson({
      type: ServerMessageType.START,
      turns: [],
      gameStartInfo: { gameID: "ABCDEFGH", config: {}, players: [], lobbyCreatedAt: 0 },
      lobbyCreatedAt: 0,
      myClientID: "client-1",
    });
    assert.equal(client.state, State.IN_GAME);

    ws._inboundJson({
      type: ServerMessageType.TURN,
      turn: { turnNumber: 1, intents: [] },
    });

    assert.deepEqual(events, [
      ["lobby", "client-1"],
      ["prestart", "Alps"],
      ["start", "client-1"],
      ["turn", 1],
    ]);
    assert.equal(client.lastTurn, 1);
  });
});

// ---------------------------------------------------------------------------
// GameClient — coda di intents e turn boundary
// ---------------------------------------------------------------------------

describe("GameClient.sendIntent", () => {
  it("queues intents and flushes them when a turn is received", () => {
    MockWebSocket.instances = [];
    const { client } = mkClient();
    client.connect();
    const ws = MockWebSocket.instances.at(-1);
    ws._open();
    // Entriamo in game
    ws._inboundJson({
      type: ServerMessageType.START,
      turns: [],
      gameStartInfo: { gameID: "ABCDEFGH", config: {}, players: [], lobbyCreatedAt: 0 },
      lobbyCreatedAt: 0,
      myClientID: "me",
    });

    // Accodiamo due intents PRIMA che arrivi il prossimo turn.
    client.sendIntent({ type: IntentType.SPAWN, tile: 7 });
    client.sendIntent({ type: IntentType.ATTACK, targetID: "X", troops: 1000 });
    assert.equal(client.pendingIntents().length, 2);
    // Il socket non ha ancora visto messaggi `intent`: solo il `join`.
    assert.equal(ws.sent.filter((s) => JSON.parse(s).type === "intent").length, 0);

    // Arriva il prossimo turn: la coda deve svuotarsi.
    ws._inboundJson({
      type: ServerMessageType.TURN,
      turn: { turnNumber: 1, intents: [] },
    });

    const intents = ws.sent
      .map((s) => JSON.parse(s))
      .filter((m) => m.type === "intent")
      .map((m) => m.intent);
    assert.deepEqual(intents, [
      { type: IntentType.SPAWN, tile: 7 },
      { type: IntentType.ATTACK, targetID: "X", troops: 1000 },
    ]);
    assert.equal(client.pendingIntents().length, 0);
  });

  it("rejects intents without a type", () => {
    const { client } = mkClient();
    assert.throws(() => client.sendIntent({}), TypeError);
  });
});

// ---------------------------------------------------------------------------
// GameClient — chiusura ed errori
// ---------------------------------------------------------------------------

describe("GameClient on close", () => {
  it("emits gameEnd after gameStart when the server closes normally", () => {
    MockWebSocket.instances = [];
    const { client } = mkClient();
    const seen = [];
    client.on("gameEnd", (e) => seen.push(["end", e.code]));
    client.on("disconnected", (e) => seen.push(["disc", e.code, e.willReconnect]));

    client.connect();
    const ws = MockWebSocket.instances.at(-1);
    ws._open();
    ws._inboundJson({
      type: ServerMessageType.START,
      turns: [],
      gameStartInfo: { gameID: "ABCDEFGH", config: {}, players: [], lobbyCreatedAt: 0 },
      lobbyCreatedAt: 0,
      myClientID: "me",
    });
    ws._serverClose(1000, "bye");
    assert.deepEqual(seen, [
      ["disc", 1000, false],
      ["end", 1000],
    ]);
    assert.equal(client.state, State.CLOSED);
  });

  it("does not emit gameEnd if the connection never entered IN_GAME", () => {
    MockWebSocket.instances = [];
    const { client } = mkClient();
    let endSeen = false;
    client.on("gameEnd", () => (endSeen = true));
    client.connect();
    const ws = MockWebSocket.instances.at(-1);
    ws._open();
    ws._serverClose(1002, "Unauthorized");
    assert.equal(endSeen, false);
  });

  it("schedules a reconnect on unexpected close when reconnect is enabled", () => {
    MockWebSocket.instances = [];
    const { client, timers } = mkClient({ reconnect: true, backoffBaseMs: 100, backoffMaxMs: 200 });
    client.connect();
    let ws = MockWebSocket.instances.at(-1);
    ws._open();
    ws._inboundJson({
      type: ServerMessageType.START,
      turns: [{ turnNumber: 42, intents: [] }],
      gameStartInfo: { gameID: "ABCDEFGH", config: {}, players: [], lobbyCreatedAt: 0 },
      lobbyCreatedAt: 0,
      myClientID: "me",
    });
    assert.equal(client.lastTurn, 42);

    ws._serverClose(1006, "network drop");
    assert.equal(client.state, State.CONNECTING);
    assert.ok(timers.pendingCount() > 0, "deve esserci un timer di reconnect pianificato");

    timers.tick(1000);
    const ws2 = MockWebSocket.instances.at(-1);
    assert.notEqual(ws2, ws, "dopo il backoff deve essere stato aperto un nuovo socket");

    ws2._open();
    const sent = JSON.parse(ws2.sent[0]);
    assert.equal(sent.type, ClientMessageType.REJOIN);
    assert.equal(sent.lastTurn, 42);
  });

  it("close() is idempotent and prevents reconnect", () => {
    MockWebSocket.instances = [];
    const { client, timers } = mkClient({ reconnect: true });
    client.connect();
    const ws = MockWebSocket.instances.at(-1);
    ws._open();
    client.close();
    client.close();
    assert.equal(client.state, State.CLOSED);
    assert.equal(timers.pendingCount(), 0);
  });
});

// ---------------------------------------------------------------------------
// GameClient — ping
// ---------------------------------------------------------------------------

describe("GameClient ping", () => {
  it("sends a ping on the configured interval", () => {
    MockWebSocket.instances = [];
    const { client, timers } = mkClient({ pingIntervalMs: 5000 });
    client.connect();
    const ws = MockWebSocket.instances.at(-1);
    ws._open();
    // Il primo send è il `join`. Il ping parte dopo 5s.
    timers.tick(5000);
    const pings = ws.sent
      .map((s) => JSON.parse(s))
      .filter((m) => m.type === ClientMessageType.PING);
    assert.equal(pings.length, 1);
    assert.deepEqual(pings[0], makePingMessage());
    // Dopo altri 5s un altro ping.
    timers.tick(5000);
    const pings2 = ws.sent
      .map((s) => JSON.parse(s))
      .filter((m) => m.type === ClientMessageType.PING);
    assert.equal(pings2.length, 2);
  });
});
