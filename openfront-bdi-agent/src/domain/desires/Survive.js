/**
 * Survive — desire "difensivo", sempre presente nella libreria.
 *
 * Nel BDI classico (Bratman 1987; Rao & Georgeff 1995, §2.2) i desire sono
 * gli stati del mondo che l'agente vorrebbe realizzare. `Survive`
 * rappresenta il desire più basilare: **non essere eliminato**. È il
 * cugino pratico dell'istinto di autoconservazione e ha la caratteristica
 * particolare di essere *quasi sempre* acceso a un'utilità molto bassa e
 * di "scattare" a 1.0 quando il contesto lo richiede — così il
 * `Deliberation.filter()` (Fase 5) può interromperlo sopra desire
 * espansivi se serve.
 *
 * Componenti dell'utilità (tutte già in [0,1]):
 *   - `maxThreat`     → massimo `threatLevel` calcolato su tutti i player vivi;
 *   - `incoming`      → segnalazione di attacchi in arrivo (proxy per
 *                       "truppe in calo rapido");
 *   - `underAttack`   → `isUnderAttack` della BeliefBase, segnale binario.
 *
 * La formula è una `weightedSum` con una soglia hard: appena `maxThreat
 * > 0.7` l'utilità viene forzata a 1.0, coerentemente con il brief
 * ("utility jumps to 1.0 if threatLevel > 0.7"). Il concetto di "troops
 * falling fast" è modellato indirettamente: senza uno storico delle
 * belief (BeliefBase è data-only per turn) usiamo `incomingAttacks` e
 * `isUnderAttack` come proxy osservabili dello stesso fenomeno.
 *
 * Riferimenti:
 *   - Bratman (1987), cap. 3 "Planning and the Rational Agent" — intention
 *     come filtro che protegge plan già deliberati (qui ↔ protezione della
 *     sopravvivenza).
 *   - Rao & Georgeff (1995), §2.2 "Desires".
 */

import { clamp, weightedSum } from "../../reasoning/Utility.js";
import { Weights } from "../../reasoning/weights.js";

/** Soglia hard sopra cui Survive diventa dominante (vedi brief).
 *  Letta da `Weights.survive.criticalThreat` per consentire tuning esterno
 *  senza modificare la logica del desire (Fase 8). */
const W = Weights.survive;

export const Survive = {
  id: "Survive",
  planTag: "survive",

  /**
   * Sempre applicabile purché l'agente sia vivo e abbia un'identità. Finché
   * `self.id` non è noto (pre-lobby) non ha senso ragionare sulla
   * sopravvivenza.
   */
  precondition: (B) => Boolean(B?.self?.id) && B.self.isAlive !== false,

  /**
   * L'agente ha "raggiunto" Survive quando è chiaramente fuori pericolo:
   * nessun attacco in arrivo, nessun vicino con threat > 0.3 e oltre 25
   * tile di territorio (buffer minimo). Non è mai un traguardo definitivo:
   * serve solo a far uscire temporaneamente il desire dalla coda quando il
   * mondo è tranquillo, evitando che sature il logger.
   */
  isAchieved: (B) => {
    if (!B?.self?.id) return false;
    if (B.derive("isUnderAttack")) return false;
    if ((B.self.territoryTiles ?? 0) < W.achievedMinTiles) return false;
    const maxThreat = maxLiveThreat(B);
    return maxThreat < W.achievedMaxThreat;
  },

  /**
   * Utilità nel range [0.05, 1]. Lo zero non è mai raggiunto di proposito:
   * `Survive` deve restare osservabile dal logger anche in tempi di pace.
   */
  utility: (B) => {
    if (!B?.self?.id) return 0;
    const maxThreat = maxLiveThreat(B);
    if (maxThreat >= W.criticalThreat) return 1;

    const incoming = Array.isArray(B.self.incomingAttacks)
      ? Math.min(1, B.self.incomingAttacks.length / W.incomingDivisor)
      : 0;
    const underAttack = B.derive("isUnderAttack") ? 1 : 0;

    const u = weightedSum([
      { value: maxThreat, weight: W.components.maxThreat },
      { value: incoming, weight: W.components.incoming },
      { value: underAttack, weight: W.components.underAttack },
    ]);

    // Floor di W.floor: il desire resta osservabile anche "a riposo".
    return clamp(Math.max(u, W.floor), 0, 1);
  },
};

/** Massimo `threatLevel` fra i giocatori vivi diversi da noi. */
function maxLiveThreat(B) {
  let best = 0;
  for (const p of B.players.values()) {
    if (!p || p.id === B.self.id) continue;
    if (p.isAlive === false) continue;
    const t = B.derive("threatLevel", p.id);
    if (t > best) best = t;
  }
  return best;
}
