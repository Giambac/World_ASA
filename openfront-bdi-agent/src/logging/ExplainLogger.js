/**
 * ExplainLogger — log strutturato del ciclo BDI per la spiegabilità.
 *
 * Il valore didattico di un agente BDI sta tutto qui: ogni decisione deve
 * essere *ispezionabile a posteriori*. Un osservatore (l'esaminatore, in
 * questo caso) deve poter ricostruire, tick per tick, **perché** l'agente
 * abbia preferito un piano a un altro, **quali belief** abbiano sostenuto
 * la scelta e **quale azione** sia stata effettivamente emessa.
 *
 * Per onorare quel requisito (Rao & Georgeff 1995, §4 "Discussion"; Bratman
 * 1987, cap. 5: la rideliberazione è giustificabile solo se le ragioni del
 * commitment sono esplicite) questo modulo produce, per ogni `onTurn`
 * dell'`Agent`, un record JSON con la forma indicata dal brief Fase 7:
 *
 * ```json
 * {
 *   "tick": 142,
 *   "beliefsSalient": { "underAttack": true, "gold": 1820, "threatTop": "P7@0.83" },
 *   "desires": [ {"id": "Survive", "u": 0.91}, {"id": "Expand", "u": 0.44} ],
 *   "chosenIntention": { "planId": "HoldFrontline", "desireId": "Survive" },
 *   "action": { "type": "attack", "target": [84,31], "troops": 5000 },
 *   "why": "Survive utility 0.91 > Expand 0.44; mantenuto single-minded commitment"
 * }
 * ```
 *
 * Il campo `why` è in italiano per scelta esplicita del brief: è la riga che
 * il professore leggerà durante il discussion. Il resto dei campi è in
 * inglese per allinearsi al codice e per consentire post-processing tipato.
 *
 * Design:
 *  - **Sink intercambiabile**. La destinazione (file JSONL, stream, callback
 *    di test, console) è iniettabile. Default zero-config: niente file
 *    aperto finché qualcuno non lo chiede esplicitamente — così istanze
 *    create dai test non lasciano artefatti su disco.
 *  - **Sincrono per default**. Usiamo `writeSync` invece di `createWriteStream`
 *    per evitare race in coda al programma: se l'agente crasha o la VM
 *    muore, le righe già flushate restano persistenti senza buffer perso.
 *    Il throughput non è una preoccupazione (un record ogni 100 ms).
 *  - **Compatibile con il logger duck-typed** già consumato da `Agent`
 *    (`info/warn/debug`): l'Agent non distingue fra il logger "vecchio" e
 *    questo, basta che si comportino come funzioni. In più espone
 *    `logCycle({ … })` che `Agent` chiama in coda a ogni `onTurn`.
 *  - **Tollerante allo stato parziale**. Se la BeliefBase non ha ancora
 *    derived (es. perché i test ne usano una mock) i campi mancanti
 *    diventano `null`/`undefined` invece di lanciare. La spiegabilità non
 *    deve mai mandare in crash il ciclo BDI.
 *
 * Riferimenti:
 *  - Rao & Georgeff (1995), §4 sull'osservabilità del ciclo "options/filter".
 *  - Bratman (1987), cap. 5: la giustificazione del commitment.
 *  - Wooldridge (2009), §4.6.4 "Hybrid agents": logging come pre-condizione
 *    della verifica di un agente reattivo-deliberativo.
 */

import { closeSync, mkdirSync, openSync, writeSync } from "node:fs";
import { dirname, resolve } from "node:path";

