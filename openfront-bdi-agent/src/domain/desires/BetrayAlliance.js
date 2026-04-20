/**
 * BetrayAlliance — desire opportunistico: rompere un'alleanza per
 * inglobare il territorio di un ex-alleato indebolito.
 *
 * Caveat etico (brief Fase 4, §6): OpenFront applica una penalità
 * reputazionale ai "traitor" (`isTraitor=true` in `PlayerUpdate`; vedi
 * `src/core/execution/alliance/BreakAllianceExecution.ts` del progetto
 * reference). Anche il nostro agente deve **modellare esplicitamente**
 * questo costo, altrimenti diventa un calcolo "freddo" che i professori
 * bollerebbero giustamente come non razionale. Abbiamo due leve:
 *   - Una `precondition` stringente: si considera solo quando l'alleato è
 *     davvero debole (troppo debole da difendersi) e possiede territori
 *     appetibili confinanti con noi.
 *   - Una penalità di utilità costante (`REPUTATION_PENALTY`) sottratta al
 *     guadagno potenziale: rende il desire conveniente soltanto quando il
 *     dividendo territoriale supera sensibilmente la perdita reputazionale.
 *
 * Il comportamento può essere completamente disabilitato via configurazione
 * in `run.js` (Fase 8). Qui implementiamo la logica ma la rendiamo
 * conservativa per default.
 *
 * Componenti:
 *   - `weaknessGap` — quanto più deboli sono di noi, in scala [0,1];
 *   - `tileAppetite` — quanti dei loro tile confinano con noi, normalizzato;
 *   - penalità reputazionale costante applicata in uscita.
 *
 * Riferimenti:
 *   - Bratman (1987), cap. 3 — la stabilità delle intenzioni e il costo di
 *     violare una promessa precedentemente formulata.
 *   - Wooldridge (2009), cap. 4.6 — "utility trade-offs".
 */

import { clamp } from "../../reasoning/Utility.js";
import { Weights } from "../../reasoning/weights.js";

/** Costanti di tuning lette da `Weights.betrayAlliance` (Fase 8). */
const W = Weights.betrayAlliance;

export const BetrayAlliance = {
  id: "BetrayAlliance",
  planTag: "betrayAlliance",

  /**
   * Applicabile se:
   *  - abbiamo almeno un'alleanza attiva;
   *  - almeno un alleato è più debole di noi (altrimenti è suicida);
   *  - confiniamo con lui (altrimenti la rottura non porta territorio).
   */
  precondition: (B) => {
    if (!B?.self?.id || B.self.isAlive === false) return false;
    const allies = Array.isArray(B.self.alliances) ? B.self.alliances : [];
    if (allies.length === 0) return false;
    return pickBestTarget(B) !== null;
  },

  /** Non ha un traguardo permanente: una volta tradito e conquistato il
   * desire semplicemente non è più applicabile (alleanza non esiste più). */
  isAchieved: () => false,

  utility: (B) => {
    const target = pickBestTarget(B);
    if (!target) return 0;

    const { allyId, sharedFrontier } = target;
    const ally = B.players.get(allyId);
    if (!ally) return 0;

    const myTroops = Math.max(1, B.self.troops ?? 1);
    const theirTroops = Math.max(0, ally.troops ?? 0);
    // gap in [0,1]: 0 = parità, 1 = sono quasi inermi.
    const weaknessGap = clamp(1 - theirTroops / (theirTroops + myTroops) - 0.5, 0, 1) * 2;
    const tileAppetite = clamp(sharedFrontier / W.appetiteCap, 0, 1);

    // Guadagno "grezzo": media geometrica fra quanto sono deboli e quanto
    // territorio otterremmo. Usare la radice evita che un solo fattore
    // alto basti a giustificare il tradimento.
    const rawGain = Math.sqrt(weaknessGap * tileAppetite);
    return clamp(rawGain - W.reputationPenalty, 0, 1);
  },
};

/**
 * Sceglie l'alleato più vantaggioso da tradire, oppure `null` se nessuno
 * è un bersaglio ragionevole. Criteri: alleato vivo, più debole di noi,
 * e con tile confinanti col nostro territorio.
 *
 * @returns {{allyId:string, sharedFrontier:number}|null}
 */
function pickBestTarget(B) {
  const allies = Array.isArray(B.self.alliances) ? B.self.alliances : [];
  if (allies.length === 0) return null;
  const myTroops = Math.max(1, B.self.troops ?? 1);
  const frontline = B.derive("frontlineTiles");

  /** @type {Map<string, number>} tile di frontiera per ciascun alleato. */
  const sharedBy = new Map();
  for (const tile of frontline) {
    for (const n of B.neighborsOf(tile)) {
      const owner = B.ownerOf(n);
      if (owner && allies.includes(owner)) {
        sharedBy.set(owner, (sharedBy.get(owner) ?? 0) + 1);
      }
    }
  }

  let best = null;
  let bestScore = 0;
  for (const allyId of allies) {
    const ally = B.players.get(allyId);
    if (!ally || ally.isAlive === false) continue;
    const theirs = ally.troops ?? 0;
    if (theirs >= myTroops) continue;
    const shared = sharedBy.get(allyId) ?? 0;
    if (shared === 0) continue;
    // Score di selezione = tile condivisi * (1 - troops_ratio).
    const score = shared * (1 - theirs / (theirs + myTroops));
    if (score > bestScore) {
      bestScore = score;
      best = { allyId, sharedFrontier: shared };
    }
  }
  return best;
}
