/**
 * FormAlliance — desire diplomatico: proporre un'alleanza al vicino più
 * forte quando siamo in posizione di svantaggio.
 *
 * Intuizione (brief Fase 4): l'alleanza è un meccanismo di **trasferimento
 * del rischio**. Se siamo strutturalmente più deboli del nostro vicino
 * più forte, un'alleanza ci compra tempo (embargo reciproco, niente
 * attacchi) in cambio di un impegno di non aggressione. L'utilità è
 * `threatLevel(neighbor) * (1 − our_power)` come indicato esplicitamente
 * dal brief: più siamo deboli *e* più è minaccioso, più l'alleanza
 * diventa desiderabile.
 *
 * Semantica di `our_power`:
 *   - approssimato come `truppe nostre / (truppe nostre + truppe dello
 *     strongestNeighbor)`. 0.5 = parità → non abbiamo bisogno
 *     dell'alleanza; → 0 quando siamo schiacciati → alleanza
 *     massimamente desiderabile.
 *
 * Riferimenti:
 *   - Rao & Georgeff (1995), §2.2 — desire come preferenze razionali.
 *   - Wooldridge (2009), cap. 4.6 — "rational action under uncertainty".
 */

import { clamp, ratio } from "../../reasoning/Utility.js";

export const FormAlliance = {
  id: "FormAlliance",
  planTag: "formAlliance",

  /**
   * Applicabile se abbiamo un vicino, non siamo già alleati con lui, e il
   * gioco ammette alleanze (pre-flag lasciato al domain layer, qui lo
   * trattiamo come sempre on: un caveat sul toggle sta in README.md).
   */
  precondition: (B) => {
    if (!B?.self?.id || B.self.isAlive === false) return false;
    const strongest = B.derive("strongestNeighbor");
    if (!strongest) return false;
    const allies = Array.isArray(B.self.alliances) ? B.self.alliances : [];
    return !allies.includes(strongest);
  },

  /** Raggiunto appena l'alleanza è formalizzata: lo `self.alliances`
   * include il vicino più forte. */
  isAchieved: (B) => {
    const strongest = B.derive("strongestNeighbor");
    if (!strongest) return false;
    const allies = Array.isArray(B.self.alliances) ? B.self.alliances : [];
    return allies.includes(strongest);
  },

  utility: (B) => {
    const strongest = B.derive("strongestNeighbor");
    if (!strongest) return 0;

    const threat = B.derive("threatLevel", strongest);

    // `our_power` nel senso del brief: quota di truppe a nostro favore
    // contro il vicino più forte. 1 - our_power = quanto siamo deboli.
    const myTroops = B.self.troops ?? 0;
    const theirTroops = B.players.get(strongest)?.troops ?? 0;
    const ourPower = ratio(myTroops, theirTroops);

    return clamp(threat * (1 - ourPower), 0, 1);
  },
};
