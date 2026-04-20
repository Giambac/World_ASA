/**
 * Agent — orchestratore del ciclo BDI.
 *
 * Implementa il "practical reasoning cycle" di Rao & Georgeff (1995, fig. 1):
 *
 *   B := B0; I := I0
 *   while (alive):
 *     p   := get_next_percept()
 *     B   := brf(B, p)                 // belief revision
 *     if reconsider(B, I):
 *       D := options(B, I)
 *       I := filter(B, D, I)
 *     π   := plan(B, I)
 *     execute(π)                        // un passo di azione
 *     drop_successful_or_impossible(I)
 *
 * Nel nostro caso i percetti arrivano come eventi `turn` dal `GameClient`
 * (un turno = 100 ms di server-tick), dunque il ciclo è *event-driven*
 * ma deterministico rispetto al turno: niente timer interni, niente drift.
 * Ogni `onTurn()` è un giro completo del ciclo.
 *
 * Responsabilità (brief Fase 6):
 *  1. Agganciarsi al `GameClient` e tradurre i `turn` in percetti per la
 *     `BeliefBase` (belief revision).
 *  2. Chiamare `reviseCommitment` sulla `IntentionStack` — indipendentemente
 *     dal flag `reconsider`: la commitment strategy può comunque droppare
 *     intention "risolte" o "impossibili" a ogni tick (Rao & Georgeff 1995,
 *     §3: "an agent always drops successful or impossible intentions").
 *  3. Invocare l'euristico `reconsider(B, I)` e, se vero, girare
 *     `filter()` + `plan()` per adottare una nuova intention sopra quelle
 *     eventualmente già attive.
 *  4. Eseguire un singolo passo dell'intention in cima (`advance`) e
 *     dispatchare l'azione risultante al trasporto, traducendo i
 *     descrittori di dominio in `Intent` del protocollo.
 *  5. **Stall protection**: se dopo tutto questo la pila è vuota, adottare
 *     una intention Idle che consuma il tick senza agire — evita loop
 *     "morti" in cui l'agente smette di emettere qualunque cosa.
 *
 * Design:
 *  - L'`Agent` non contiene logica di dominio OpenFront: conosce solo i
 *    *tipi* di azione restituiti da `actions/index.js` e li traduce nel
 *    formato del trasporto tramite `actionToIntent`. Sostituire il dominio
 *    (altro gioco) significa rimpiazzare il traduttore, nulla di più.
 *  - Il `perceptExtractor` è iniettabile: il default estrae il minimo
 *    (tick + eventi del turno), mentre l'estrazione completa dello stato
 *    lockstep (truppe, territorio, boat, …) è un tuning di Fase 8 che
 *    può evolvere senza toccare il ciclo.
 *  - Nessun try/catch "largo" attorno al ciclo: gli errori *strutturali*
 *    (plan body mal scritto, desire che esplode) sono già isolati ai
 *    singoli moduli (`IntentionStack.advance`, `DesireLibrary`,
 *    `PlanLibrary.select`). Al livello Agent preferiamo che l'eccezione
 *    propaghi al chiamante (il `GameClient`) che può loggarla come
 *    `error` senza corrompere la belief.
 *
 * Riferimenti:
 *  - Rao & Georgeff (1995), §3 "The Abstract Interpreter".
 *  - Bratman (1987), cap. 5 "Reconsideration of Intentions".
 *  - Wooldridge (2009), cap. 4.6 "Committed Reasoners".
 */

import { BeliefBase } from "./BeliefBase.js";
import { DesireLibrary } from "./DesireLibrary.js";
import { PlanLibrary } from "./PlanLibrary.js";
import { IntentionStack } from "./IntentionStack.js";
import { options, filter, plan, createReconsider } from "./Deliberation.js";
import { actions as defaultActions } from "../domain/actions/index.js";

/**
 * Plan "Idle": corpo banale che consuma un tick senza fare nulla. È il
 * fallback che l'Agent adotta quando nessun altro plan è applicabile.
 * Tenuto privato al modulo: non deve finire nel catalogo della PlanLibrary
 * (non va scelto dal deliberation), ma solo dall'Agent come cuscinetto.
 */
const IDLE_PLAN = Object.freeze({
  id: "Idle",
  trigger: "__idle__",
  priority: -Infinity,
  context: () => true,
  body: function* () {
    // Un solo yield: così al prossimo tick il generator finisce e lo
    // stack viene ripulito da `compact()`. Rimane il warning nel log per
    // ogni turno in cui l'agente non ha trovato nulla di meglio.
    yield { type: "wait" };
  },
});

/**
 * Desire "sintetico" associato al plan Idle. Non compare mai in
 * `DesireLibrary.generateDesires`; serve solo per riempire i campi
 * obbligatori di `IntentionStack.adopt`.
 */
