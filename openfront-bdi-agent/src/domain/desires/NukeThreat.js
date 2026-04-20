/**
 * NukeThreat — desire "di escalation": lanciare un missile su un cluster
 * di truppe nemiche quando il danno atteso giustifica il costo.
 *
 * In OpenFront l'arsenale strategico (AtomBomb, HydrogenBomb, MIRV) ha
 * costi altissimi in oro e richiede un `MissileSilo` preesistente. Il
 * lancio è ragionevole solo quando:
 *   1. possediamo un silo;
 *   2. esiste almeno un bersaglio con `threatLevel` elevato;
 *   3. abbiamo risorse sufficienti (oro) per sostenere il lancio.
 *
 * Intuizione dell'utilità:
 *   - `haveSilo`   — binario: 0 se manca l'infrastruttura, 1 altrimenti;
 *   - `maxThreat`  — il peggior `threatLevel` fra i nemici, già in [0,1];
 *   - `goldReady`  — sigmoide sull'oro (stima costo AtomBomb ≈ 750).
 *
 * Formula: moltiplicativa, così la mancanza anche di un solo fattore
 * (nessun silo, nessuna minaccia, nessun oro) azzera il desire.
 *
 * Caveat etico e di design: il nucleare è la mossa più visibile
 * dell'agente. Tenerne la soglia moderatamente alta (`maxThreat ≥ 0.5`)
 * evita comportamenti "itchy trigger finger" che farebbero brutta figura
 * in sede d'esame. Come per `BetrayAlliance`, è disabilitabile in run.js.
 *
 * Riferimenti:
 *   - Rao & Georgeff (1995), §2.2 — desire come preferenze razionali.
 *   - Wooldridge (2009), cap. 4.6 — trade-off costi/benefici.
 */

import { clamp, sigmoid } from "../../reasoning/Utility.js";
import { Weights } from "../../reasoning/weights.js";

/** Costanti di tuning lette da `Weights.nukeThreat` (Fase 8). */
const W = Weights.nukeThreat;
const MIN_TARGET_THREAT = W.minTargetThreat;

export const NukeThreat = {
  id: "NukeThreat",
  planTag: "nukeThreat",

  precondition: (B) => {
    if (!B?.self?.id || B.self.isAlive === false) return false;
    if ((B.self.missileSilos ?? 0) <= 0) return false;
    return pickBestTarget(B) !== null;
  },

  /** Non c'è un traguardo persistente: dopo il lancio il desire torna
   * attivo solo se riappare un nuovo bersaglio degno. */
  isAchieved: () => false,

  utility: (B) => {
    const target = pickBestTarget(B);
    if (!target) return 0;

    const haveSilo = (B.self.missileSilos ?? 0) > 0 ? 1 : 0;
    const maxThreat = target.threat;
    const goldReady = sigmoid(B.self.gold ?? 0, W.nukeCostEstimate, W.goldReadyK);

    return clamp(haveSilo * maxThreat * goldReady, 0, 1);
  },
};

/**
 * Nemico con `threatLevel` massimo sopra la soglia minima. `null` se nessun
 * bersaglio è abbastanza pericoloso da giustificare un missile.
 * @returns {{playerId:string, threat:number}|null}
 */
function pickBestTarget(B) {
  let best = null;
  for (const p of B.players.values()) {
    if (!p || p.id === B.self.id) continue;
    if (p.isAlive === false) continue;
    const t = B.derive("threatLevel", p.id);
    if (t < MIN_TARGET_THREAT) continue;
    if (!best || t > best.threat) best = { playerId: p.id, threat: t };
  }
  return best;
}
