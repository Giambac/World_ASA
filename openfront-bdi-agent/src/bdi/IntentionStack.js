/**
 * IntentionStack — pila delle intention dell'agente con commitment strategy.
 *
 * Nel modello BDI (Bratman 1987; Rao & Georgeff 1995, §2.3) una **intention**
 * non è un semplice desiderio: è un *impegno pratico* dell'agente verso un
 * piano di azione specifico. La stabilità delle intention — quanto a lungo
 * l'agente vi resta fedele prima di rideliberare — è governata da una
 * *commitment strategy* (Rao & Georgeff 1995, §3):
 *
 *   - **blind commitment**: l'agente mantiene l'intention finché non ritiene
 *     di averla raggiunta (isAchieved) o il plan termina naturalmente;
 *   - **single-minded commitment**: anche se crede che il plan non sia più
 *     applicabile (context diventa falso);
 *   - **open-minded commitment**: anche se un'altra opzione è diventata
 *     sensibilmente migliore (utility superiore sopra una soglia).
 *
 * Le tre strategie rappresentano un trade-off:
 *   - troppo "blind" → rigidità, si persevera in piani obsoleti;
 *   - troppo "open" → instabilità, si cambia idea ogni tick (Bratman lo
 *     chiama "practical irrationality"): perdita di coerenza.
 *
 * La scelta raccomandata dal brief e di default qui è **single-minded**:
 * la più studiata in letteratura e bilanciata per agenti in ambienti
 * semi-dinamici come OpenFront.
 *
 * Responsabilità del modulo:
 *   - Adozione di una nuova intention: instanzia il generator del plan e
 *     lo impila con metadati (plan, desire, startedAt, status).
 *   - Esecuzione step-by-step: `advance()` è l'equivalente di
 *     `execute(π)` nel pseudocodice Rao&Georgeff — un yield del generator
 *     per tick.
 *   - Revisione per commitment: `reviseCommitment(B, desires)` valuta
 *     ogni intention attiva contro la strategia e la droppa se il
 *     criterio è soddisfatto. Le intention droppate vengono rimosse in
 *     fase di `compact()`.
 *
 * Riferimenti:
 *   - Bratman (1987), cap. 5 "Reconsideration of Intentions".
 *   - Rao & Georgeff (1995), §3 "Commitment Strategies".
 *   - Wooldridge (2009), cap. 4.6 "Committed Reasoners".
 */

/**
 * @typedef {"blind"|"single-minded"|"open-minded"} CommitmentStrategy
 *
 * @typedef {"active"|"suspended"|"done"|"dropped"} IntentionStatus
 *
 * @typedef {Object} Intention
 * @property {string} planId
 * @property {string} desireId
 * @property {import("./PlanLibrary.js").Plan} plan
 * @property {object} desire                        — riferimento pieno al desire, ci serve isAchieved.
 * @property {Generator<any,any,any>} generator
 * @property {IntentionStatus} status
 * @property {number} startedAt                     — tick di adozione.
 * @property {string|null} reason                   — ragione di drop/done/adozione.
 * @property {any} lastAction                       — ultimo descrittore yielded dal generator.
 */

const VALID_STRATEGIES = new Set(["blind", "single-minded", "open-minded"]);

/** Soglia di default della strategia open-minded (brief §5b: "+0.2"). */
const DEFAULT_OPEN_THRESHOLD = 0.2;

export class IntentionStack {
  /**
   * @param {{strategy?:CommitmentStrategy, utilityThreshold?:number}} [opts]
   */
  constructor({ strategy = "single-minded", utilityThreshold = DEFAULT_OPEN_THRESHOLD } = {}) {
    if (!VALID_STRATEGIES.has(strategy)) {
      throw new RangeError(
        `commitment strategy sconosciuta: ${strategy} (attese: blind|single-minded|open-minded)`,
      );
    }
    if (!Number.isFinite(utilityThreshold) || utilityThreshold < 0) {
      throw new RangeError("utilityThreshold deve essere un numero ≥ 0");
    }
    this.strategy = strategy;
    this.utilityThreshold = utilityThreshold;

    /**
     * Pila LIFO: `stack[stack.length-1]` è il *top*, cioè l'intention
     * attualmente in esecuzione. Gli elementi con status `done`/`dropped`
     * vengono rimossi da `compact()` al termine di ogni step.
     * @type {Intention[]}
     */
    this.stack = [];
  }

  isEmpty() {
    return this.activeIntentions().length === 0;
  }

  size() {
    return this.stack.length;
  }

  /** @returns {Intention|null} il top della pila, null se vuota. */
  top() {
    return this.stack.length === 0 ? null : this.stack[this.stack.length - 1];
  }

  /**
   * Ritorna tutte le intention che non sono né done né dropped.
   * Utile per logging e per il filter() di Deliberation.
   */
  activeIntentions() {
    return this.stack.filter(
      (i) => i.status === "active" || i.status === "suspended",
    );
  }

  /**
   * Adotta una nuova intention a partire da `plan` e `desire`. Istanzia
   * il generator del plan passando la belief e le azioni primitive, e la
   * impila come top.
   *
   * @param {{plan:import("./PlanLibrary.js").Plan, desire:object, B:import("./BeliefBase.js").BeliefBase, actions:object, reason?:string, tick?:number}} params
   * @returns {Intention}
   */
  adopt({ plan, desire, B, actions, reason = null, tick = null }) {
    if (!plan || typeof plan.body !== "function") {
      throw new TypeError("adopt: plan.body richiesta (generator function)");
    }
    if (!desire || typeof desire.id !== "string") {
      throw new TypeError("adopt: desire con id richiesto");
    }
    const generator = plan.body(B, actions);
    /** @type {Intention} */
    const intention = {
      planId: plan.id,
      desireId: desire.id,
      plan,
      desire,
      generator,
      status: "active",
      startedAt: tick ?? B?.tick ?? 0,
      reason,
      lastAction: null,
    };
    this.stack.push(intention);
    return intention;
  }