const IDLE_DESIRE = Object.freeze({
  id: "Idle",
  planTag: "__idle__",
  precondition: () => true,
  utility: () => 0,
  isAchieved: () => false,
});

/**
 * Traduttore da descrittori d'azione di dominio (quelli prodotti da
 * `src/domain/actions/index.js`) a `Intent` del protocollo OpenFront
 * (cfr. `IntentType` in `transport/protocol.js`).
 *
 * Azioni puramente "interne" (`wait`, `focus`) non si traducono in un
 * Intent: sono bookkeeping per il log BDI e per i loop di attesa nei
 * plan body. Tornando `null` l'Agent sa di non dover spedire nulla.
 *
 * Il mapping dei parametri "targetTile → targetID" è volutamente
 * semi-grezzo: il protocollo reale richiederebbe una `playerID` in molti
 * punti (attack, donate, alliance). Quella risoluzione sta alla
 * deliberation (i plan decidono *chi* attaccare/aiutare e passano
 * l'informazione nei payload). Qui ci limitiamo a far arrivare i campi
 * al trasporto con i nomi del protocollo — il tuning fine è Fase 8.
 *
 * @param {{type:string, [k:string]:any}} action
 * @returns {object|null}
 */
export function actionToIntent(action) {
  if (!action || typeof action.type !== "string") return null;
  switch (action.type) {
    case "wait":
    case "focus":
      return null;

    case "attack":
      return {
        type: "attack",
        targetID: action.targetID ?? null,
        targetTile: action.targetTile,
        troops: action.troops,
      };

    case "buildCity":
      return { type: "build_unit", unit: "City", tile: action.tile };
    case "buildPort":
      return { type: "build_unit", unit: "Port", tile: action.tile };
    case "buildSilo":
      return { type: "build_unit", unit: "MissileSilo", tile: action.tile };
    case "buildSam":
      return { type: "build_unit", unit: "SAMLauncher", tile: action.tile };

    case "launchMissile":
      return {
        type: "build_unit",
        unit: action.kind ?? "AtomBomb",
        tile: action.targetTile,
      };

    case "proposeAlliance":
      return { type: "allianceRequest", recipient: action.playerId };
    case "breakAlliance":
      return { type: "breakAlliance", recipient: action.playerId };
    case "embargo":
      return { type: "embargo", targetPlayerID: action.playerId };

    default:
      // Azioni sconosciute vengono propagate come-is: così plan nuovi
      // possono sperimentare nuovi Intent senza toccare l'Agent, e il
      // server respingerà lui stesso i tipi non validi.
      return { ...action };
  }
}

/**
 * Estrattore di percetti di default. Converte un `turn` del server in un
 * oggetto compatibile con `BeliefBase.update(percepts)`. È *minimale* per
 * scelta: il brief non impone qui l'estrazione completa del lockstep state
 * (che resta un lavoro di Fase 8). Il ciclo BDI funziona comunque: la
 * belief registra il tick corrente e gli eventi, sufficienti per far
 * girare `reconsider`, `options` e `filter` sulle derivate già note.
 *
 * @param {{turnNumber?:number, intents?:object[], [k:string]:any}} turn
 * @returns {import("./BeliefBase.js").Percepts}
 */
export function defaultPerceptExtractor(turn) {
  if (!turn || typeof turn !== "object") return {};
  /** @type {import("./BeliefBase.js").Percepts} */
  const percepts = {};
  if (Number.isFinite(turn.turnNumber)) percepts.tick = turn.turnNumber;
  if (Array.isArray(turn.events)) percepts.events = turn.events;
  // I campi `self`, `players`, `mapUpdates`, `inFlight` arrivano solo se
  // chi chiama ci infila percetti pre-digeriti. Il `GameClient` non li
  // produce oggi: il protocollo lockstep consegna solo gli `intents` altrui
  // e l'agente dovrebbe simulare il `GameImpl` per ricostruire lo stato.
  // Finché Phase 8 non aggiunge quel ponte, i percetti ricchi possono
  // essere iniettati dai test o da un extractor custom.
  for (const k of ["self", "players", "mapUpdates", "inFlight", "myPlayerID"]) {
    if (turn[k] !== undefined) percepts[k] = turn[k];
  }
  return percepts;
}

