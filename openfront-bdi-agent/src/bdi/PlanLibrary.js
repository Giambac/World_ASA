/**
 * PlanLibrary — catalogo dei piani AgentSpeak-style dell'agente.
 *
 * Nel modello di Rao (1996) un plan è una tripla dichiarativa
 * `<triggering event, context, body>`: il *triggering event* indica
 * quale desire (o evento mentale) il plan può soddisfare; il *context*
 * è la guardia che stabilisce se il plan è applicabile *adesso*, sulla
 * BeliefBase corrente; il *body* è una sequenza di azioni primitive
 * e sub-goal. La PlanLibrary è il *plan base* dell'agente: quando
 * Deliberation (Fase 5c) ha scelto un goal, chiede alla libreria di
 * risolverlo selezionando il plan applicabile con priorità massima.
 *
 * Responsabilità (brief Fase 5a):
 *   - Indicizzare i plan per `trigger` così che `select(trigger, B)`
 *     sia O(n_plans_per_trigger) e non O(tutti_i_plans).
 *   - Mantenere all'interno di ciascun trigger i plan ordinati per
 *     `priority` decrescente — `select` può quindi restituire il primo
 *     plan con context(B) === true senza ulteriori scan.
 *   - Restare *agnostica al dominio*: la libreria accetta qualunque
 *     oggetto conforme al contratto (vedi `validatePlan`). La logica
 *     di OpenFront vive in `src/domain/plans/`.
 *   - Degradare con grazia: un plan il cui `context()` solleva viene
 *     scartato dalla selezione corrente, non rompe il ciclo BDI (stall
 *     protection, coerente con la politica di Fase 6).
 *
 * Riferimenti:
 *   - Rao (1996), §3 "AgentSpeak(L)" — sintassi di plan e triggering events.
 *   - Rao & Georgeff (1995), §3 — primitive `options()` e `plan()`.
 *   - Wooldridge (2009), cap. 4.6 "Practical Reasoning Agents".
 */

import { ExpandToWeakestNeighbor } from "../domain/plans/ExpandToWeakestNeighbor.js";
import { HoldFrontline } from "../domain/plans/HoldFrontline.js";
import { BuildCityInSafeHinterland } from "../domain/plans/BuildCityInSafeHinterland.js";
import { BuildPortOnCoast } from "../domain/plans/BuildPortOnCoast.js";
import { ProposeAllianceToThreat } from "../domain/plans/ProposeAllianceToThreat.js";
import { LaunchNukeOnTroopCluster } from "../domain/plans/LaunchNukeOnTroopCluster.js";
import { OpportunisticBetrayal } from "../domain/plans/OpportunisticBetrayal.js";

/**
 * @typedef {Object} Plan
 * @property {string} id
 * @property {string} trigger
 * @property {number} [priority]
 * @property {(B:import("./BeliefBase.js").BeliefBase)=>boolean} context
 * @property {(B:import("./BeliefBase.js").BeliefBase, actions:object)=>Generator<any,any,any>} body
 */

export class PlanLibrary {
  /**
   * @param {{plans?: Plan[]}} [opts]
   */
  constructor({ plans } = {}) {
    /** @type {Map<string, Plan[]>} plan raggruppati per trigger, ordinati per priorità desc. */
    this.byTrigger = new Map();

    const initial = plans ?? buildDefaultPlans();
    for (const p of initial) this.register(p);
  }

  /**
   * Inserisce (o reinserisce) un plan. I plan con stesso `trigger` e
   * stessa priorità sono ammessi: la selezione userà l'ordine di
   * inserimento come tie-break secondario, dopo la priorità.
   *
   * @param {Plan} plan
   */
  register(plan) {
    validatePlan(plan);
    const list = this.byTrigger.get(plan.trigger) ?? [];
    list.push(plan);
    // Ordina in-place per priorità decrescente. Usando `stable sort`
    // (ECMAScript 2019+) i plan con stessa priorità mantengono l'ordine
    // di registrazione: chi è stato registrato prima vince i tie.
    list.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
    this.byTrigger.set(plan.trigger, list);
  }

  /**
   * Tutti i plan registrati per un dato trigger, già in ordine di priorità
   * decrescente. Ritorna un array vuoto se nessun plan matcha.
   * @param {string} trigger
   * @returns {Plan[]}
   */
  plansFor(trigger) {
    return this.byTrigger.get(trigger) ?? [];
  }

  /**
   * Implementa la primitiva `plan()` del deliberation cycle (Rao &
   * Georgeff 1995, fig. 1): dato un `trigger` e la belief `B`, seleziona
   * il plan **applicabile** (context true) con **priorità massima**.
   * Restituisce `null` se nessun plan è applicabile: il chiamante
   * (Deliberation / Agent) cadrà allora sull'intention Idle per evitare
   * stalli.
   *
   * @param {string} trigger
   * @param {import("./BeliefBase.js").BeliefBase} B
   * @returns {Plan|null}
   */
  select(trigger, B) {
    const candidates = this.plansFor(trigger);
    for (const p of candidates) {
      try {
        if (p.context(B)) return p;
      } catch {
        // Plan rotto: lo ignoriamo per questo ciclo, la libreria resta
        // utilizzabile. Il logger (Fase 7) potrà catturare l'errore.
      }
    }
    return null;
  }

  /**
   * Snapshot piatto di tutti i plan (utile per introspezione/log).
   * @returns {Plan[]}
   */
  all() {
    const out = [];
    for (const list of this.byTrigger.values()) {
      for (const p of list) out.push(p);
    }
    return out;
  }
}

/**
 * Insieme di plan registrati per default, uno per desire del brief §5a.
 * Non include plan per `eliminate`: per ora il desire Eliminate viene
 * soddisfatto dagli stessi plan di `expand` a livello tattico (Fase 6
 * potrà aggiungere un plan parametrico specifico se necessario).
 */
function buildDefaultPlans() {
  return [
    ExpandToWeakestNeighbor,
    HoldFrontline,
    BuildCityInSafeHinterland,
    BuildPortOnCoast,
    ProposeAllianceToThreat,
    LaunchNukeOnTroopCluster,
    OpportunisticBetrayal,
  ];
}

/**
 * Valida un plan al momento della registrazione. Fail-fast: gli errori
 * di struttura del plan sono bug di programmazione, non errori runtime,
 * quindi lanciare qui è corretto (coerente con la semantica "loud" di
 * `BeliefBase.addDerived`).
 */
function validatePlan(plan) {
  if (!plan || typeof plan !== "object") {
    throw new TypeError("plan deve essere un oggetto");
  }
  if (typeof plan.id !== "string" || !plan.id) {
    throw new TypeError("plan.id richiesto (stringa non vuota)");
  }
  if (typeof plan.trigger !== "string" || !plan.trigger) {
    throw new TypeError(`plan ${plan.id}: trigger richiesto (stringa non vuota)`);
  }
  if (typeof plan.context !== "function") {
    throw new TypeError(`plan ${plan.id}: context deve essere una funzione`);
  }
  if (typeof plan.body !== "function") {
    throw new TypeError(`plan ${plan.id}: body deve essere una generator function`);
  }
  if (plan.priority != null && !Number.isFinite(plan.priority)) {
    throw new TypeError(`plan ${plan.id}: priority deve essere numerica o omessa`);
  }
}
