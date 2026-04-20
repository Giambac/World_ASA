/**
 * agent.test.js — verifica la Fase 6 (Agent: main BDI cycle).
 *
 * Copre, in scenari minimi, le responsabilità elencate nell'header di
 * `Agent.js`:
 *   - belief revision a partire da un `turn`;
 *   - reconsider → filter → adozione di una nuova intention;
 *   - esecuzione step-by-step del plan body, con dispatch di Intents
 *     sul GameClient fake (sendIntent);
 *   - drop automatico al completamento del plan (drop_successful);
 *   - stall protection: adozione di Idle quando nessun plan è applicabile;
 *   - gestione di `gameEnd` dal transport.
 *
 * Il GameClient è sostituito da un `EventEmitter` minimale con
 * `sendIntent` che accumula in un array — tutto offline.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { Agent, actionToIntent } from "../src/bdi/Agent.js";
import { BeliefBase } from "../src/bdi/BeliefBase.js";
import { PlanLibrary } from "../src/bdi/PlanLibrary.js";
import { DesireLibrary } from "../src/bdi/DesireLibrary.js";
import { IntentionStack } from "../src/bdi/IntentionStack.js";
import { actions as realActions } from "../src/domain/actions/index.js";

// ---------------------------------------------------------------------------
// Fake GameClient: EventEmitter + sendIntent(+ spy su eventuali errori).
// ---------------------------------------------------------------------------

class FakeGameClient extends EventEmitter {
  constructor() {
    super();
    this.sent = [];
    this.throwOnSend = false;
  }
  sendIntent(intent) {
    if (this.throwOnSend) throw new Error("send failed");
    this.sent.push(intent);
  }
}

// ---------------------------------------------------------------------------
// Piccole factory: un desire trigger-only e un plan con body sequenziale.
// ---------------------------------------------------------------------------

function makeDesire(id, { planTag = id, utility = 0.5, isAchieved = () => false } = {}) {
  return {
    id,
    planTag,
    precondition: () => true,
    utility: () => utility,
    isAchieved,
  };
}

function makePlan(id, trigger, body, { priority = 0, context = () => true } = {}) {
  return { id, trigger, priority, context, body };
}

// DesireLibrary ridotta: consente di inserire desire arbitrari nel ciclo.
function makeDesireLib(desires) {
  return {
    generateDesires() {
      return desires.map((d) => ({ ...d, utility: d.utility(null) }));
    },
  };
}

// PlanLibrary ridotta: mappatura statica trigger → plan. Rispetta
// il contratto minimale richiesto da Deliberation.plan() (`select`).
function makePlanLib(plans) {
  const byTrigger = new Map();
  for (const p of plans) {
    const l = byTrigger.get(p.trigger) ?? [];
    l.push(p);
    byTrigger.set(p.trigger, l);
  }
  return {
    select(trigger) {
      const list = byTrigger.get(trigger) ?? [];
      for (const p of list) {
        try {
          if (p.context(null)) return p;
        } catch {
          /* ignore */
        }
      }
      return null;
    },
  };
}

// ---------------------------------------------------------------------------
// actionToIntent — tabella di traduzione stand-alone.
// ---------------------------------------------------------------------------

describe("actionToIntent()", () => {
  it("returns null for internal no-ops wait/focus", () => {
    assert.equal(actionToIntent({ type: "wait" }), null);
    assert.equal(actionToIntent({ type: "focus", tile: 3 }), null);
  });

  it("maps attack into an attack Intent preserving tile and troops", () => {
    const i = actionToIntent({ type: "attack", targetTile: 42, troops: 1000 });
    assert.equal(i.type, "attack");
    assert.equal(i.targetTile, 42);
    assert.equal(i.troops, 1000);
  });

  it("maps build* actions into build_unit with the correct unit", () => {
    assert.deepEqual(actionToIntent({ type: "buildCity", tile: 1 }), {
      type: "build_unit",
      unit: "City",
      tile: 1,
    });
    assert.deepEqual(actionToIntent({ type: "buildSam", tile: 2 }), {
      type: "build_unit",
      unit: "SAMLauncher",
      tile: 2,
    });
  });

  it("maps diplomacy actions preserving the peer id", () => {
    assert.deepEqual(actionToIntent({ type: "proposeAlliance", playerId: "P7" }), {
      type: "allianceRequest",
      recipient: "P7",
    });
    assert.deepEqual(actionToIntent({ type: "embargo", playerId: "P9" }), {
      type: "embargo",
      targetPlayerID: "P9",
    });
  });
});

// ---------------------------------------------------------------------------
// Ciclo completo: belief revision + adozione + dispatch
// ---------------------------------------------------------------------------

