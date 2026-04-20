/**
 * actions — strato di azioni primitive del dominio OpenFront.
 *
 * Un'azione primitiva è il livello più basso dell'"intention execution"
 * descritto da Wooldridge (2009, cap. 4.6): l'unità atomica che l'agente
 * produce in un singolo tick del ciclo BDI. Ogni funzione qui restituisce
 * un **descrittore** serializzabile — non esegue I/O. Sarà l'`Agent` (Fase
 * 6) a tradurre i descrittori in `Intent` del protocollo WebSocket
 * (cfr. `PROTOCOL.md`, Fase 1).
 *
 * Principio di design (coerente col brief §5):
 *   - La logica di dominio di OpenFront (nomi degli Intent, schema del
 *     payload WS) non deve filtrare in `src/bdi/`. Qui raccogliamo le
 *     azioni come *vocabolario comune* fra i plan AgentSpeak-like e
 *     l'Agent, isolando il mapping verso il trasporto in un solo punto.
 *   - Tutte le funzioni sono pure: un plan body (generator) può essere
 *     testato senza il `GameClient` vero, passandogli un mock di
 *     `actions` che produca gli stessi descrittori.
 *   - `wait` è l'azione "no-op": l'agente resta silente per quel turno.
 *     Utile nei loop di attesa risorse/truppe dei plan (Rao 1996 §3,
 *     "context-sensitive plan bodies").
 *
 * Riferimenti:
 *   - Rao (1996), §3 "AgentSpeak(L)" — il body di un plan è una sequenza
 *     di azioni primitive e sub-goal.
 *   - Wooldridge (2009), cap. 4.6 — "action execution" nel ciclo BDI.
 */

/**
 * @typedef {Object} ActionDescriptor
 * @property {string} type   — identificativo del tipo d'azione (es. "attack").
 *                             L'Agent userà questa stringa per il dispatch.
 */

export const actions = {
  /** No-op: il plan salta questo tick senza emettere Intent. */
  wait: () => ({ type: "wait" }),

  /**
   * Focus dell'attenzione su un tile bersaglio. In OpenFront non esiste
   * un `FocusIntent` diretto ma serve a tener traccia, nel log BDI,
   * dell'obiettivo che il plan sta perseguendo. Il mapping concreto è
   * demandato all'Agent.
   * @param {number} tile
   */
  focus: (tile) => ({ type: "focus", tile }),

  /**
   * Attacco di terra: invia `troops` unità dal fronte verso `targetTile`.
   * @param {number} targetTile
   * @param {number} troops
   */
  attack: (targetTile, troops) => ({ type: "attack", targetTile, troops }),

  /** Costruisce una città sul tile indicato. */
  buildCity: (tile) => ({ type: "buildCity", tile }),

  /** Costruisce un porto su un tile costiero. */
  buildPort: (tile) => ({ type: "buildPort", tile }),

  /** Costruisce un missile silo. */
  buildSilo: (tile) => ({ type: "buildSilo", tile }),

  /** Costruisce una batteria SAM anti-missile. */
  buildSam: (tile) => ({ type: "buildSam", tile }),

  /**
   * Lancia un missile (AtomBomb, HydrogenBomb, MIRV…) su un tile.
   * @param {number} targetTile
   * @param {string} [kind]
   */
  launchMissile: (targetTile, kind = "AtomBomb") => ({
    type: "launchMissile",
    targetTile,
    kind,
  }),

  /** Propone un'alleanza a `playerId`. */
  proposeAlliance: (playerId) => ({ type: "proposeAlliance", playerId }),

  /** Rompe un'alleanza esistente con `playerId`. Trigger reputazione. */
  breakAlliance: (playerId) => ({ type: "breakAlliance", playerId }),

  /**
   * Dichiara embargo commerciale verso `playerId`. Azione "soft" senza
   * costo reputazionale, utile da modellare fra desire diplomatici.
   */
  embargo: (playerId) => ({ type: "embargo", playerId }),
};