/**
 * @typedef {Object} AgentOptions
 * @property {object} [gameClient]          — EventEmitter con eventi `turn`, `gameEnd`; espone `sendIntent(intent)`.
 * @property {BeliefBase} [beliefs]         — istanza pre-costruita (utile ai test).
 * @property {DesireLibrary} [desireLibrary]
 * @property {PlanLibrary}   [planLibrary]
 * @property {IntentionStack} [intentions]
 * @property {object} [actions]             — mappa di factory di azioni (default: `domain/actions`).
 * @property {(turn:object)=>import("./BeliefBase.js").Percepts} [perceptExtractor]
 * @property {(action:object)=>object|null} [actionToIntent]
 * @property {(B:BeliefBase, I:IntentionStack)=>boolean} [reconsiderFn]
 *   — predicato di rideliberazione. Default: `createReconsider()`.
 * @property {{info?:Function, warn?:Function, debug?:Function}} [logger]
 *   — sink minimale per i messaggi dell'Agent (es. adozione Idle). Verrà
 *     sostituito da `ExplainLogger` in Fase 7.
 * @property {"blind"|"single-minded"|"open-minded"} [commitment]
 *   — passato alla IntentionStack se `intentions` non è fornita.
 */

export class Agent {
  /** @param {AgentOptions} [opts] */
  constructor(opts = {}) {
    this.gameClient = opts.gameClient ?? null;
    this.beliefs = opts.beliefs ?? new BeliefBase();
    this.desireLibrary = opts.desireLibrary ?? new DesireLibrary();
    this.planLibrary = opts.planLibrary ?? new PlanLibrary();
    this.intentions =
      opts.intentions ?? new IntentionStack({ strategy: opts.commitment ?? "single-minded" });
    this.actions = opts.actions ?? defaultActions;
    this.perceptExtractor = opts.perceptExtractor ?? defaultPerceptExtractor;
    this.actionToIntent = opts.actionToIntent ?? actionToIntent;
    this.reconsider = opts.reconsiderFn ?? createReconsider();
    this.logger = opts.logger ?? null;

    /** Ultimo snapshot di ciclo — usato dai test e dal logger di Fase 7. */
    this.lastCycle = null;
    /** Numero di cicli eseguiti. Utile per metriche e per i test. */
    this.ticks = 0;
    /** true se al momento l'agente sta eseguendo un'intention Idle. */
    this.isIdle = false;

    this.#boundOnTurn = (turn) => this.onTurn(turn);
    this.#boundOnGameEnd = (info) => this.onGameEnd(info);

    if (this.gameClient) this.attach(this.gameClient);
  }

