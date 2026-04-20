/**
 * weights.js — costanti di tuning per le funzioni di utilità dei desire.
 *
 * Il brief Fase 8 chiede esplicitamente che il tuning dell'agente avvenga
 * **modificando un solo file**, senza toccare la logica dei desire. Questo
 * modulo è quel file: raccoglie tutte le costanti che, in pratica, regolano
 * "quanto" un desire pesa rispetto agli altri (pesi della `weightedSum`,
 * soglie di attivazione, parametri delle sigmoide, costi stimati).
 *
 * Linee guida operative per chi tara l'agente (vedi anche `README.md`):
 *   - **Modificare i valori, non la struttura**. Aggiungere chiavi nuove
 *     significa aggiornare anche il desire che le consuma — non è più solo
 *     tuning, è cambio di logica.
 *   - **Mantenere `[0, 1]` per i pesi delle componenti**. Il `weightedSum`
 *     normalizza ma valori molto sbilanciati (es. 99 vs 1) producono
 *     comportamenti binari poco interpretabili.
 *   - **Mantenere costi stimati ordinati**: NukeThreat > BuildNavy > BuildEconomy.
 *     Invertirli rende inattivi i desire più "grandi" anche quando hanno
 *     senso (e fa partire il nucleare per pochi spiccioli).
 *
 * Nota didattica: questa esternalizzazione è coerente con la separazione
 * "policy vs mechanism" classica delle architetture deliberative
 * (Wooldridge 2009 §4.6.4): il *mechanism* (come si combinano i segnali)
 * vive nei desire; la *policy* (quanto pesano) vive qui.
 *
 * Riferimenti:
 *   - Wooldridge (2009), §4.6.4 "Hybrid agents".
 *   - Bratman (1987), cap. 3 — la stabilità delle preferenze come
 *     pre-condizione di razionalità pratica.
 */

/**
 * Tuning di tutti i desire ground (e di Eliminate(targetId)).
 * Object.freeze impedisce mutazioni accidentali in test e a runtime: per
 * esperimenti A/B usare `withWeights(overrides)` invece di mutare in place.
 */
export const Weights = Object.freeze({
  /**
   * Survive — desire difensivo (sempre presente, scatta a 1.0 sopra
   * `criticalThreat`). I pesi `components` si combinano via weightedSum.
   */
  survive: Object.freeze({
    criticalThreat: 0.7,                                  // soglia hard "→ 1.0"
    floor: 0.05,                                          // utility minima visibile
    incomingDivisor: 3,                                   // normalizzazione incomingAttacks → [0,1]
    achievedMaxThreat: 0.3,                               // `isAchieved` se sotto questa minaccia
    achievedMinTiles: 25,                                 // …e con almeno questi tile
    components: Object.freeze({
      maxThreat: 0.5,
      incoming: 0.3,
      underAttack: 0.2,
    }),
  }),

  /**
   * Expand — desire offensivo. `availabilityCap` normalizza i tile attaccabili
   * a 1.0; `weakNeighborRatio` definisce quando un vicino è "abbastanza
   * debole" da contare come attaccabile.
   */
  expand: Object.freeze({
    availabilityCap: 30,
    weakNeighborRatio: 0.5,
  }),

  /**
   * BuildEconomy — investimento. `matureCities` chiude `isAchieved`;
   * `goldReadyK` controlla la pendenza della sigmoide sull'oro.
   */
  buildEconomy: Object.freeze({
    matureCities: 6,
    cityCostEstimate: 125,
    goldReadyK: 0.02,
  }),

  /**
   * BuildNavy — proiezione marittima. `components` pondera valore strategico
   * (overseas), bisogno residuo (needPort) e prontezza economica (goldReady).
   */
  buildNavy: Object.freeze({
    maturePorts: 3,
    portCostEstimate: 250,
    goldReadyK: 0.01,
    components: Object.freeze({
      overseas: 0.5,
      needPort: 0.3,
      goldReady: 0.2,
    }),
  }),

  /**
   * BetrayAlliance — la `reputationPenalty` è il deterrente etico:
   * abbassarla rende l'agente più traditore, alzarla lo rende leale a
   * costo di perdere territorio. `appetiteCap` normalizza i tile condivisi
   * con l'ex-alleato.
   */
  betrayAlliance: Object.freeze({
    reputationPenalty: 0.3,
    appetiteCap: 12,
  }),

  /**
   * NukeThreat — escalation strategica. `minTargetThreat` è la soglia di
   * "ragionevolezza": sotto questa nessun bersaglio merita un missile.
   */
  nukeThreat: Object.freeze({
    nukeCostEstimate: 750,
    minTargetThreat: 0.5,
    goldReadyK: 0.005,
  }),

  /**
   * Eliminate(targetId) — desire parametrico. La superiorità di truppe pesa
   * di più perché è la condizione *operativa*; gli altri segnali modulano
   * la desiderabilità strategica.
   */
  eliminate: Object.freeze({
    components: Object.freeze({
      troopSuperiority: 0.5,
      politicalShift: 0.35,
      isolation: 0.15,
    }),
  }),
});

/**
 * Crea un nuovo bundle di pesi a partire da `Weights` applicando override
 * *solo* alle chiavi indicate. Non muta `Weights`: il bundle restituito è
 * frozen e indipendente. Pensato per esperimenti di tuning automatici e
 * per i benchmark A/B in `scripts/bench.js`.
 *
 * Esempio:
 * ```js
 * const aggressive = withWeights({
 *   betrayAlliance: { reputationPenalty: 0.1 },
 *   expand: { availabilityCap: 15 },
 * });
 * ```
 *
 * @param {Partial<typeof Weights>} overrides
 * @returns {typeof Weights}
 */
export function withWeights(overrides = {}) {
  /** @type {any} */
  const out = {};
  for (const [groupKey, group] of Object.entries(Weights)) {
    const ovGroup = overrides?.[groupKey] ?? {};
    if (typeof ovGroup !== "object" || ovGroup === null) {
      out[groupKey] = group;
      continue;
    }
    const merged = { ...group };
    for (const [k, v] of Object.entries(ovGroup)) {
      // Merge "shallow-2": permette di sovrascrivere `components.maxThreat`
      // senza ridichiarare l'intero blocco `components`.
      if (
        v &&
        typeof v === "object" &&
        !Array.isArray(v) &&
        merged[k] &&
        typeof merged[k] === "object"
      ) {
        merged[k] = Object.freeze({ ...merged[k], ...v });
      } else {
        merged[k] = v;
      }
    }
    out[groupKey] = Object.freeze(merged);
  }
  return Object.freeze(out);
}