  /**
   * Esegue un singolo step del generator sulla intention in cima.
   * Restituisce `null` se la pila è vuota o il top non è attivo.
   * Altrimenti `{ intention, action, done }`.
   *
   * Contratti:
   *   - se il generator termina (`done=true` dal next()) lo status passa
   *     a "done"; verrà rimosso al prossimo `compact()`;
   *   - se il generator lancia, lo status passa a "dropped" con ragione
   *     `generator error`: niente bolla di eccezione nel loop BDI.
   *
   * @param {import("./BeliefBase.js").BeliefBase} B
   */
  advance(B) {
    const top = this.top();
    if (!top || top.status !== "active") return null;

    let step;
    try {
      step = top.generator.next();
    } catch (err) {
      top.status = "dropped";
      top.reason = `generator error: ${err?.message ?? err}`;
      return { intention: top, action: null, done: true, error: err };
    }

    const action = step.value ?? null;
    top.lastAction = action;

    if (step.done) {
      top.status = "done";
      if (!top.reason) top.reason = "plan completed";
      return { intention: top, action, done: true };
    }
    return { intention: top, action, done: false };
  }

  /**
   * Droppa la intention in cima, se esiste, con una ragione esplicita.
   * Marca status = "dropped" e rilascia il generator via `.return()`
   * (che fa funzionare le clausole `finally` dentro il body).
   *
   * @param {string} reason
   * @returns {Intention|null} la intention droppata (ancora nello stack)
   *                           oppure null.
   */
  drop(reason) {
    const top = this.top();
    if (!top) return null;
    this.#markDropped(top, reason);
    return top;
  }

  /**
   * Rimuove dalla cima tutte le intention "terminate" (done/dropped).
   * Chiamato automaticamente dopo `reviseCommitment()`.
   */
  compact() {
    while (this.stack.length > 0) {
      const top = this.stack[this.stack.length - 1];
      if (top.status === "done" || top.status === "dropped") {
        try {
          top.generator.return?.();
        } catch {
          // ignoriamo errori di chiusura del generator
        }
        this.stack.pop();
      } else {
        break;
      }
    }
  }

  /**
   * Rivede la stabilità delle intention secondo la commitment strategy.
   * Per ciascuna intention *attiva* valuta i criteri di drop — in ordine:
   *   1. desire.isAchieved(B)                   → drop (tutte le strategie)
   *   2. plan.context(B) === false              → drop (single-minded, open-minded)
   *   3. top desire utility > current + soglia  → drop (open-minded)
   *
   * Se il criterio è verificato per una intention, questa è marcata
   * dropped con la ragione corrispondente e verrà rimossa da `compact()`.
   *
   * Il metodo **non** adotta nuove intention: quella decisione spetta a
   * `Deliberation.filter()` + `Agent.onTurn()` per mantenere la
   * separazione di responsabilità.
   *
   * @param {import("./BeliefBase.js").BeliefBase} B
   * @param {Array<{id:string, utility:number}>} desires — sorted desc by utility.
   */
  reviseCommitment(B, desires = []) {
    if (!Array.isArray(desires)) desires = [];

    for (const intention of this.stack) {
      if (intention.status !== "active") continue;
      const reason = this.#shouldDrop(intention, B, desires);
      if (reason) this.#markDropped(intention, reason);
    }
    this.compact();
  }

  /**
   * Snapshot serializzabile (per ExplainLogger di Fase 7).
   * @returns {Array<{planId:string, desireId:string, status:IntentionStatus, startedAt:number, reason:string|null}>}
   */
  snapshot() {
    return this.stack.map((i) => ({
      planId: i.planId,
      desireId: i.desireId,
      status: i.status,
      startedAt: i.startedAt,
      reason: i.reason,
    }));
  }

  // ------------------------------------------------------------------
  // Dettagli implementativi
  // ------------------------------------------------------------------

  /**
   * Valuta tutti i criteri di drop previsti dalla strategia corrente.
   * Ritorna la ragione della rottura (stringa leggibile) o `null` se
   * l'intention va mantenuta.
   */
  #shouldDrop(intention, B, desires) {
    // 1. Goal achieved? Vale per tutte le strategie, anche blind.
    try {
      if (intention.desire?.isAchieved?.(B)) return "goal achieved";
    } catch {
      /* isAchieved rotto: ignoriamo e proseguiamo */
    }

    if (this.strategy === "blind") return null;

    // 2. Plan context ancora valido? Single-minded + open-minded.
    try {
      if (intention.plan?.context?.(B) === false) return "plan context invalid";
    } catch {
      return "plan context threw";
    }

    if (this.strategy === "single-minded") return null;

    // 3. Soglia open-minded: un desire diverso col utility > current + ε?
    const current = desires.find((d) => d.id === intention.desireId);
    const currentUtil = Number.isFinite(current?.utility) ? current.utility : 0;
    const top = desires[0];
    if (top && top.id !== intention.desireId) {
      if (top.utility > currentUtil + this.utilityThreshold) {
        return `dominated by ${top.id} (${top.utility.toFixed(
          2,
        )} > ${currentUtil.toFixed(2)} + ${this.utilityThreshold})`;
      }
    }
    return null;
  }

  #markDropped(intention, reason) {
    intention.status = "dropped";
    intention.reason = reason;
    try {
      intention.generator.return?.();
    } catch {
      /* ignoriamo */
    }
  }
}