  /**
   * Collega l'agente a un `GameClient` (o qualunque EventEmitter che
   * emetta `turn`/`gameEnd`). Può essere chiamato una volta sola:
   * riattaccare richiede prima `detach()`.
   * @param {import("../transport/GameClient.js").GameClient|object} gameClient
   */
  attach(gameClient) {
    if (this.gameClient && this.gameClient !== gameClient) {
      throw new Error(
        "Agent già collegato a un altro GameClient: chiamare detach() prima",
      );
    }
    if (!gameClient || typeof gameClient.on !== "function") {
      throw new TypeError("attach: gameClient deve esporre `.on(event, handler)`");
    }
    this.gameClient = gameClient;
    gameClient.on("turn", this.#boundOnTurn);
    gameClient.on("gameEnd", this.#boundOnGameEnd);
  }

  /**
   * Stacca l'agente dal `GameClient` rimuovendo i listener registrati.
   * Lascia intatte belief/intention: riattaccare riprende il ciclo.
   */
  detach() {
    const gc = this.gameClient;
    if (!gc) return;
    if (typeof gc.off === "function") {
      gc.off("turn", this.#boundOnTurn);
      gc.off("gameEnd", this.#boundOnGameEnd);
    } else if (typeof gc.removeListener === "function") {
      gc.removeListener("turn", this.#boundOnTurn);
      gc.removeListener("gameEnd", this.#boundOnGameEnd);
    }
    this.gameClient = null;
  }

  // ------------------------------------------------------------------
  // Ciclo BDI — un giro per turno
  // ------------------------------------------------------------------

  /**
   * Un giro completo del `practical reasoning cycle`.
   *
   * Ordine delle operazioni (vedi commento di testata):
   *   1. percept → belief revision
   *   2. options(B, I) — generazione desiderii correnti
   *   3. reviseCommitment(B, D) — drop automatici (successful/impossible
   *      + context/open-minded, in base alla strategia)
   *   4. se reconsider(B, I) o stack vuota → filter + adopt
   *   5. se ancora vuota → adopt Idle (stall protection)
   *   6. advance(B) — un singolo passo del generator in cima
   *   7. compact() + dispatch dell'azione al trasporto
   *
   * @param {object} turn
   */
  onTurn(turn) {
    const percepts = this.perceptExtractor(turn) ?? {};
    this.beliefs.update(percepts);

    const desires = options(this.beliefs, this.intentions, this.desireLibrary);
    this.intentions.reviseCommitment(this.beliefs, desires);

    const shouldReconsider = this.reconsider(this.beliefs, this.intentions);
    let adopted = null;
    if (shouldReconsider || this.intentions.isEmpty()) {
      const kept = filter(this.beliefs, desires, this.intentions);
      adopted = this.#adoptIfNeeded(kept);
    }

    if (this.intentions.isEmpty()) {
      this.#adoptIdle("stall protection: nessun plan applicabile");
      adopted = this.intentions.top();
    }

    const step = this.intentions.advance(this.beliefs);
    this.intentions.compact();

    /** @type {object|null} */
    let dispatched = null;
    if (step?.action) {
      dispatched = this.#dispatch(step.action);
    }

    this.ticks += 1;
    this.lastCycle = {
      tick: this.beliefs.tick,
      desires,
      reconsidered: shouldReconsider,
      adopted: adopted
        ? { planId: adopted.planId, desireId: adopted.desireId, reason: adopted.reason }
        : null,
      action: step?.action ?? null,
      dispatched,
      idle: this.isIdle,
      done: step?.done ?? false,
    };
    // Hand the cycle off to the ExplainLogger (Phase 7). Duck-typed: any
    // logger that exposes `logCycle` qualifies; loggers that only expose
    // `info/warn/debug` (test stubs) keep working unchanged.
    if (typeof this.logger?.logCycle === "function") {
      try {
        this.logger.logCycle({
          beliefs: this.beliefs,
          desires,
          intentions: this.intentions,
          cycle: this.lastCycle,
          commitment: this.intentions.strategy,
        });
      } catch (err) {
        // La spiegabilità non deve mai abbattere il ciclo: degradiamo a
        // warn sul logger stesso (se possibile) e proseguiamo.
        this.logger.warn?.("explain log failed", { err: err?.message ?? String(err) });
      }
    }
    return this.lastCycle;
  }

  /** Handler di `gameEnd` dal transport: ferma ulteriori elaborazioni. */
  onGameEnd(info) {
    this.logger?.info?.("gameEnd", info);
    this.intentions.drop("game ended");
    this.intentions.compact();
  }

  /**
   * Snapshot serializzabile dello stato corrente (pensato per i test e
   * per l'`ExplainLogger` di Fase 7).
   */
  snapshot() {
    return {
      tick: this.beliefs.tick,
      ticks: this.ticks,
      isIdle: this.isIdle,
      intentions: this.intentions.snapshot(),
      lastCycle: this.lastCycle,
    };
  }

  // ------------------------------------------------------------------
  // Dettagli implementativi
  // ------------------------------------------------------------------

  #boundOnTurn;
  #boundOnGameEnd;

  /**
   * Prende in input il risultato di `filter()` (desire da perseguire,
   * con i kept in testa) e adotta il primo per cui esista un plan
   * applicabile e che non sia già servito da un'intention attiva.
   * Ritorna la nuova intention adottata, oppure null se non si è
   * adottato nulla (es. l'unico desire candidato è già attivo).
   */
  #adoptIfNeeded(kept) {
    if (!Array.isArray(kept) || kept.length === 0) return null;
    const activeIds = new Set(
      this.intentions.activeIntentions().map((i) => i.desireId),
    );
    for (const d of kept) {
      if (activeIds.has(d.id)) continue;
      const planDef = plan(this.beliefs, d, this.planLibrary);
      if (!planDef) continue;
      // Se stavamo in Idle, usciamo: Idle vale solo a stack vuoto.
      if (this.isIdle) {
        this.intentions.drop("superseded by real plan");
        this.intentions.compact();
        this.isIdle = false;
      }
      const reason = `top desire ${d.id} (u=${Number(d.utility ?? 0).toFixed(2)}) → plan ${planDef.id}`;
      return this.intentions.adopt({
        plan: planDef,
        desire: d,
        B: this.beliefs,
        actions: this.actions,
        reason,
      });
    }
    return null;
  }

  #adoptIdle(reason) {
    this.logger?.warn?.("adopting Idle intention", { tick: this.beliefs.tick, reason });
    this.intentions.adopt({
      plan: IDLE_PLAN,
      desire: IDLE_DESIRE,
      B: this.beliefs,
      actions: this.actions,
      reason,
    });
    this.isIdle = true;
  }

  /**
   * Dispatcha un descrittore d'azione al trasporto. Ritorna l'Intent
   * effettivamente inviato (o `null` se l'azione è no-op, o se non c'è
   * un `GameClient` collegato — utile nei test).
   */
  #dispatch(action) {
    const intent = this.actionToIntent(action);
    if (!intent) return null;
    if (!this.gameClient || typeof this.gameClient.sendIntent !== "function") {
      return intent;
    }
    try {
      this.gameClient.sendIntent(intent);
    } catch (err) {
      this.logger?.warn?.("sendIntent failed", {
        tick: this.beliefs.tick,
        err: err?.message ?? String(err),
      });
      return null;
    }
    return intent;
  }
}
