/**
 * Deliberation — funzioni del ciclo pratico di Rao & Georgeff (1995, fig. 1).
 *
 * L'interprete astratto di riferimento è:
 *
 *   B := B0; I := I0
 *   while alive:
 *     p   := get_next_percept()
 *     B   := brf(B, p)
 *     if reconsider(B, I):
 *       D := options(B, I)
 *       I := filter(B, D, I)
 *     π   := plan(B, I)
 *     execute(π)
 *     drop_successful_or_impossible(I)
 *
 * Questo modulo implementa — come *funzioni pure* — le primitive:
 *   - `options(B, I, desireLibrary)`  → desire applicabili (delegato).
 *   - `filter(B, D, I)`               → sottoinsieme dei desire da perseguire.
 *   - `plan(B, goal, planLibrary)`    → plan applicabile con priorità massima.
 *   - `createReconsider(opts)`        → fabbrica di un heuristico rideliberante
 *                                       stateful (memorizza il tick e lo stato
 *                                       precedente di `isUnderAttack`).
 *
 * Perché funzioni e non metodi: `Deliberation` è il *collante* fra
 * BeliefBase, DesireLibrary, PlanLibrary e IntentionStack; nessuno di
 * questi quattro deve conoscere gli altri per fare il proprio lavoro.
 * Mantenere i primitivi del ciclo come funzioni pure rende la cosa
 * ovvia dal codice e facilita il test unitario.
 *
 * Nota su `reconsider`: il brief lo vuole booleano, ma è intrinsecamente
 * *stateful* (va ricordato il valore precedente di `isUnderAttack` per
 * rilevare gli "spike"). Per questo esponiamo una fabbrica
 * `createReconsider()` che chiude lo stato in un closure, invece di
 * installarlo globalmente nel modulo — più facile da resettare nei test
 * e più coerente con l'idea di "un agente, un ciclo".
 *
 * Riferimenti:
 *   - Rao & Georgeff (1995), §3 "The Abstract Interpreter", fig. 1.
 *   - Bratman (1987), cap. 5 — "when to reconsider".
 *   - Wooldridge (2009), cap. 4.6 — deliberation cycle.
 */

/**
 * @typedef {Object} ActiveDesire
 * @property {string} id
 * @property {string} planTag
 * @property {number} utility
 */

/**
 * Primitiva `options()`: desire candidati data la belief. Delega alla
 * `DesireLibrary` che implementa precondizioni, isAchieved e ordinamento.
 *
 * @param {import("./BeliefBase.js").BeliefBase} B
 * @param {import("./IntentionStack.js").IntentionStack} _I — intentions correnti (inutilizzate qui ma parte della firma del ciclo canonico).
 * @param {import("./DesireLibrary.js").DesireLibrary} desireLibrary
 * @returns {ActiveDesire[]}
 */
export function options(B, _I, desireLibrary) {
  if (!desireLibrary || typeof desireLibrary.generateDesires !== "function") {
    throw new TypeError("options: desireLibrary.generateDesires richiesto");
  }
  return desireLibrary.generateDesires(B);
}

/**
 * Primitiva `filter()`: dato l'insieme `desires` ordinato per utilità e la
 * pila di intention `I`, seleziona i desire che l'agente vuole perseguire
 * adesso. Strategia (brief Fase 5c):
 *   - mantieni i desire che stanno già animando intention attive (se
 *     sono ancora presenti fra i desire generati — altrimenti sono
 *     diventati "impossibili" e verranno droppati dalla commitment
 *     strategy in `IntentionStack.reviseCommitment`);
 *   - aggiungi il desire con utility massima se non è già in lavorazione
 *     e non è lo stesso ID di uno già mantenuto.
 *
 * Ritorna una lista di `ActiveDesire`, nell'ordine di priorità
 * operativa (mantenuti in testa, nuovo in coda). L'Agent (Fase 6)
 * deciderà quale di questi aprire come intention attiva "top".
 *
 * @param {import("./BeliefBase.js").BeliefBase} _B
 * @param {ActiveDesire[]} desires
 * @param {import("./IntentionStack.js").IntentionStack} I
 * @returns {ActiveDesire[]}
 */