/**
 * @typedef {Object} ExplainRecord
 * @property {number} tick
 * @property {string} time                      — ISO 8601 di emissione.
 * @property {Object} beliefsSalient
 * @property {Array<{id:string, u:number}>} desires
 * @property {{planId:string, desireId:string, status:string}|null} chosenIntention
 * @property {object|null} action               — descrittore d'azione (pre-traduzione).
 * @property {object|null} dispatched           — Intent realmente inviato al trasporto.
 * @property {boolean} idle                     — true se l'agente sta usando l'Idle.
 * @property {boolean} reconsidered             — true se questo tick è andato in filter().
 * @property {string} why                       — spiegazione human-readable (italiano).
 *
 * @typedef {Object} ExplainLoggerOptions
 * @property {string} [filePath]
 *   Percorso del file JSONL. Se assente e `stream`/`sink` non sono dati,
 *   il logger funziona in modalità "no-op persistenza": utile nei test.
 * @property {NodeJS.WritableStream} [stream]
 *   Stream destinazione (es. `process.stdout`). Sostituisce il file.
 * @property {(line:string, record:ExplainRecord)=>void} [sink]
 *   Callback chiamato per ogni record (la stringa già serializzata e il
 *   record come oggetto). Pensato per i test.
 * @property {()=>Date} [now]                   — provider di tempo iniettabile.
 */

export class ExplainLogger {
  /** @param {ExplainLoggerOptions} [opts] */
  constructor(opts = {}) {
    this.filePath = opts.filePath ?? null;
    this.stream = opts.stream ?? null;
    this.sink = opts.sink ?? null;
    this.now = opts.now ?? (() => new Date());

    /** Numero di record emessi (utile per metriche e test). */
    this.records = 0;
    /** Ultimo record emesso (esposto per i test e per l'introspezione runtime). */
    this.lastRecord = null;

    this.#fd = null;
    if (this.filePath && !this.stream && !this.sink) {
      try {
        mkdirSync(dirname(this.filePath), { recursive: true });
      } catch {
        /* già esistente o non serve: openSync segnalerà eventuali errori reali */
      }
      this.#fd = openSync(this.filePath, "a");
    }
  }

  /**
   * Costruisce il path canonico `logs/run-<timestamp>.jsonl` previsto dal
   * brief Fase 7. Estratto come metodo statico per non forzare l'apertura
   * del file dentro al costruttore (utile ai test e a chi vuole solo il
   * nome senza side effects).
   *
   * @param {string} [baseDir="logs"]
   * @param {Date}   [now=new Date()]
   */
  static defaultLogPath(baseDir = "logs", now = new Date()) {
    const stamp = now.toISOString().replace(/[:.]/g, "-");
    return resolve(baseDir, `run-${stamp}.jsonl`);
  }

  /**
   * Variante "comoda": apre direttamente sul path canonico, creando la
   * directory `logs/` se serve. Wrapper sopra il costruttore.
   */
  static forDefaultFile(baseDir = "logs", now = new Date()) {
    return new ExplainLogger({ filePath: ExplainLogger.defaultLogPath(baseDir, now), now: () => now });
  }

  /**
   * Costruisce un record dal contesto del ciclo BDI corrente e lo emette.
   * Pensato per essere chiamato da `Agent.onTurn()` in coda al ciclo,
   * quando `lastCycle` è già stato calcolato.
   *
   * @param {Object} ctx
   * @param {import("../bdi/BeliefBase.js").BeliefBase} ctx.beliefs
   * @param {Array<{id:string, utility:number}>} ctx.desires
   * @param {import("../bdi/IntentionStack.js").IntentionStack} ctx.intentions
   * @param {object} ctx.cycle              — `agent.lastCycle`.
   * @param {string} [ctx.commitment]       — strategia attiva (per la `why`).
   * @returns {ExplainRecord|null}
   */
  logCycle(ctx) {
    if (!ctx || !ctx.cycle) return null;
    const record = buildExplainRecord({ ...ctx, time: this.now() });
    this.write(record);
    return record;
  }