describe("Agent.onTurn — adopt-and-execute", () => {
  it("updates beliefs, adopts a plan for the top desire, dispatches one Intent per tick", () => {
    const gc = new FakeGameClient();
    const desires = [makeDesire("Expand", { planTag: "expand", utility: 0.9 })];
    const expandPlan = makePlan(
      "ExpandSeq",
      "expand",
      function* (_B, A) {
        yield A.focus(0);
        yield A.attack(10, 500);
      },
    );

    const agent = new Agent({
      gameClient: gc,
      beliefs: new BeliefBase(),
      desireLibrary: makeDesireLib(desires),
      planLibrary: makePlanLib([expandPlan]),
      intentions: new IntentionStack({ strategy: "blind" }),
      actions: realActions,
      // Reconsider sempre "true": non interessa qui, vogliamo l'adozione al primo tick.
      reconsiderFn: () => true,
    });

    // Tick 1: belief revision + adopt + advance (focus = no-op di trasporto).
    const c1 = agent.onTurn({ turnNumber: 1 });
    assert.equal(agent.beliefs.tick, 1);
    assert.equal(c1.adopted?.planId, "ExpandSeq");
    assert.deepEqual(c1.action, { type: "focus", tile: 0 });
    assert.equal(gc.sent.length, 0, "focus è interno, non diventa Intent");

    // Tick 2: advance sul prossimo yield → attack → Intent inviato.
    const c2 = agent.onTurn({ turnNumber: 2 });
    assert.deepEqual(c2.action, { type: "attack", targetTile: 10, troops: 500 });
    assert.equal(gc.sent.length, 1);
    assert.equal(gc.sent[0].type, "attack");
    assert.equal(gc.sent[0].targetTile, 10);
    assert.equal(gc.sent[0].troops, 500);

    // Tick 3: il terzo `next()` sul generator chiude il body (done=true).
    // compact() ripulisce lo stack alla fine del tick.
    const c3 = agent.onTurn({ turnNumber: 3 });
    assert.equal(c3.done, true);
    assert.equal(agent.intentions.size(), 0);

    // Tick 4: il desire Expand è ancora applicabile, la stack è vuota,
    // l'Agent ri-adotta `ExpandSeq` e yielda il primo passo (focus).
    const c4 = agent.onTurn({ turnNumber: 4 });
    assert.equal(c4.adopted?.planId, "ExpandSeq");
    assert.equal(c4.idle, false);
    assert.deepEqual(c4.action, { type: "focus", tile: 0 });
  });

  it("falls back to Idle when no plan is applicable and logs a warning", () => {
    const warnings = [];
    const agent = new Agent({
      desireLibrary: makeDesireLib([]), // zero desire → filter vuoto
      planLibrary: makePlanLib([]),
      intentions: new IntentionStack({ strategy: "single-minded" }),
      reconsiderFn: () => true,
      logger: { warn: (msg, meta) => warnings.push({ msg, meta }) },
    });

    const c = agent.onTurn({ turnNumber: 1 });
    assert.equal(c.idle, true);
    assert.equal(agent.isIdle, true);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0].msg, /Idle/);
  });

  it("supersedes Idle when a real plan becomes applicable in a later tick", () => {
    const gc = new FakeGameClient();
    const desires = [makeDesire("Expand", { planTag: "expand", utility: 0.9 })];
    const planDef = makePlan("ExpandOnce", "expand", function* (_B, A) {
      yield A.attack(5, 100);
    });

    // Primo giro: nessun plan → Idle. Secondo giro: aggiungiamo il plan.
    const planLib = makePlanLib([]);
    const agent = new Agent({
      gameClient: gc,
      desireLibrary: makeDesireLib(desires),
      planLibrary: planLib,
      intentions: new IntentionStack({ strategy: "single-minded" }),
      reconsiderFn: () => true,
    });

    agent.onTurn({ turnNumber: 1 });
    assert.equal(agent.isIdle, true);

    // "Registra" il plan mutando la mappa interna della fake planLib:
    // simula una PlanLibrary che viene popolata a run-time.
    planLib.select = makePlanLib([planDef]).select;

    const c2 = agent.onTurn({ turnNumber: 2 });
    assert.equal(agent.isIdle, false, "Idle viene droppata quando arriva un plan reale");
    assert.equal(c2.adopted?.planId, "ExpandOnce");
    assert.equal(gc.sent.length, 1);
    assert.equal(gc.sent[0].type, "attack");
  });

  it("drops a completed intention so the next tick can re-deliberate", () => {
    const gc = new FakeGameClient();
    const desires = [makeDesire("D", { planTag: "d", utility: 0.8 })];
    const onePass = makePlan("OneStep", "d", function* (_B, A) {
      yield A.attack(1, 1);
    });
    const agent = new Agent({
      gameClient: gc,
      desireLibrary: makeDesireLib(desires),
      planLibrary: makePlanLib([onePass]),
      intentions: new IntentionStack({ strategy: "blind" }),
      reconsiderFn: () => true,
    });

    const c1 = agent.onTurn({ turnNumber: 1 });
    assert.equal(c1.adopted?.planId, "OneStep");
    assert.equal(c1.done, false);

    const c2 = agent.onTurn({ turnNumber: 2 });
    // Al tick 2 il generator finisce (done=true) e compact() pulisce lo
    // stack prima del prossimo tick: la intention non deve rimanere.
    assert.equal(c2.done, true);
    assert.equal(agent.intentions.size(), 0, "lo stack è pulito dopo il done");
  });

  it("respects reconsider=false: no new adoption while an intention is active", () => {
    const gc = new FakeGameClient();
    const desires = [
      makeDesire("Expand", { planTag: "expand", utility: 0.4 }),
      makeDesire("Better", { planTag: "better", utility: 0.95 }),
    ];
    const keep = makePlan("KeepGoing", "expand", function* (_B, A) {
      while (true) yield A.wait();
    });
    const better = makePlan("BetterPlan", "better", function* (_B, A) {
      yield A.attack(9, 9);
    });

    const agent = new Agent({
      gameClient: gc,
      desireLibrary: makeDesireLib(desires),
      planLibrary: makePlanLib([keep, better]),
      intentions: new IntentionStack({ strategy: "single-minded" }),
      // Reconsider true al tick 1 per adottare, false dopo.
      reconsiderFn: (() => {
        let called = 0;
        return () => called++ === 0;
      })(),
    });

    // Tick 1: adotta. Manualmente scegliamo "Expand" mettendolo per primo
    // in DesireLibrary (generateDesires preserva l'ordine che abbiamo dato).
    const c1 = agent.onTurn({ turnNumber: 1 });
    // filter() mette per primi i desire già attivi; al primo tick non ce
    // ne sono, quindi adotta il desire top — "Better" per utility.
    assert.ok(["KeepGoing", "BetterPlan"].includes(c1.adopted?.planId));

    const topId = agent.intentions.top()?.planId;
    // Tick 2: reconsider=false → niente nuova adozione, stessa intention.
    const c2 = agent.onTurn({ turnNumber: 2 });
    assert.equal(c2.adopted, null);
    assert.equal(agent.intentions.top()?.planId, topId);
  });

  it("attaches to a GameClient EventEmitter and responds to `turn` events", () => {
    const gc = new FakeGameClient();
    const desires = [makeDesire("D", { planTag: "d", utility: 0.9 })];
    const planDef = makePlan("Go", "d", function* (_B, A) {
      yield A.attack(2, 2);
    });
    const agent = new Agent({
      gameClient: gc,
      desireLibrary: makeDesireLib(desires),
      planLibrary: makePlanLib([planDef]),
      intentions: new IntentionStack({ strategy: "blind" }),
      reconsiderFn: () => true,
    });

    // Emettere `turn` deve girare il ciclo dell'agente.
    gc.emit("turn", { turnNumber: 5 });
    assert.equal(agent.ticks, 1);
    assert.equal(agent.beliefs.tick, 5);
    assert.equal(gc.sent.length, 1);

    agent.detach();
    gc.emit("turn", { turnNumber: 6 });
    assert.equal(agent.ticks, 1, "dopo detach() l'Agent non reagisce più");
  });

  it("gameEnd drops the running intention", () => {
    const gc = new FakeGameClient();
    const desires = [makeDesire("D", { planTag: "d", utility: 0.9 })];
    const keep = makePlan("Stay", "d", function* (_B, A) {
      while (true) yield A.wait();
    });
    const agent = new Agent({
      gameClient: gc,
      desireLibrary: makeDesireLib(desires),
      planLibrary: makePlanLib([keep]),
      intentions: new IntentionStack({ strategy: "blind" }),
      reconsiderFn: () => true,
    });
    gc.emit("turn", { turnNumber: 1 });
    assert.equal(agent.intentions.size(), 1);

    gc.emit("gameEnd", { reason: "test" });
    assert.equal(agent.intentions.size(), 0);
  });

  it("swallows sendIntent errors without crashing the cycle", () => {
    const gc = new FakeGameClient();
    gc.throwOnSend = true;
    const warns = [];
    const desires = [makeDesire("D", { planTag: "d", utility: 0.9 })];
    const go = makePlan("Go", "d", function* (_B, A) {
      yield A.attack(1, 1);
    });
    const agent = new Agent({
      gameClient: gc,
      desireLibrary: makeDesireLib(desires),
      planLibrary: makePlanLib([go]),
      intentions: new IntentionStack({ strategy: "blind" }),
      reconsiderFn: () => true,
      logger: { warn: (msg, meta) => warns.push({ msg, meta }) },
    });

    // Non deve lanciare: l'errore di trasporto è isolato.
    assert.doesNotThrow(() => agent.onTurn({ turnNumber: 1 }));
    assert.ok(warns.some((w) => /sendIntent/.test(w.msg)));
  });
});
