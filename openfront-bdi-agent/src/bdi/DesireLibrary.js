/**
 * DesireLibrary — catalogo dei desire dell'agente.
 *
 * Nel modello BDI (Rao & Georgeff 1995, §2.2) i desire sono la componente
 * *motivazionale*: l'insieme degli stati del mondo che l'agente
 * preferirebbe al presente. La DesireLibrary implementa la primitiva
 * `options(B, I)` del `practical reasoning cycle` (fig. 1 dello stesso
 * paper): data la BeliefBase, calcola quali desire sono **applicabili**
 * (precondizione soddisfatta) e **non ancora raggiunti** (isAchieved),
 * associando a ciascuno la sua utilità corrente.
 *
 * Responsabilità (Fase 4 del brief):
 *   - Registrare i desire "ground" definiti in `src/domain/desires/`;
 *   - Generare dinamicamente i desire parametrici `Eliminate(targetId)`
 *     per i bersagli politicamente rilevanti (Rao 1996 chiama questi
 *     "triggering events");
 *   - Restituire una lista ordinata per utilità decrescente — così
 *     `Deliberation.filter()` (Fase 5) sceglie in tempo O(1) il
 *     candidato dominante.
 *
 * Questo modulo **non** decide nulla: si limita a presentare opzioni.
 * La selezione vera vive in `Deliberation.filter()`, che integra anche
 * le intenzioni già attive e la commitment strategy scelta.
 *
 * Design: la DesireLibrary è agnostica al dominio. Accetta qualunque
 * oggetto che rispetti il contratto dei desire (§brief Fase 4). Così il
 * framework BDI di `src/bdi/` resta riutilizzabile.
 *
 * Riferimenti:
 *   - Rao & Georgeff (1995), §3 "The Abstract Interpreter", fig. 1.
 *   - Rao (1996), §3 "AgentSpeak(L)" — triggering events parametrici.
 *   - Wooldridge (2009), cap. 4.6 "Practical Reasoning Agents".
 */

import { Survive } from "../domain/desires/Survive.js";
import { Expand } from "../domain/desires/Expand.js";
import { BuildEconomy } from "../domain/desires/BuildEconomy.js";
import { BuildNavy } from "../domain/desires/BuildNavy.js";
import { FormAlliance } from "../domain/desires/FormAlliance.js";
import { BetrayAlliance } from "../domain/desires/BetrayAlliance.js";
import { NukeThreat } from "../domain/desires/NukeThreat.js";
import { createEliminate } from "../domain/desires/Eliminate.js";

/**
 * @typedef {Object} Desire
 * @property {string} id
 * @property {string} planTag
 * @property {(B:import("./BeliefBase.js").BeliefBase)=>boolean} precondition
 * @property {(B:import("./BeliefBase.js").BeliefBase)=>number} utility
 * @property {(B:import("./BeliefBase.js").BeliefBase)=>boolean} isAchieved
 *
 * @typedef {Desire & {utility:number}} ActiveDesire
 *   — desire già valutato: il campo `utility` viene sovrascritto col valore
 *   corrente al momento di `generateDesires()`.
 */

/** Valore di default per decidere quali Eliminate generare dinamicamente. */
const ELIMINATE_CANDIDATE_MIN_TILES = 5;

export class DesireLibrary {
  /**
   * @param {{ground?:Desire[], betrayAllowed?:boolean, nukesAllowed?:boolean}} [opts]
   */
  constructor({ ground, betrayAllowed = true, nukesAllowed = true } = {}) {
    /**
     * Insieme dei desire "ground" (costanti, non parametrici). Default:
     * quelli elencati nel brief Fase 4, minus toggle di enable.
     */
    this.ground = ground ?? buildDefaultGround({ betrayAllowed, nukesAllowed });
    this.betrayAllowed = betrayAllowed;
    this.nukesAllowed = nukesAllowed;
  }

  /**
   * Implementa `options()` del deliberation cycle.
   * Filtra i desire con `precondition(B) === true` e `isAchieved(B) === false`,
   * ne calcola l'utilità corrente e li ordina per utilità decrescente.
   *
   * @param {import("./BeliefBase.js").BeliefBase} B
   * @returns {ActiveDesire[]} lista ordinata (copia: il chiamante può mutare).
   */
  generateDesires(B) {
    if (!B || typeof B !== "object") return [];

    const active = [];
    for (const d of this.ground) {
      pushIfActive(active, d, B);
    }
    for (const d of this.generateEliminateCandidates(B)) {
      pushIfActive(active, d, B);
    }

    active.sort((a, b) => b.utility - a.utility);
    return active;
  }

  /**
   * Genera i desire parametrici `Eliminate(targetId)` sui bersagli
   * politicamente rilevanti. Criterio: giocatori vivi con almeno
   * `ELIMINATE_CANDIDATE_MIN_TILES` tile posseduti e non alleati con noi.
   * Questo evita di generare migliaia di desire inutili in lobby grandi.
   *
   * @param {import("./BeliefBase.js").BeliefBase} B
   * @returns {Desire[]}
   */
  generateEliminateCandidates(B) {
    if (!B?.self?.id) return [];
    const myAllies = new Set(
      Array.isArray(B.self.alliances) ? B.self.alliances : [],
    );
    const out = [];
    for (const p of B.players.values()) {
      if (!p || p.id === B.self.id) continue;
      if (p.isAlive === false) continue;
      if (myAllies.has(p.id)) continue;
      if ((p.territoryTiles ?? 0) < ELIMINATE_CANDIDATE_MIN_TILES) continue;
      out.push(createEliminate(p.id));
    }
    return out;
  }
}

/**
 * Costruisce l'elenco di desire ground rispettando i toggle etici.
 * @param {{betrayAllowed:boolean, nukesAllowed:boolean}} opts
 * @returns {Desire[]}
 */
function buildDefaultGround({ betrayAllowed, nukesAllowed }) {
  const out = [Survive, Expand, BuildEconomy, BuildNavy, FormAlliance];
  if (betrayAllowed) out.push(BetrayAlliance);
  if (nukesAllowed) out.push(NukeThreat);
  return out;
}

/**
 * Valuta precondition, isAchieved e utility di un desire. Se attivo lo
 * inserisce nella lista con la sua utilità corrente. Racchiusi in try/catch
 * per evitare che un desire mal scritto affondi l'intero ciclo BDI: il
 * framework deve degradare con grazia.
 *
 * @param {ActiveDesire[]} sink
 * @param {Desire} desire
 * @param {import("./BeliefBase.js").BeliefBase} B
 */
function pushIfActive(sink, desire, B) {
  try {
    if (!desire || typeof desire.precondition !== "function") return;
    if (!desire.precondition(B)) return;
    if (typeof desire.isAchieved === "function" && desire.isAchieved(B)) return;
    const u = Number(desire.utility?.(B));
    const utility = Number.isFinite(u) ? Math.max(0, Math.min(1, u)) : 0;
    sink.push({ ...desire, utility });
  } catch {
    // Un desire rotto non deve bloccare la libreria. Il logging strutturato
    // della Fase 7 potrà catturare l'errore; qui manteniamo il framework
    // resiliente (coerente con la politica "stall protection" di Fase 6).
  }
}
