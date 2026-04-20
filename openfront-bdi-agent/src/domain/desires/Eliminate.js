/**
 * Eliminate(targetId) — desire parametrico: rimuovere dalla mappa un
 * giocatore specifico.
 *
 * A differenza degli altri desire, `Eliminate` è una **fabbrica**:
 * `createEliminate(targetId)` produce un desire tarato su uno specifico
 * bersaglio. La `DesireLibrary` lo invoca dinamicamente durante
 * `generateDesires(B)` per ogni player vivo che sia "politicamente
 * interessante" (vedi criterio in `DesireLibrary.js`). Questo riflette
 * la distinzione di Rao (1996) fra *ground desires* (costanti) e desire
 * istanziati su fatti della belief.
 *
 * Intuizione dell'utilità:
 *   - `troopSuperiority` — rapporto nostre_truppe / (nostre + loro);
 *     1 = possiamo schiacciarli, 0.5 = parità.
 *   - `politicalShift`   — quanto il bersaglio domina la mappa, misurato
 *     come quota di territorio rispetto al totale osservato. Eliminare un
 *     "colosso" sposta l'equilibrio più di eliminare un player marginale.
 *   - `isolation`        — bonus se il bersaglio non ha alleati vivi (più
 *     facile conquistarlo senza trascinare altri attori).
 *
 * Formula: media pesata. Teniamo la `troopSuperiority` con il peso più
 * alto perché è la condizione *operativa* (senza superiorità la
 * campagna fallisce), mentre `politicalShift` e `isolation` ne modulano
 * la desiderabilità strategica.
 *
 * Riferimenti:
 *   - Rao (1996), §3 "AgentSpeak(L)" — trigger events parametrici.
 *   - Rao & Georgeff (1995), §2.2 — desire come atteggiamenti
 *     proposizionali su stati del mondo.
 */

import { clamp, ratio, weightedSum } from "../../reasoning/Utility.js";
import { Weights } from "../../reasoning/weights.js";

const W = Weights.eliminate;

/**
 * Fabbrica di desire `Eliminate` per un bersaglio dato.
 * @param {string} targetId
 * @returns {object} desire declarativo
 */
export function createEliminate(targetId) {
  if (typeof targetId !== "string" || !targetId) {
    throw new TypeError("createEliminate: targetId deve essere una stringa non vuota");
  }

  return {
    id: `Eliminate(${targetId})`,
    planTag: "eliminate",
    targetId,

    precondition: (B) => {
      if (!B?.self?.id || B.self.isAlive === false) return false;
      if (targetId === B.self.id) return false;
      const target = B.players.get(targetId);
      if (!target || target.isAlive === false) return false;
      // Serve un minimo di superiorità: sotto, la campagna è irragionevole.
      const mine = B.self.troops ?? 0;
      const theirs = target.troops ?? 0;
      return mine > theirs;
    },

    /** Raggiunto quando il bersaglio non è più vivo. */
    isAchieved: (B) => {
      const target = B.players.get(targetId);
      return !target || target.isAlive === false;
    },

    utility: (B) => {
      const target = B.players.get(targetId);
      if (!target) return 0;

      const troopSuperiority = ratio(B.self.troops ?? 0, target.troops ?? 0);
      const politicalShift = estimatePoliticalShift(B, target);
      const isolation = estimateIsolation(B, target);

      return clamp(
        weightedSum([
          { value: troopSuperiority, weight: W.components.troopSuperiority },
          { value: politicalShift, weight: W.components.politicalShift },
          { value: isolation, weight: W.components.isolation },
        ]),
        0,
        1,
      );
    },
  };
}

/** Quota di territorio del bersaglio sul totale osservato. */
function estimatePoliticalShift(B, target) {
  let total = 0;
  for (const p of B.players.values()) {
    if (p?.isAlive === false) continue;
    total += p?.territoryTiles ?? 0;
  }
  if (total === 0) return 0;
  return clamp((target.territoryTiles ?? 0) / total, 0, 1);
}

/** 1 se il bersaglio non ha alleati vivi, 0.5 se ne ha uno, 0 se ≥ 2. */
function estimateIsolation(B, target) {
  const allies = Array.isArray(target.alliances) ? target.alliances : [];
  let alive = 0;
  for (const allyId of allies) {
    const a = B.players.get(allyId);
    if (a && a.isAlive !== false) alive++;
  }
  if (alive === 0) return 1;
  if (alive === 1) return 0.5;
  return 0;
}
