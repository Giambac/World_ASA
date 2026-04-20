/**
 * BuildNavy — desire di proiezione marittima: piazzare porti per aprire
 * rotte d'attacco via mare verso bersagli non confinanti.
 *
 * Intuizione (brief Fase 4): l'utilità è alta quando esistono "bersagli
 * oltremare" strategicamente interessanti (giocatori deboli non
 * raggiungibili via terra) e non possediamo ancora una flotta adeguata.
 * Il desire decresce rapidamente dopo il primo paio di porti: la marina
 * ha costi fissi alti e rendimenti decrescenti.
 *
 * Componenti:
 *   - `needPort`       — 1/(ports+1), identico alla logica di BuildEconomy
 *                        per le città: decrescenza armonica.
 *   - `overseasValue`  — frazione dei giocatori vivi che non confinano con
 *                        noi ma che sarebbero bersagli economicamente
 *                        vantaggiosi (territori ampi, truppe scarse).
 *   - `goldReady`      — sigmoide sull'oro disponibile (costo stimato
 *                        di un porto ≈ 250).
 *
 * Formula: media pesata con priorità al valore strategico. Se non ci
 * sono bersagli oltremare interessanti l'utilità resta bassa anche
 * quando abbiamo i soldi: non ha senso una flotta senza obiettivi.
 *
 * Riferimenti:
 *   - Wooldridge (2009), cap. 4.6 — "options generation".
 *   - Rao & Georgeff (1995), §2.2 "Desires".
 */

import { clamp, sigmoid, weightedSum } from "../../reasoning/Utility.js";
import { Weights } from "../../reasoning/weights.js";

/** Costanti di tuning lette da `Weights.buildNavy` (Fase 8). */
const W = Weights.buildNavy;

export const BuildNavy = {
  id: "BuildNavy",
  planTag: "buildNavy",

  precondition: (B) => {
    if (!B?.self?.id || B.self.isAlive === false) return false;
    // Serve almeno qualche tile "oltre il confine" non nostro per avere
    // senso di proiezione marittima: se il mondo è vuoto il desire tace.
    return B.players.size > 1;
  },

  isAchieved: (B) => (B.self.ports ?? 0) >= W.maturePorts,

  utility: (B) => {
    const ports = Math.max(0, B.self.ports ?? 0);
    const gold = Math.max(0, B.self.gold ?? 0);

    const needPort = 1 / (ports + 1);
    const goldReady = sigmoid(gold, W.portCostEstimate, W.goldReadyK);
    const overseasValue = estimateOverseasValue(B);

    return weightedSum([
      { value: overseasValue, weight: W.components.overseas },
      { value: needPort, weight: W.components.needPort },
      { value: goldReady, weight: W.components.goldReady },
    ]);
  },
};

/**
 * Stima 0..1 del valore strategico di una proiezione oltremare.
 * Criterio: frazione dei giocatori vivi che (a) non sono raggiungibili
 * via confine terrestre, (b) hanno meno truppe di noi. Vengono ignorati
 * i player senza territorio (non ancora spawnati o eliminati).
 */
function estimateOverseasValue(B) {
  if (!B?.self?.id) return 0;
  const myTroops = Math.max(1, B.self.troops ?? 1);

  // Raccogliamo i vicini terrestri (già confinanti) per escluderli.
  const landNeighbors = new Set();
  const frontline = B.derive("frontlineTiles");
  for (const tile of frontline) {
    for (const n of B.neighborsOf(tile)) {
      const id = B.ownerOf(n);
      if (id && id !== B.self.id) landNeighbors.add(id);
    }
  }

  let candidates = 0;
  let interesting = 0;
  for (const p of B.players.values()) {
    if (!p || p.id === B.self.id) continue;
    if (p.isAlive === false) continue;
    if ((p.territoryTiles ?? 0) === 0) continue;
    if (landNeighbors.has(p.id)) continue;
    candidates++;
    if ((p.troops ?? 0) < myTroops) interesting++;
  }
  if (candidates === 0) return 0;
  return clamp(interesting / candidates, 0, 1);
}