  /**
   * Scrive un record (serializzato in JSONL) sulla destinazione configurata.
   * I record che non hanno tick (eventi di servizio passati via info/warn)
   * vengono comunque persistiti come riga JSON, distinguibili dal campo
   * `level`. Questo unifica log applicativo e log esplicativo nello stesso
   * file di partita.
   *
   * @param {ExplainRecord|object} record
   */
  write(record) {
    const line = JSON.stringify(record);
    this.records += 1;
    this.lastRecord = record;
    if (this.sink) {
      this.sink(line, record);
      return;
    }
    if (this.stream && typeof this.stream.write === "function") {
      this.stream.write(line + "\n");
      return;
    }
    if (this.#fd != null) {
      writeSync(this.#fd, line + "\n");
    }
  }

  /** Chiude il file descriptor (no-op se non aperto). Idempotente. */
  close() {
    if (this.#fd != null) {
      try {
        closeSync(this.#fd);
      } catch {
        /* già chiuso o file system removed: niente da fare */
      }
      this.#fd = null;
    }
  }

  // ------------------------------------------------------------------
  // Compatibilità con l'interfaccia "logger" duck-typed di Agent.js
  // (Agent chiama logger?.info/warn/debug con (msg, meta)).
  // ------------------------------------------------------------------

  info(msg, meta) {
    this.write(this.#metaRecord("info", msg, meta));
  }

  warn(msg, meta) {
    this.write(this.#metaRecord("warn", msg, meta));
  }

  debug(msg, meta) {
    this.write(this.#metaRecord("debug", msg, meta));
  }

  // ------------------------------------------------------------------
  // Dettagli implementativi
  // ------------------------------------------------------------------

  #fd;

  #metaRecord(level, msg, meta) {
    return {
      level,
      msg: typeof msg === "string" ? msg : String(msg),
      meta: meta ?? null,
      time: this.now().toISOString(),
    };
  }
}

/**
 * Pure: costruisce un record d'esplicazione a partire dal contesto del
 * ciclo. Estratta perché sia testabile in isolamento.
 *
 * @param {{
 *   beliefs: import("../bdi/BeliefBase.js").BeliefBase,
 *   desires: Array<{id:string, utility:number}>,
 *   intentions: import("../bdi/IntentionStack.js").IntentionStack,
 *   cycle: object,
 *   commitment?: string,
 *   time?: Date,
 * }} ctx
 * @returns {ExplainRecord}
 */
export function buildExplainRecord(ctx) {
  const { beliefs, desires = [], intentions, cycle, commitment, time = new Date() } = ctx;
  const desiresOut = (Array.isArray(desires) ? desires : [])
    .map((d) => ({ id: d.id, u: round(d.utility ?? 0) }))
    .sort((a, b) => b.u - a.u);
  return {
    tick: Number.isFinite(cycle?.tick) ? cycle.tick : (beliefs?.tick ?? 0),
    time: time.toISOString?.() ?? new Date().toISOString(),
    beliefsSalient: salientBeliefs(beliefs),
    desires: desiresOut,
    chosenIntention: chosenIntentionOf(intentions, cycle),
    action: cycle?.action ?? null,
    dispatched: cycle?.dispatched ?? null,
    idle: !!cycle?.idle,
    reconsidered: !!cycle?.reconsidered,
    why: composeWhy({ cycle, intentions, commitment, desires: desiresOut }),
  };
}

/**
 * Estrae le belief "salienti" per il log: il sottoinsieme leggibile a
 * colpo d'occhio. Tollera assenza dei derived (BeliefBase mock dei test).
 */
function salientBeliefs(beliefs) {
  const out = {
    troops: beliefs?.self?.troops ?? 0,
    gold: beliefs?.self?.gold ?? 0,
    territoryTiles: beliefs?.self?.territoryTiles ?? 0,
  };

  // Derived ufficiali della BeliefBase (Fase 3). Se non registrate (mock
  // nei test) tronchiamo silenziosamente: il log resta un best-effort.
  out.underAttack = safeDerive(beliefs, "isUnderAttack") ?? null;
  const frontline = safeDerive(beliefs, "frontlineTiles");
  if (Array.isArray(frontline)) out.frontline = frontline.length;

  // Top-threat: scansione lineare sui giocatori conosciuti. Costo O(N) con
  // N ≤ 125 (limite di OpenFront), trascurabile vs i 100 ms di tick.
  const topThreat = computeTopThreat(beliefs);
  if (topThreat) out.threatTop = `${topThreat.id}@${round(topThreat.score)}`;

  // Eventi notevoli del tick: utili per spiegare cambi di intention dovuti
  // a "important events" (Phase 5c, reconsider heuristic).
  const events = Array.isArray(beliefs?.lastEvents) ? beliefs.lastEvents : [];
  if (events.length > 0) {
    out.events = events
      .map((e) => (typeof e?.type === "string" ? e.type : null))
      .filter(Boolean);
  }
  return out;
}

function computeTopThreat(beliefs) {
  if (!beliefs || typeof beliefs.derive !== "function") return null;
  const players = beliefs.players;
  if (!players || typeof players.keys !== "function") return null;
  const myId = beliefs.self?.id ?? null;
  let best = null;
  let bestScore = 0;
  for (const id of players.keys()) {
    if (!id || id === myId) continue;
    const score = safeDerive(beliefs, "threatLevel", id);
    if (Number.isFinite(score) && score > bestScore) {
      best = id;
      bestScore = score;
    }
  }
  return best ? { id: best, score: bestScore } : null;
}

function safeDerive(beliefs, name, ...args) {
  if (!beliefs || typeof beliefs.derive !== "function") return undefined;
  try {
    return beliefs.derive(name, ...args);
  } catch {
    return undefined;
  }
}

function chosenIntentionOf(intentions, cycle) {
  if (cycle?.adopted) {
    return {
      planId: cycle.adopted.planId,
      desireId: cycle.adopted.desireId,
      status: "adopted",
    };
  }
  if (intentions && typeof intentions.top === "function") {
    const top = intentions.top();
    if (top) {
      return { planId: top.planId, desireId: top.desireId, status: top.status };
    }
  }
  return null;
}

/**
 * Compone la stringa `why` (italiano). Distingue quattro casi tipici:
 *  - Idle (stall protection);
 *  - nuova intention adottata in questo tick;
 *  - intention preservata grazie alla commitment strategy;
 *  - tick "vuoto" (nessuna intention, nessuna nuova adozione).
 */
function composeWhy({ cycle, intentions, commitment, desires }) {
  const top = desires?.[0];
  const second = desires?.[1];
  const cmpStr = top && second
    ? `${top.id} (u=${top.u}) > ${second.id} (u=${second.u})`
    : top
      ? `${top.id} (u=${top.u}) — unico desire attivo`
      : "nessun desire attivo";
  const commitmentTag = commitment ? `, commitment ${commitment}` : "";

  if (cycle?.idle) {
    return `Stall protection: nessun plan applicabile, adottata Idle al tick ${cycle.tick}${commitmentTag}`;
  }
  if (cycle?.adopted) {
    return `Adottata ${cycle.adopted.planId} per ${cycle.adopted.desireId}: ${cmpStr}${commitmentTag}`;
  }
  const stackTop = intentions?.top?.();
  if (stackTop) {
    const tag = cycle?.reconsidered
      ? "rideliberato senza cambi"
      : "reconsider=false, nessuna nuova deliberazione";
    return `Mantenuta ${stackTop.planId} per ${stackTop.desireId} (${tag}); ${cmpStr}${commitmentTag}`;
  }
  if (cycle?.done) {
    return `Plan completato al tick ${cycle.tick}; nessuna nuova adozione${commitmentTag}`;
  }
  return `Tick ${cycle?.tick ?? "?"} senza azione; ${cmpStr}${commitmentTag}`;
}

function round(n, digits = 2) {
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}