export function filter(_B, desires, I) {
  if (!Array.isArray(desires)) return [];

  const activeDesireIds = new Set(
    (I?.activeIntentions?.() ?? []).map((i) => i.desireId),
  );

  /** @type {ActiveDesire[]} */
  const kept = [];
  const keptIds = new Set();
  for (const d of desires) {
    if (activeDesireIds.has(d.id)) {
      kept.push(d);
      keptIds.add(d.id);
    }
  }

  const top = desires[0];
  if (top && !keptIds.has(top.id)) {
    kept.push(top);
  }

  return kept;
}

/**
 * Primitiva `plan()`: dato un `goal` (un desire o il suo `planTag`) e la
 * belief `B`, ritorna il plan applicabile con priorità massima dalla
 * `PlanLibrary`. Null se nessun plan è applicabile — il chiamante deve
 * predisporre una fallback Idle (cfr. "stall protection", Fase 6).
 *
 * @param {import("./BeliefBase.js").BeliefBase} B
 * @param {string|{planTag?:string, trigger?:string}} goal
 * @param {import("./PlanLibrary.js").PlanLibrary} planLibrary
 * @returns {import("./PlanLibrary.js").Plan|null}
 */
export function plan(B, goal, planLibrary) {
  if (!planLibrary || typeof planLibrary.select !== "function") {
    throw new TypeError("plan: planLibrary.select richiesto");
  }
  const trigger =
    typeof goal === "string" ? goal : goal?.planTag ?? goal?.trigger ?? null;
  if (!trigger) return null;
  return planLibrary.select(trigger, B);
}

/**
 * Tipi di evento "importanti" di default che forzano una rideliberazione.
 * L'elenco può essere sovrascritto passando `importantEventTypes` alla
 * fabbrica — utile per i test o per tuning futuro.
 */
const DEFAULT_IMPORTANT_EVENTS = new Set([
  "war_declared",
  "alliance_broken",
  "alliance_formed",
  "player_eliminated",
  "nuke_launched",
  "betrayed",
]);

/**
 * Fabbrica del predicato `reconsider(B, I)`. Il predicato è stateful:
 * ricorda tra un turno e l'altro lo stato precedente di `isUnderAttack`
 * per rilevare il fronte d'onda (transizione false→true).
 *
 * Euristica (brief §5c):
 *   1. periodico: `tick % period === 0` — vogliamo comunque un check
 *      ogni `period` turni per non cristallizzarci in intention obsolete;
 *   2. spike difensivo: `isUnderAttack` appena diventato true;
 *   3. evento importante nel percepire del turno corrente
 *      (vedi `DEFAULT_IMPORTANT_EVENTS`);
 *   4. nessuna intention attiva: bisogna decidere *qualcosa*.
 *
 * @param {{period?:number, importantEventTypes?:string[]}} [opts]
 * @returns {(B:import("./BeliefBase.js").BeliefBase, I:import("./IntentionStack.js").IntentionStack)=>boolean}
 */
export function createReconsider({ period = 5, importantEventTypes } = {}) {
  if (!Number.isInteger(period) || period <= 0) {
    throw new RangeError("createReconsider: period deve essere intero > 0");
  }
  const importantTypes = new Set(importantEventTypes ?? DEFAULT_IMPORTANT_EVENTS);

  let prevUnderAttack = false;
  let prevTick = -1;

  return function reconsider(B, I) {
    if (!B) return false;
    const tick = Number.isFinite(B.tick) ? B.tick : 0;

    // Condizione 1: check periodico. `tick % period === 0` anche a 0:
    // il primo tick vero "fa riflettere", utile per avviare il ciclo.
    const periodic = tick !== prevTick && tick % period === 0;

    // Condizione 2: spike di "underAttack". Richiede una derivata in
    // BeliefBase; se non ancora registrata consideriamo "no spike".
    let underAttack = false;
    try {
      underAttack = Boolean(B.derive?.("isUnderAttack"));
    } catch {
      underAttack = false;
    }
    const attackSpike = underAttack && !prevUnderAttack;

    // Condizione 3: evento importante fra i percetti dell'ultimo update.
    const events = Array.isArray(B.lastEvents) ? B.lastEvents : [];
    const importantEvent = events.some((e) => e && importantTypes.has(e.type));

    // Condizione 4: pila di intention vuota.
    const noIntentions =
      I && typeof I.isEmpty === "function" ? I.isEmpty() : false;

    prevUnderAttack = underAttack;
    prevTick = tick;

    return periodic || attackSpike || importantEvent || noIntentions;
  };
}
